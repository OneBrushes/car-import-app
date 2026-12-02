"use client"
// Sincronización de la cola de la revisión con el servidor (solo navegador):
//   · al volver la red, al volver a la pestaña, poco después de cada cambio y cada 20 s mientras quede algo pendiente
//   · el indicador «sin sincronizar» se alimenta de useSyncStatus()
import { useSyncExternalStore } from "react"
import { IdbBlobStore, IdbOutboxStore, MemoryBlobStore, MemoryOutboxStore, Outbox, type SyncStatus } from "./revision-offline"
import type { RevisionBackend } from "./revision-api"

let outbox: Outbox | null = null
let backend: RevisionBackend | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let interval: ReturnType<typeof setInterval> | null = null
let started = false

export function getOutbox(): Outbox {
    if (!outbox) outbox = typeof indexedDB !== "undefined" ? new Outbox(new IdbOutboxStore(), new IdbBlobStore()) : new Outbox(new MemoryOutboxStore(), new MemoryBlobStore())
    return outbox
}

/** Envía la cola ya (si hay red); devuelve cuántos cambios quedan */
export async function syncNow(): Promise<number> {
    const q = getOutbox()
    if (!backend) return q.status.pending
    if (typeof navigator !== "undefined" && navigator.onLine === false) { await q.refreshStatus(); return q.status.pending }
    await q.sync(backend)
    return q.status.pending
}

/** Envía la cola en un momento (junta los cambios seguidos en un solo envío) */
export function scheduleSync(delay = 800) {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { timer = null; syncNow().catch(() => { }) }, delay)
}

export function startAutoSync(b: RevisionBackend) {
    backend = b
    if (started) return
    started = true
    const q = getOutbox()
    q.refreshStatus().then(() => syncNow()).catch(() => { })
    window.addEventListener("online", () => scheduleSync(300))
    window.addEventListener("offline", () => { q.refreshStatus() })
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") scheduleSync(300) })
    interval = setInterval(() => { if (q.status.pending && !q.status.syncing) syncNow().catch(() => { }) }, 20000)
}

export function stopAutoSync() {
    if (interval) clearInterval(interval)
}

const subscribe = (fn: () => void) => getOutbox().subscribe(fn)
const snapshot = () => getOutbox().status
const EMPTY: SyncStatus = { pending: 0, bytes: 0, failed: 0, syncing: false, lastError: null, lastSyncAt: null }
const serverSnapshot = () => EMPTY

export function useSyncStatus(): SyncStatus & { online: boolean } {
    const status = useSyncExternalStore(subscribe, snapshot, serverSnapshot)
    const online = useOnline()
    return { ...status, online }
}

const subscribeOnline = (fn: () => void) => {
    window.addEventListener("online", fn)
    window.addEventListener("offline", fn)
    return () => { window.removeEventListener("online", fn); window.removeEventListener("offline", fn) }
}

export function useOnline(): boolean {
    return useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true)
}
