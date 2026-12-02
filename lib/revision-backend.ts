// Implementaciones de RevisionBackend:
//   · supabaseBackend: la de verdad (tablas revisiones_coche… y bucket privado revisiones-coches)
//   · DemoBackend: datos de ejemplo guardados en este navegador, para probar el flujo completo sin cuenta
//     (/revision?demo=1, solo en localhost). Simula la falta de red: si el navegador está sin conexión, falla igual.
import { supabase } from "./supabase"
import { withTimeout } from "./supabase-with-timeout"
import { attachPendingRevisionPdfs, attachRevisionPdf } from "./revision-link"
import {
    REVISIONS_TABLE, REVISION_BUCKET, REVISION_POINTS_TABLE, REVISION_SECTIONS_TABLE, TEMPLATE_POINTS_TABLE, TEMPLATE_SECTIONS_TABLE,
    type Revision, type RevisionBundle, type RevisionPoint, type RevisionSection,
} from "./revision-coche"
import { PLANTILLA_INICIAL } from "./revision-plantilla"
import { STORE_META, idbRequest, type RevisionTable } from "./revision-offline"
import type { CarInfo } from "./revision-local"
import type { CarRef, RevisionBackend, TemplatePoint, TemplateSection } from "./revision-api"

const REVISION_COLUMNS = "id, user_id, coche_claude_id, comprado_id, importado_id, nombre, fecha, titulo_coche, km_cuadro, xtool_km, espesor, veredicto, porcentaje, finalizada_en, pdf_ruta, pdf_documento_id, created_at, updated_at"

function toError(e: any): Error {
    if (e instanceof Error) return e
    const err = new Error(e?.message || e?.error || "Error del servidor") as Error & { status?: number }
    if (e?.status != null) err.status = Number(e.status)
    return err
}

/** Espera la respuesta de Supabase con tiempo máximo (con mala cobertura las peticiones se quedan colgadas) */
async function must<T>(q: PromiseLike<{ data: T; error: any }>, ms = 20000): Promise<T> {
    const { data, error } = await withTimeout(Promise.resolve(q), ms)
    if (error) throw toError(error)
    return data
}

const carTitle = (parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" ").trim() || "Coche"

export const supabaseBackend: RevisionBackend = {
    demo: false,

    async userId() {
        const { data } = await supabase.auth.getSession()
        return data.session?.user.id ?? null
    },

    async isOwner() {
        return Boolean(await must(supabase.rpc("is_claude_owner") as any, 10000))
    },

    async carInfo(ref: CarRef): Promise<CarInfo | null> {
        if (ref.cocheClaudeId) {
            const car = await must(supabase.from("coches_claude").select("id, marca, modelo, version, estado").eq("id", ref.cocheClaudeId).maybeSingle())
            if (!car) return null
            const bought = ref.compradoId ? { id: ref.compradoId }
                : await must(supabase.from("inventory_cars").select("id").eq("coche_claude_id", ref.cocheClaudeId).maybeSingle()).catch(() => null)
            return { cocheClaudeId: car.id, compradoId: bought?.id ?? null, titulo: carTitle([car.marca, car.modelo, car.version]), estado: car.estado }
        }
        if (ref.compradoId) {
            const car = await must(supabase.from("inventory_cars").select("id, brand, model, year, coche_claude_id, imported_car_id, logistic_status").eq("id", ref.compradoId).maybeSingle())
            if (!car) return null
            return {
                cocheClaudeId: car.coche_claude_id ?? null, compradoId: car.id, importadoId: car.imported_car_id ?? null,
                titulo: carTitle([car.brand, car.model, car.year ? `(${car.year})` : null]), estado: car.logistic_status,
            }
        }
        if (ref.importadoId) {
            const car = await must(supabase.from("imported_cars").select("id, brand, model, year, pipeline_stage").eq("id", ref.importadoId).maybeSingle())
            if (!car) return null
            // ¿Ya pasó a Comprados? Entonces la revisión se enlaza también a ese coche
            const bought = await must(supabase.from("inventory_cars").select("id").eq("imported_car_id", ref.importadoId).limit(1).maybeSingle()).catch(() => null)
            return { cocheClaudeId: null, compradoId: bought?.id ?? null, importadoId: car.id, titulo: carTitle([car.brand, car.model, car.year ? `(${car.year})` : null]), estado: car.pipeline_stage }
        }
        return null
    },

    async listRevisions(ref: CarRef) {
        const ors = [
            ref.cocheClaudeId ? `coche_claude_id.eq.${ref.cocheClaudeId}` : null,
            ref.compradoId ? `comprado_id.eq.${ref.compradoId}` : null,
            ref.importadoId ? `importado_id.eq.${ref.importadoId}` : null,
        ].filter(Boolean)
        if (!ors.length) return []
        return (await must(supabase.from(REVISIONS_TABLE).select(REVISION_COLUMNS).or(ors.join(","))
            .order("fecha", { ascending: false }).order("created_at", { ascending: false }))) as Revision[]
    },

    async loadBundle(id: string): Promise<RevisionBundle | null> {
        const [revision, secciones, puntos] = await Promise.all([
            must(supabase.from(REVISIONS_TABLE).select(REVISION_COLUMNS).eq("id", id).maybeSingle()),
            must(supabase.from(REVISION_SECTIONS_TABLE).select("*").eq("revision_id", id).order("orden")),
            must(supabase.from(REVISION_POINTS_TABLE).select("*").eq("revision_id", id).order("orden")),
        ])
        if (!revision) return null
        return {
            revision: { ...(revision as Revision), xtool_km: (revision as Revision).xtool_km ?? [], espesor: (revision as Revision).espesor ?? {} },
            secciones: secciones as RevisionSection[],
            puntos: (puntos as RevisionPoint[]).map(p => ({ ...p, fotos: p.fotos ?? [] })),
        }
    },

    async deleteRevision(id: string) {
        const uid = await this.userId()
        await must(supabase.from(REVISIONS_TABLE).delete().eq("id", id))
        // Fotos e informe de la revisión (lo que no se pueda borrar se queda en el bucket, sin enlazar a nada)
        if (uid) {
            const { data } = await supabase.storage.from(REVISION_BUCKET).list(`${uid}/${id}`, { limit: 1000 })
            if (data?.length) await supabase.storage.from(REVISION_BUCKET).remove(data.map(f => `${uid}/${id}/${f.name}`))
        }
    },

    async loadTemplate(includeInactive = false) {
        const [secs, pts] = await Promise.all([
            must(supabase.from(TEMPLATE_SECTIONS_TABLE).select("id, orden, titulo, activa").order("orden")),
            must(supabase.from(TEMPLATE_POINTS_TABLE).select("id, seccion_id, orden, texto, ayuda, clave, activo").order("orden")),
        ])
        return (secs as Omit<TemplateSection, "puntos">[])
            .filter(s => includeInactive || s.activa)
            .map(s => ({ ...s, puntos: (pts as TemplatePoint[]).filter(p => p.seccion_id === s.id && (includeInactive || p.activo)) }))
    },

    async saveTemplateSection(row) {
        await must(supabase.from(TEMPLATE_SECTIONS_TABLE).upsert({ ...row, updated_at: new Date().toISOString() }))
    },

    async saveTemplatePoint(row) {
        await must(supabase.from(TEMPLATE_POINTS_TABLE).upsert({ ...row, updated_at: new Date().toISOString() }))
    },

    async createRevision(bundle: RevisionBundle) {
        // upsert: si se corta a medias, se puede repetir sin duplicar nada
        await must(supabase.from(REVISIONS_TABLE).upsert(bundle.revision))
        if (bundle.secciones.length) await must(supabase.from(REVISION_SECTIONS_TABLE).upsert(bundle.secciones))
        for (let i = 0; i < bundle.puntos.length; i += 100) {
            await must(supabase.from(REVISION_POINTS_TABLE).upsert(bundle.puntos.slice(i, i + 100)), 30000)
        }
    },

    async patch(table: RevisionTable, rowId: string, patch: Record<string, unknown>) {
        await must(supabase.from(table).update({ ...patch, updated_at: new Date().toISOString() }).eq("id", rowId))
    },

    async uploadPhoto(path: string, data: Blob) {
        await must(supabase.storage.from(REVISION_BUCKET).upload(path, data, { contentType: data.type || "image/jpeg", upsert: true }) as any, 90000)
    },

    async removePhoto(path: string) {
        await must(supabase.storage.from(REVISION_BUCKET).remove([path]) as any)
    },

    async signedUrls(paths: string[]) {
        if (!paths.length) return {}
        const data = await must(supabase.storage.from(REVISION_BUCKET).createSignedUrls(paths, 3600) as any) as { path: string | null; signedUrl: string }[]
        return Object.fromEntries(data.filter(d => d.path && d.signedUrl).map(d => [d.path!, d.signedUrl]))
    },

    async download(path: string) {
        return await must(supabase.storage.from(REVISION_BUCKET).download(path) as any, 60000) as Blob
    },

    async uploadPdf(path: string, pdf: Blob) {
        await must(supabase.storage.from(REVISION_BUCKET).upload(path, pdf, { contentType: "application/pdf", upsert: true }) as any, 120000)
    },

    attachPdf: (revision: Revision) => attachRevisionPdf(supabase, revision),
    attachPendingPdfs: (compradoId: string) => attachPendingRevisionPdfs(supabase, compradoId),
}

// --- Demo -------------------------------------------------------------------------------------------------------------

interface DemoDb {
    template: TemplateSection[]
    revisiones: Revision[]
    secciones: RevisionSection[]
    puntos: RevisionPoint[]
    files: Record<string, { data: ArrayBuffer; type: string }>
    docs: { id: string; comprado_id: string; nombre: string; ruta: string }[]
}

export const DEMO_USER = "00000000-0000-4000-8000-000000000001"
export const DEMO_CLAUDE_ID = "00000000-0000-4000-8000-000000000c01"
export const DEMO_COMPRADO_ID = "00000000-0000-4000-8000-000000000b01"

const demoTemplate = (): TemplateSection[] => PLANTILLA_INICIAL.map((s, i) => {
    const sid = `00000000-0000-4000-9000-${String(i + 1).padStart(12, "0")}`
    return {
        id: sid, orden: i + 1, titulo: s.titulo, activa: true,
        puntos: s.puntos.map((p, j) => ({ id: `00000000-0000-4000-a${String(i + 1).padStart(3, "0")}-${String(j + 1).padStart(12, "0")}`, seccion_id: sid, orden: j + 1, ...p, activo: true })),
    }
})

export class DemoBackend implements RevisionBackend {
    readonly demo = true
    private db: DemoDb | null = null
    /** Coche de la demo: en negociación (Guardados) o ya en Comprados */
    constructor(private bought = false) { }

    private async net() {
        await new Promise(r => setTimeout(r, 120))
        if (typeof navigator !== "undefined" && navigator.onLine === false) throw new TypeError("Failed to fetch")
    }
    private async load(): Promise<DemoDb> {
        if (this.db) return this.db
        const saved = await idbRequest<{ value: DemoDb } | undefined>(STORE_META, "readonly", s => s.get("demo-db")).catch(() => undefined)
        this.db = saved?.value ?? { template: demoTemplate(), revisiones: [], secciones: [], puntos: [], files: {}, docs: [] }
        return this.db
    }
    private async save() { await idbRequest(STORE_META, "readwrite", s => s.put({ key: "demo-db", value: this.db })) }

    async userId() { return DEMO_USER }
    async isOwner() { await this.net(); return true }
    async carInfo(ref: CarRef): Promise<CarInfo> {
        await this.net()
        if (ref.importadoId) return { cocheClaudeId: null, compradoId: ref.compradoId ?? null, importadoId: ref.importadoId, titulo: "Volkswagen Golf R 2.0 TSI 4Motion DSG (demo)", estado: "negotiating" }
        return { cocheClaudeId: DEMO_CLAUDE_ID, compradoId: this.bought ? DEMO_COMPRADO_ID : ref.compradoId ?? null, titulo: "Volkswagen Golf R 2.0 TSI 4Motion DSG (demo)", estado: this.bought ? "reserved" : "negociacion" }
    }
    async listRevisions(ref: CarRef) {
        await this.net()
        const db = await this.load()
        return db.revisiones.filter(r => (ref.cocheClaudeId && r.coche_claude_id === ref.cocheClaudeId) || (ref.compradoId && r.comprado_id === ref.compradoId) || (ref.importadoId && r.importado_id === ref.importadoId))
            .sort((a, b) => b.fecha.localeCompare(a.fecha) || (b.created_at ?? "").localeCompare(a.created_at ?? ""))
    }
    async loadBundle(id: string) {
        await this.net()
        const db = await this.load()
        const revision = db.revisiones.find(r => r.id === id)
        if (!revision) return null
        return structuredClone({ revision, secciones: db.secciones.filter(s => s.revision_id === id), puntos: db.puntos.filter(p => p.revision_id === id) })
    }
    async deleteRevision(id: string) {
        await this.net()
        const db = await this.load()
        db.revisiones = db.revisiones.filter(r => r.id !== id)
        db.secciones = db.secciones.filter(s => s.revision_id !== id)
        db.puntos = db.puntos.filter(p => p.revision_id !== id)
        await this.save()
    }
    async loadTemplate(includeInactive = false) {
        await this.net()
        const db = await this.load()
        return structuredClone(db.template.filter(s => includeInactive || s.activa).map(s => ({ ...s, puntos: s.puntos.filter(p => includeInactive || p.activo) })))
    }
    async saveTemplateSection(row: Omit<TemplateSection, "puntos">) {
        await this.net()
        const db = await this.load()
        const i = db.template.findIndex(s => s.id === row.id)
        if (i >= 0) db.template[i] = { ...db.template[i], ...row }
        else db.template.push({ ...row, puntos: [] })
        await this.save()
    }
    async saveTemplatePoint(row: TemplatePoint) {
        await this.net()
        const db = await this.load()
        for (const s of db.template) s.puntos = s.puntos.filter(p => p.id !== row.id)
        db.template.find(s => s.id === row.seccion_id)?.puntos.push(row)
        await this.save()
    }
    async createRevision(bundle: RevisionBundle) {
        await this.net()
        const db = await this.load()
        const id = bundle.revision.id
        db.revisiones = [...db.revisiones.filter(r => r.id !== id), structuredClone(bundle.revision)]
        db.secciones = [...db.secciones.filter(s => s.revision_id !== id), ...structuredClone(bundle.secciones)]
        db.puntos = [...db.puntos.filter(p => p.revision_id !== id), ...structuredClone(bundle.puntos)]
        await this.save()
    }
    async patch(table: RevisionTable, rowId: string, patch: Record<string, unknown>) {
        await this.net()
        const db = await this.load()
        const list = (table === REVISIONS_TABLE ? db.revisiones : table === REVISION_SECTIONS_TABLE ? db.secciones : db.puntos) as { id: string }[]
        const i = list.findIndex(r => r.id === rowId)
        if (i >= 0) list[i] = { ...list[i], ...patch, updated_at: new Date().toISOString() } as { id: string }
        await this.save()
    }
    async uploadPhoto(path: string, data: Blob) {
        await this.net()
        const db = await this.load()
        db.files[path] = { data: await data.arrayBuffer(), type: data.type }
        await this.save()
    }
    async removePhoto(path: string) {
        await this.net()
        const db = await this.load()
        delete db.files[path]
        await this.save()
    }
    async signedUrls(paths: string[]) {
        await this.net()
        const db = await this.load()
        return Object.fromEntries(paths.filter(p => db.files[p]).map(p => [p, URL.createObjectURL(new Blob([db.files[p].data], { type: db.files[p].type }))]))
    }
    async download(path: string) {
        await this.net()
        const db = await this.load()
        const f = db.files[path]
        if (!f) throw new Error("No existe el archivo")
        return new Blob([f.data], { type: f.type })
    }
    async uploadPdf(path: string, pdf: Blob) { return this.uploadPhoto(path, pdf) }
    async attachPdf(revision: Revision) {
        await this.net()
        if (!revision.comprado_id || !revision.pdf_ruta) return null
        const db = await this.load()
        const id = crypto.randomUUID()
        db.docs = [...db.docs.filter(d => d.id !== revision.pdf_documento_id), { id, comprado_id: revision.comprado_id, nombre: `Revisión ${revision.nombre}`, ruta: revision.pdf_ruta }]
        const r = db.revisiones.find(x => x.id === revision.id)
        if (r) r.pdf_documento_id = id
        await this.save()
        return id
    }
    async attachPendingPdfs(compradoId: string) {
        const db = await this.load()
        let n = 0
        for (const r of db.revisiones.filter(x => x.comprado_id === compradoId && x.pdf_ruta && !x.pdf_documento_id)) if (await this.attachPdf(r)) n++
        return n
    }
}

/** ¿Se puede usar la demo? Solo en este ordenador (localhost) */
export const demoAllowed = () => typeof window !== "undefined" && ["localhost", "127.0.0.1"].includes(window.location.hostname)
