// Documentos de los coches de Comprados (PDF, fotos, facturas): tabla coche_documentos + bucket privado "documentos-coches".
// Ruta en Storage: "<id de Comprados>/<marca de tiempo>-<nombre>.<ext>". Las reglas de acceso del bucket miran los
// 36 primeros caracteres (el id del coche): puede verlo quien puede ver ese coche en Comprados.

export const DOCUMENTS_BUCKET = "documentos-coches"
export const DOCUMENTS_TABLE = "coche_documentos"
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024

export const DOCUMENT_TYPES = ["viaje", "tramites", "factura", "informe", "otro"] as const
export type DocumentType = (typeof DOCUMENT_TYPES)[number]
export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
    viaje: "Viaje", tramites: "Trámites", factura: "Factura", informe: "Informe", otro: "Otro",
}
export const DOCUMENT_TYPE_ICONS: Record<DocumentType, string> = { viaje: "✈️", tramites: "📄", factura: "🧾", informe: "📋", otro: "📎" }

export const DOCUMENT_MIME_EXT: Record<string, string> = {
    "application/pdf": "pdf",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/heic": "heic",
    "image/heif": "heif",
}
export const ACCEPTED_DOCUMENT_TYPES = Object.keys(DOCUMENT_MIME_EXT)

export interface CarDocument {
    id: string
    comprado_id: string
    nombre: string
    tipo: DocumentType
    ruta_storage: string
    tamano_bytes: number | null
    creado_en: string
}

/** Tipo real del archivo por sus primeros bytes (no nos fiamos de la extensión ni de lo que diga quien lo manda) */
export function sniffMime(bytes: Uint8Array): string | null {
    const b = bytes
    const ascii = (from: number, to: number) => String.fromCharCode(...b.slice(from, to))
    if (b.length >= 5 && ascii(0, 5) === "%PDF-") return "application/pdf"
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg"
    if (b.length >= 8 && b[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png"
    if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp"
    if (b.length >= 12 && ascii(4, 8) === "ftyp") {
        const brand = ascii(8, 12)
        if (/^hei[cxs]|^hev[cx]/.test(brand)) return "image/heic"
        if (/^mif1|^msf1/.test(brand)) return "image/heif"
    }
    return null
}

/** Nombre limpio para la ruta de Storage (sin acentos, espacios ni caracteres raros) */
export function safeFileName(name: string): string {
    const base = name.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\.[a-z0-9]{2,5}$/i, "")
        .replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80)
    return base || "documento"
}

/** Nombre para mostrar: sin la extensión del archivo */
export const displayName = (fileName: string) => fileName.replace(/\.[a-z0-9]{2,5}$/i, "").trim() || fileName

export function documentPath(compradoId: string, nombre: string, mime: string, now = Date.now()): string {
    const ext = DOCUMENT_MIME_EXT[mime] ?? "bin"
    return `${compradoId}/${now}-${safeFileName(nombre)}.${ext}`
}

export function formatBytes(n: number | null | undefined): string {
    if (n == null) return ""
    if (n < 1024) return `${n} B`
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
    return `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} MB`
}

/** Comprobación antes de subir: tipo permitido y tamaño */
export function validateDocument(mime: string | null, size: number): string | null {
    if (!mime || !DOCUMENT_MIME_EXT[mime]) return "Solo se pueden subir PDF o imágenes (JPG, PNG, WEBP, HEIC)"
    if (size > MAX_DOCUMENT_BYTES) return `El archivo pesa ${formatBytes(size)}: el máximo son 20 MB`
    if (size <= 0) return "El archivo está vacío"
    return null
}

/** Lista en texto para el MCP (con enlace temporal para abrir cada documento si se da) */
export function documentsText(docs: CarDocument[], urls: Record<string, string | undefined> = {}): string {
    if (!docs.length) return "Este coche no tiene documentos."
    return docs.map(d => {
        const date = new Date(d.creado_en).toLocaleDateString("es-ES")
        const head = `${DOCUMENT_TYPE_ICONS[d.tipo] ?? "📎"} ${d.nombre} · ${DOCUMENT_TYPE_LABELS[d.tipo] ?? d.tipo} · ${date}${d.tamano_bytes ? ` · ${formatBytes(d.tamano_bytes)}` : ""} · id ${d.id}`
        return urls[d.id] ? `${head}\n  ${urls[d.id]}` : head
    }).join("\n")
}
