// Tipos de la plantilla y lo que la pantalla de revisión necesita del servidor (RevisionBackend).
// Hay dos implementaciones (lib/revision-backend.ts): Supabase y una demo local para probar el flujo sin cuenta.
import type { SyncApi } from "./revision-offline"
import type { CarInfo } from "./revision-local"
import type { Revision, RevisionBundle, RevisionPoint, RevisionSection } from "./revision-coche"

export interface TemplatePoint {
    id: string
    seccion_id: string
    orden: number
    texto: string
    ayuda: string | null
    clave: boolean
    activo: boolean
}

export interface TemplateSection {
    id: string
    orden: number
    titulo: string
    activa: boolean
    puntos: TemplatePoint[]
}

export interface CarRef { cocheClaudeId?: string | null; compradoId?: string | null; importadoId?: string | null }

export interface RevisionBackend extends SyncApi {
    readonly demo: boolean
    /** id del usuario con sesión (null = sin sesión) */
    userId(): Promise<string | null>
    /** Solo el dueño de «Guardados por Claude» puede usar las revisiones (mismas reglas que coches_claude) */
    isOwner(): Promise<boolean>
    carInfo(ref: CarRef): Promise<CarInfo | null>
    listRevisions(ref: CarRef): Promise<Revision[]>
    loadBundle(id: string): Promise<RevisionBundle | null>
    deleteRevision(id: string): Promise<void>
    loadTemplate(includeInactive?: boolean): Promise<TemplateSection[]>
    saveTemplateSection(row: Omit<TemplateSection, "puntos">): Promise<void>
    saveTemplatePoint(row: TemplatePoint): Promise<void>
    signedUrls(paths: string[]): Promise<Record<string, string>>
    download(path: string): Promise<Blob>
    uploadPdf(path: string, pdf: Blob): Promise<void>
    /** Copia el PDF a Documentos si el coche está en Comprados; devuelve el id del documento */
    attachPdf(revision: Revision): Promise<string | null>
    /** PDF de revisiones hechas antes de pasar el coche a Comprados que aún no están en sus Documentos */
    attachPendingPdfs(compradoId: string): Promise<number>
}

export const newId = (): string =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, c => (Number(c) ^ (Math.random() * 16) >> (Number(c) / 4)).toString(16))

/** Hoy en formato AAAA-MM-DD (hora local) */
export const todayIso = () => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

/**
 * Nueva revisión: copia de la plantilla activa en este momento (secciones y puntos activos, en su orden).
 * Los ids se crean aquí para poder crearla y editarla sin conexión.
 */
export function bundleFromTemplate(
    template: TemplateSection[],
    opts: { userId: string; car: CarInfo; nombre: string; fecha: string },
    makeId: () => string = newId,
): RevisionBundle {
    const now = new Date().toISOString()
    const revisionId = makeId()
    const secciones: RevisionSection[] = []
    const puntos: RevisionPoint[] = []
    const activas = template.filter(s => s.activa).sort((a, b) => a.orden - b.orden)
    activas.forEach((s, i) => {
        const seccionId = makeId()
        const activos = s.puntos.filter(p => p.activo).sort((a, b) => a.orden - b.orden)
        if (!activos.length) return
        secciones.push({ id: seccionId, revision_id: revisionId, orden: i + 1, titulo: s.titulo, notas: null, updated_at: now })
        activos.forEach((p, j) => puntos.push({
            id: makeId(), revision_id: revisionId, seccion_id: seccionId, orden: j + 1,
            texto: p.texto, ayuda: p.ayuda, clave: p.clave,
            estado: "pendiente", nota: null, coste_estimado: null, fotos: [], updated_at: now,
        }))
    })
    const revision: Revision = {
        id: revisionId,
        user_id: opts.userId,
        coche_claude_id: opts.car.cocheClaudeId,
        comprado_id: opts.car.compradoId,
        importado_id: opts.car.importadoId ?? null,
        nombre: opts.nombre.trim().slice(0, 80) || "Revisión",
        fecha: opts.fecha,
        titulo_coche: opts.car.titulo.slice(0, 300),
        km_cuadro: null,
        xtool_km: [],
        espesor: {},
        veredicto: null,
        porcentaje: 0,
        finalizada_en: null,
        pdf_ruta: null,
        pdf_documento_id: null,
        created_at: now,
        updated_at: now,
    }
    return { revision, secciones, puntos }
}

/** Ruta de una foto en el bucket: "<user_id>/<revision_id>/<punto_id>-<marca de tiempo>.jpg" */
export const photoPath = (userId: string, revisionId: string, pointId: string, now = Date.now()) =>
    `${userId}/${revisionId}/${pointId}-${now}-${Math.random().toString(36).slice(2, 6)}.jpg`

export const pdfPath = (userId: string, revisionId: string, now = Date.now()) => `${userId}/${revisionId}/informe-${now}.pdf`
