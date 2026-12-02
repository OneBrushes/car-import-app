// Copia local (IndexedDB) de las revisiones para abrirlas y seguir editándolas sin red, aunque se cierre la app:
//   · snapshots: la revisión completa (puntos, notas, mediciones) + miniaturas de sus fotos (data URL)
//   · meta: la plantilla (para crear revisiones sin red) y la lista de revisiones de cada coche
import { STORE_META, STORE_SNAPSHOTS, idbRequest } from "./revision-offline"
import type { Revision, RevisionBundle } from "./revision-coche"
import type { TemplateSection } from "./revision-api"

export interface RevisionSnapshot {
    id: string
    bundle: RevisionBundle
    /** ruta de la foto → miniatura (data URL JPEG pequeña) */
    thumbs: Record<string, string>
    savedAt: string
}

export interface CarInfo {
    cocheClaudeId: string | null
    compradoId: string | null
    importadoId?: string | null
    titulo: string
    estado?: string | null
}

export const carKey = (car: { cocheClaudeId?: string | null; compradoId?: string | null; importadoId?: string | null }) =>
    car.compradoId ? `comprado:${car.compradoId}` : car.importadoId ? `importado:${car.importadoId}` : `claude:${car.cocheClaudeId}`

export async function getSnapshot(id: string): Promise<RevisionSnapshot | null> {
    try { return (await idbRequest<RevisionSnapshot | undefined>(STORE_SNAPSHOTS, "readonly", s => s.get(id))) ?? null } catch { return null }
}

export async function putSnapshot(snap: RevisionSnapshot): Promise<void> {
    await idbRequest(STORE_SNAPSHOTS, "readwrite", s => s.put(snap))
}

export async function allSnapshots(): Promise<RevisionSnapshot[]> {
    try { return await idbRequest<RevisionSnapshot[]>(STORE_SNAPSHOTS, "readonly", s => s.getAll()) } catch { return [] }
}

/** Revisiones guardadas en este móvil de un coche */
export async function snapshotsForCar(car: { cocheClaudeId?: string | null; compradoId?: string | null; importadoId?: string | null }): Promise<Revision[]> {
    const all = await allSnapshots()
    return all.map(s => s.bundle.revision).filter(r =>
        (car.cocheClaudeId && r.coche_claude_id === car.cocheClaudeId) || (car.compradoId && r.comprado_id === car.compradoId)
        || (car.importadoId && r.importado_id === car.importadoId))
}

async function getMeta<T>(key: string): Promise<T | null> {
    try { return ((await idbRequest<{ key: string; value: T } | undefined>(STORE_META, "readonly", s => s.get(key)))?.value) ?? null } catch { return null }
}
async function setMeta<T>(key: string, value: T): Promise<void> {
    try { await idbRequest(STORE_META, "readwrite", s => s.put({ key, value })) } catch { /* sin IndexedDB: solo se pierde la copia local */ }
}

export const getCachedTemplate = () => getMeta<TemplateSection[]>("plantilla")
export const setCachedTemplate = (t: TemplateSection[]) => setMeta("plantilla", t)

export const getCachedCar = (key: string) => getMeta<{ info: CarInfo; revisiones: Revision[] }>(`coche:${key}`)
export const setCachedCar = (key: string, value: { info: CarInfo; revisiones: Revision[] }) => setMeta(`coche:${key}`, value)

/** Cuánto ocupa lo guardado y cuánto deja el navegador (si lo dice) */
export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
    try {
        const est = await navigator.storage?.estimate?.()
        return est ? { usage: est.usage ?? 0, quota: est.quota ?? 0 } : null
    } catch { return null }
}

/** Pide al navegador que no borre lo guardado si se queda sin espacio (Chrome lo da en apps instaladas) */
export async function requestPersistentStorage() {
    try { if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist() } catch { }
}
