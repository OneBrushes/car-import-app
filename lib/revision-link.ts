// Informe PDF de una revisión → Documentos del coche de Comprados (tipo «informe»).
// Lo usan la app (al generar el PDF o al abrir un coche ya comprado) y el MCP (pasar_a_comprados).
// No importa el cliente de Supabase: se lo pasa quien llama (el de la app o el del Worker).
import { DOCUMENTS_BUCKET, DOCUMENTS_TABLE, documentPath } from "./car-documents"
import { REVISIONS_TABLE, REVISION_BUCKET, type Revision } from "./revision-coche"

/** Lo mínimo del cliente de Supabase (la app y el Worker usan copias distintas de supabase-js) */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SupabaseClient = { from: (table: string) => any; storage: { from: (bucket: string) => any } }

type PdfRevision = Pick<Revision, "id" | "comprado_id" | "pdf_ruta" | "pdf_documento_id" | "nombre" | "fecha" | "titulo_coche">

export const revisionDocumentName = (r: Pick<Revision, "nombre" | "fecha" | "titulo_coche">) =>
    `Revisión ${r.nombre} ${r.fecha.slice(0, 10)}${r.titulo_coche ? ` - ${r.titulo_coche}` : ""}`.slice(0, 150)

/**
 * Copia el PDF de la revisión a Documentos del coche de Comprados. Si la revisión ya tenía un documento (PDF anterior),
 * se sustituye. Devuelve el id del documento, o null si la revisión no tiene PDF o el coche aún no está en Comprados.
 */
export async function attachRevisionPdf(client: SupabaseClient, rev: PdfRevision): Promise<string | null> {
    if (!rev.comprado_id || !rev.pdf_ruta) return null

    if (rev.pdf_documento_id) {
        const old = await client.from(DOCUMENTS_TABLE).select("id, ruta_storage").eq("id", rev.pdf_documento_id).maybeSingle()
        if (old.data) {
            await client.storage.from(DOCUMENTS_BUCKET).remove([old.data.ruta_storage])
            await client.from(DOCUMENTS_TABLE).delete().eq("id", old.data.id)
        }
    }

    const file = await client.storage.from(REVISION_BUCKET).download(rev.pdf_ruta)
    if (file.error || !file.data) throw new Error(`No se pudo leer el PDF de la revisión: ${file.error?.message ?? "vacío"}`)
    const bytes = new Uint8Array(await file.data.arrayBuffer())
    const nombre = revisionDocumentName(rev)
    const ruta = documentPath(rev.comprado_id, nombre, "application/pdf")
    const up = await client.storage.from(DOCUMENTS_BUCKET).upload(ruta, bytes, { contentType: "application/pdf", upsert: false })
    if (up.error) throw new Error(`No se pudo guardar el PDF en Documentos: ${up.error.message}`)

    const doc = await client.from(DOCUMENTS_TABLE)
        .insert({ comprado_id: rev.comprado_id, nombre, tipo: "informe", ruta_storage: ruta, tamano_bytes: bytes.byteLength })
        .select("id").single()
    if (doc.error) {
        await client.storage.from(DOCUMENTS_BUCKET).remove([ruta])
        throw new Error(`No se pudo apuntar el PDF en Documentos: ${doc.error.message}`)
    }
    const upd = await client.from(REVISIONS_TABLE).update({ pdf_documento_id: doc.data.id, updated_at: new Date().toISOString() }).eq("id", rev.id)
    if (upd.error) throw new Error(upd.error.message)
    return doc.data.id as string
}

/**
 * Revisiones de un coche de Comprados con PDF que aún no está en sus Documentos (p. ej. hechas en negociación, antes
 * de pasarlo a Comprados): copia cada PDF. ownerId limita a las revisiones de ese usuario (el Worker no tiene RLS).
 * Devuelve cuántos PDF se han copiado.
 */
export async function attachPendingRevisionPdfs(client: SupabaseClient, compradoId: string, ownerId?: string): Promise<number> {
    let q = client.from(REVISIONS_TABLE)
        .select("id, comprado_id, pdf_ruta, pdf_documento_id, nombre, fecha, titulo_coche")
        .eq("comprado_id", compradoId).not("pdf_ruta", "is", null).is("pdf_documento_id", null)
    if (ownerId) q = q.eq("user_id", ownerId)
    const { data, error } = await q
    if (error) throw new Error(error.message)
    let n = 0
    for (const rev of (data ?? []) as PdfRevision[]) {
        if (await attachRevisionPdf(client, rev)) n++
    }
    return n
}
