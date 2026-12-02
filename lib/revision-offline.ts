// Cola sin conexión de la «Revisión del coche».
//
// Cada cambio se aplica en pantalla al momento, se guarda en la revisión local (IndexedDB) y entra en esta cola.
// La cola se envía a Supabase cuando hay red; si falla por la red, se queda y se reintenta al volver la conexión.
//   · Cambios del mismo registro se juntan en uno (el último valor gana).
//   · Un cambio de una revisión que aún no se ha creado en el servidor se mete dentro de la propia creación.
//   · Orden al enviar: fotos → creaciones → cambios → fotos borradas (así nunca se apunta a una foto que no existe).
//   · La cola se lee una vez y se mantiene en memoria; los bytes de las fotos van aparte (BlobStore), para que cada
//     toque no copie megas de fotos pendientes.
//
// La lógica no depende de IndexedDB (OutboxStore/BlobStore) para poder probarla con vitest; Idb* son los de verdad.

import { REVISIONS_TABLE, REVISION_POINTS_TABLE, REVISION_SECTIONS_TABLE, type RevisionBundle } from "./revision-coche"

export type RevisionTable = typeof REVISIONS_TABLE | typeof REVISION_SECTIONS_TABLE | typeof REVISION_POINTS_TABLE

export type OutboxOp =
    | { kind: "create"; revisionId: string; bundle: RevisionBundle }
    | { kind: "patch"; revisionId: string; table: RevisionTable; rowId: string; patch: Record<string, unknown> }
    /** Los bytes de la foto van aparte (BlobStore) */
    | { kind: "photo"; revisionId: string; path: string; type: string; size: number }
    | { kind: "remove_photo"; revisionId: string; path: string }

/** Lo que se pasa a enqueue: la foto lleva sus bytes */
export type OutboxInput =
    | Exclude<OutboxOp, { kind: "photo" }>
    | { kind: "photo"; revisionId: string; path: string; type: string; data: ArrayBuffer }

export type OutboxEntry = OutboxOp & {
    key: string
    seq: number
    attempts: number
    error?: string | null
    createdAt: string
}

export interface OutboxStore {
    all(): Promise<OutboxEntry[]>
    put(entry: OutboxEntry): Promise<void>
    delete(key: string): Promise<void>
}

/** Bytes de las fotos pendientes de subir, por ruta */
export interface BlobStore {
    get(path: string): Promise<ArrayBuffer | null>
    put(path: string, data: ArrayBuffer): Promise<void>
    delete(path: string): Promise<void>
}

/** Lo que hace falta del servidor para vaciar la cola */
export interface SyncApi {
    createRevision(bundle: RevisionBundle): Promise<void>
    patch(table: RevisionTable, rowId: string, patch: Record<string, unknown>): Promise<void>
    uploadPhoto(path: string, data: Blob): Promise<void>
    removePhoto(path: string): Promise<void>
}

/** Aviso cuando las fotos sin subir pasan de esto */
export const OUTBOX_WARN_BYTES = 50 * 1024 * 1024
/** Tras tantos errores (que no son de red) seguidos, un cambio se deja de reintentar solo */
export const MAX_ATTEMPTS = 5

export const entryKey = (op: OutboxOp): string => {
    switch (op.kind) {
        case "create": return `create:${op.revisionId}`
        case "patch": return `${op.table}:${op.rowId}`
        case "photo": return `photo:${op.path}`
        case "remove_photo": return `remove:${op.path}`
    }
}

/** Error por falta de red (se reintenta) frente a error del servidor (permisos, validación…) */
export function isNetworkError(err: unknown): boolean {
    if (typeof navigator !== "undefined" && navigator.onLine === false) return true
    const e = err as { message?: string; name?: string; status?: number } | null
    const msg = `${e?.name ?? ""} ${e?.message ?? String(err ?? "")}`
    if (e?.status === 0) return true
    return /failed to fetch|fetch failed|networkerror|network request failed|load failed|timeout|tardó demasiado|aborted|ERR_INTERNET|ERR_NETWORK|offline/i.test(msg)
}

const ORDER: Record<OutboxOp["kind"], number> = { photo: 0, create: 1, patch: 2, remove_photo: 3 }

function mergeIntoBundle(bundle: RevisionBundle, op: Extract<OutboxOp, { kind: "patch" }>): boolean {
    if (op.table === REVISIONS_TABLE && bundle.revision.id === op.rowId) {
        bundle.revision = { ...bundle.revision, ...op.patch } as RevisionBundle["revision"]
        return true
    }
    if (op.table === REVISION_SECTIONS_TABLE) {
        const i = bundle.secciones.findIndex(s => s.id === op.rowId)
        if (i >= 0) { bundle.secciones[i] = { ...bundle.secciones[i], ...op.patch } as RevisionBundle["secciones"][number]; return true }
    }
    if (op.table === REVISION_POINTS_TABLE) {
        const i = bundle.puntos.findIndex(p => p.id === op.rowId)
        if (i >= 0) { bundle.puntos[i] = { ...bundle.puntos[i], ...op.patch } as RevisionBundle["puntos"][number]; return true }
    }
    return false
}

/** Aplica los cambios pendientes de la cola a una revisión (la del servidor o la local) */
export function applyOutbox(bundle: RevisionBundle, entries: OutboxEntry[]): RevisionBundle {
    const out: RevisionBundle = { revision: { ...bundle.revision }, secciones: [...bundle.secciones], puntos: [...bundle.puntos] }
    for (const e of [...entries].sort((a, b) => a.seq - b.seq)) {
        if (e.revisionId !== bundle.revision.id) continue
        if (e.kind === "patch") mergeIntoBundle(out, e)
    }
    return out
}

export type SyncStatus = {
    pending: number
    bytes: number
    failed: number
    syncing: boolean
    lastError: string | null
    lastSyncAt: string | null
}

export interface SyncResult { sent: number; failed: number; offline: boolean }

export class Outbox {
    private seq = 0
    /** Copia en memoria de la cola (sin bytes de fotos): se lee una vez y se escribe a la vez aquí y en el almacén */
    private cache: Map<string, OutboxEntry> | null = null
    private loading: Promise<Map<string, OutboxEntry>> | null = null
    private running: Promise<SyncResult> | null = null
    private listeners = new Set<() => void>()
    status: SyncStatus = { pending: 0, bytes: 0, failed: 0, syncing: false, lastError: null, lastSyncAt: null }

    constructor(private store: OutboxStore, private blobs: BlobStore = new MemoryBlobStore(), private now: () => Date = () => new Date()) { }

    subscribe(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
    private emit() { for (const fn of this.listeners) fn() }

    private load(): Promise<Map<string, OutboxEntry>> {
        if (this.cache) return Promise.resolve(this.cache)
        if (!this.loading) {
            this.loading = this.store.all().then(all => {
                this.cache = new Map(all.map(e => [e.key, e]))
                this.seq = all.reduce((m, e) => Math.max(m, e.seq), 0)
                return this.cache
            }).finally(() => { this.loading = null })
        }
        return this.loading
    }

    private async write(entry: OutboxEntry) {
        this.cache!.set(entry.key, entry)
        await this.store.put(entry)
    }

    private async remove(key: string) {
        const e = this.cache!.get(key)
        this.cache!.delete(key)
        await this.store.delete(key)
        if (e?.kind === "photo") await this.blobs.delete(e.path).catch(() => { })
    }

    async entries(revisionId?: string): Promise<OutboxEntry[]> {
        const all = [...(await this.load()).values()]
        return (revisionId ? all.filter(e => e.revisionId === revisionId) : all).sort((a, b) => a.seq - b.seq)
    }

    /** Bytes de una foto que aún no se ha subido (null si ya se subió) */
    async photoData(path: string): Promise<{ data: ArrayBuffer; type: string } | null> {
        const e = (await this.load()).get(`photo:${path}`)
        if (!e || e.kind !== "photo") return null
        const data = await this.blobs.get(path)
        return data ? { data, type: e.type } : null
    }

    async refreshStatus() {
        const all = await this.entries()
        this.status = {
            ...this.status,
            pending: all.length,
            bytes: all.reduce((s, e) => s + (e.kind === "photo" ? e.size : 0), 0),
            failed: all.filter(e => e.attempts >= MAX_ATTEMPTS).length,
        }
        this.emit()
        return this.status
    }

    /** Añade un cambio a la cola (juntándolo con el que ya hubiera del mismo registro) */
    async enqueue(input: OutboxInput): Promise<void> {
        let op: OutboxOp
        if (input.kind === "photo") {
            // Primero los bytes: si se corta aquí, no queda en la cola una foto sin datos
            await this.blobs.put(input.path, input.data)
            op = { kind: "photo", revisionId: input.revisionId, path: input.path, type: input.type, size: input.data.byteLength }
        } else op = input
        const cache = await this.load()
        // Desde aquí hasta escribir no hay esperas: dos cambios seguidos no se pisan
        if (op.kind === "patch") {
            // ¿La revisión aún no existe en el servidor? El cambio va dentro de su creación
            const create = cache.get(`create:${op.revisionId}`)
            if (create && create.kind === "create") {
                const bundle = structuredCloneSafe(create.bundle)
                if (mergeIntoBundle(bundle, op)) {
                    await this.write({ ...create, bundle, attempts: 0, error: null })
                    await this.refreshStatus()
                    return
                }
            }
        }
        if (op.kind === "remove_photo" && cache.has(`photo:${op.path}`)) {
            // La foto aún no se había subido: basta con no subirla
            await this.remove(`photo:${op.path}`)
            await this.refreshStatus()
            return
        }
        const key = entryKey(op)
        const existing = cache.get(key)
        const entry: OutboxEntry = existing && existing.kind === "patch" && op.kind === "patch"
            ? { ...existing, patch: { ...existing.patch, ...op.patch }, attempts: 0, error: null }
            : { ...op, key, seq: existing?.seq ?? ++this.seq, attempts: 0, error: null, createdAt: this.now().toISOString() } as OutboxEntry
        await this.write(entry)
        await this.refreshStatus()
    }

    /** Envía la cola. Si ya se está enviando, espera a ese envío. */
    sync(api: SyncApi): Promise<SyncResult> {
        if (this.running) return this.running
        this.running = this.doSync(api).finally(() => { this.running = null })
        return this.running
    }

    /** Quita de la cola todo lo de una revisión (al borrarla) */
    async discard(revisionId: string) {
        for (const e of await this.entries(revisionId)) await this.remove(e.key)
        await this.refreshStatus()
    }

    /** Vuelve a intentar los cambios que se dejaron de reintentar */
    async retryFailed() {
        for (const e of await this.entries()) if (e.attempts >= MAX_ATTEMPTS) await this.write({ ...e, attempts: 0 })
        await this.refreshStatus()
    }

    private async doSync(api: SyncApi): Promise<SyncResult> {
        const result: SyncResult = { sent: 0, failed: 0, offline: false }
        this.status = { ...this.status, syncing: true }
        this.emit()
        try {
            const cache = await this.load()
            const list = [...cache.values()]
                .filter(e => e.attempts < MAX_ATTEMPTS)
                .sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || a.seq - b.seq)
            for (const e of list) {
                // Puede haber cambiado mientras se enviaba lo anterior (se juntan cambios en la misma clave)
                const current = cache.get(e.key)
                if (!current) continue
                try {
                    await this.send(api, current)
                    // Solo se borra si nadie lo ha cambiado mientras tanto (cada cambio crea un objeto nuevo)
                    if (cache.get(e.key) === current) await this.remove(e.key)
                    result.sent++
                } catch (err) {
                    if (isNetworkError(err)) { result.offline = true; break }
                    const message = (err as Error)?.message ?? String(err)
                    if (cache.get(e.key) === current) await this.write({ ...current, attempts: current.attempts + 1, error: message })
                    result.failed++
                    this.status = { ...this.status, lastError: message }
                }
            }
            if (!result.offline && !result.failed) this.status = { ...this.status, lastSyncAt: this.now().toISOString() }
        } finally {
            this.status = { ...this.status, syncing: false }
            await this.refreshStatus()
            // El último error se enseña mientras quede algún cambio que el servidor rechaza
            if (!result.failed && !this.status.failed && this.status.lastError) { this.status = { ...this.status, lastError: null }; this.emit() }
        }
        return result
    }

    private async send(api: SyncApi, e: OutboxEntry) {
        switch (e.kind) {
            case "create": return api.createRevision(e.bundle)
            case "patch": return api.patch(e.table, e.rowId, e.patch)
            case "photo": {
                const data = await this.blobs.get(e.path)
                if (!data) return // se borraron los datos del navegador: no queda nada que subir
                return api.uploadPhoto(e.path, new Blob([data], { type: e.type }))
            }
            case "remove_photo": return api.removePhoto(e.path)
        }
    }
}

function structuredCloneSafe<T>(v: T): T {
    return typeof structuredClone === "function" ? structuredClone(v) : JSON.parse(JSON.stringify(v))
}

/** Almacenes en memoria (pruebas y navegadores sin IndexedDB) */
export class MemoryOutboxStore implements OutboxStore {
    map = new Map<string, OutboxEntry>()
    async all() { return [...this.map.values()] }
    async put(e: OutboxEntry) { this.map.set(e.key, e) }
    async delete(key: string) { this.map.delete(key) }
}

export class MemoryBlobStore implements BlobStore {
    map = new Map<string, ArrayBuffer>()
    async get(path: string) { return this.map.get(path) ?? null }
    async put(path: string, data: ArrayBuffer) { this.map.set(path, data) }
    async delete(path: string) { this.map.delete(path) }
}

// --- IndexedDB --------------------------------------------------------------------------------------------------------

export const IDB_NAME = "nordrive-revision"
const IDB_VERSION = 2
export const STORE_OUTBOX = "outbox"
export const STORE_BLOBS = "blobs"
export const STORE_SNAPSHOTS = "snapshots"
export const STORE_META = "meta"

let dbPromise: Promise<IDBDatabase> | null = null

export function openRevisionDb(): Promise<IDBDatabase> {
    if (dbPromise) return dbPromise
    dbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === "undefined") return reject(new Error("Este navegador no guarda datos sin conexión"))
        const req = indexedDB.open(IDB_NAME, IDB_VERSION)
        req.onupgradeneeded = () => {
            const db = req.result
            if (!db.objectStoreNames.contains(STORE_OUTBOX)) db.createObjectStore(STORE_OUTBOX, { keyPath: "key" })
            if (!db.objectStoreNames.contains(STORE_BLOBS)) db.createObjectStore(STORE_BLOBS)
            if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) db.createObjectStore(STORE_SNAPSHOTS, { keyPath: "id" })
            if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META, { keyPath: "key" })
        }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => { dbPromise = null; reject(req.error) }
    })
    return dbPromise
}

export async function idbRequest<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
    const db = await openRevisionDb()
    return new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode)
        const req = fn(tx.objectStore(store))
        tx.oncomplete = () => resolve(req.result as T)
        tx.onerror = () => reject(tx.error ?? req.error)
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB: transacción cancelada (¿sin espacio?)"))
    })
}

export class IdbOutboxStore implements OutboxStore {
    all() { return idbRequest<OutboxEntry[]>(STORE_OUTBOX, "readonly", s => s.getAll()) }
    async put(e: OutboxEntry) { await idbRequest(STORE_OUTBOX, "readwrite", s => s.put(e)) }
    async delete(key: string) { await idbRequest(STORE_OUTBOX, "readwrite", s => s.delete(key)) }
}

export class IdbBlobStore implements BlobStore {
    async get(path: string) { return (await idbRequest<ArrayBuffer | undefined>(STORE_BLOBS, "readonly", s => s.get(path))) ?? null }
    async put(path: string, data: ArrayBuffer) { await idbRequest(STORE_BLOBS, "readwrite", s => s.put(data, path)) }
    async delete(path: string) { await idbRequest(STORE_BLOBS, "readwrite", s => s.delete(path)) }
}
