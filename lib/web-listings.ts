// Coches a la venta en la web pública (www.nordrivecars.com/coches) y solicitudes de información.
// Lo usan el Worker (endpoints /api/web/*) y la app. Ver supabase/2026-11_web_coches.sql.

export const WEB_SITE_URL = "https://www.nordrivecars.com"
/** Orígenes que pueden llamar a /api/web/* (la web y su vista previa local) */
export const WEB_ORIGINS = ["https://www.nordrivecars.com", "https://nordrivecars.com", "http://localhost:3000", "http://localhost:3001"]
export const MAX_WEB_PHOTOS = 20
/** Solicitudes como mucho por persona (email, teléfono o IP) y hora */
export const LEAD_RATE_LIMIT = 3

/** Lo que ve el público de un coche. NUNCA precio de compra, gastos, señal, documentos ni datos del vendedor */
export interface WebCar {
    id: string
    titulo: string
    marca: string
    modelo: string
    anio: number | null
    km: number | null
    potencia_cv: number | null
    combustible: string | null
    precio: number | null
    descripcion: string | null
    fotos: string[]
    publicado_en: string | null
}

interface InventoryRow {
    id: string; brand: string; model: string; year?: number | null; mileage?: number | string | null
    precio_web?: number | string | null; descripcion_web?: string | null; publicado_web_en?: string | null; created_at?: string | null
}
interface ClaudeRow { foto_url?: string | null; fotos?: string[] | null; potencia_cv?: number | null; combustible?: string | null; km?: number | null; anio?: number | null }
interface ImportedRow { images?: string[] | null; image_url?: string | null }

const httpsOnly = (list: (string | null | undefined)[]) =>
    [...new Set(list.filter((u): u is string => typeof u === "string" && /^https:\/\//.test(u)))]

/** Ficha pública a partir del coche de Comprados y del coche del que viene (fotos y datos técnicos) */
export function toWebCar(row: InventoryRow, claude?: ClaudeRow | null, imported?: ImportedRow | null): WebCar {
    const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v))
    const fotos = httpsOnly([claude?.foto_url, ...(claude?.fotos ?? []), ...(imported?.images ?? []), imported?.image_url]).slice(0, MAX_WEB_PHOTOS)
    const precio = num(row.precio_web)
    return {
        id: row.id,
        titulo: `${row.brand} ${row.model}`.trim(),
        marca: row.brand,
        modelo: row.model,
        anio: num(row.year) ?? claude?.anio ?? null,
        km: num(row.mileage) ?? claude?.km ?? null,
        potencia_cv: claude?.potencia_cv ?? null,
        combustible: claude?.combustible ?? null,
        precio: precio && precio > 0 ? Math.round(precio) : null,
        descripcion: row.descripcion_web?.trim() || null,
        fotos,
        publicado_en: row.publicado_web_en ?? row.created_at ?? null,
    }
}

export interface LeadInput {
    coche_id?: unknown; nombre?: unknown; email?: unknown; telefono?: unknown; mensaje?: unknown
    /** Campo trampa invisible: si viene relleno es un robot */
    empresa?: unknown
    acepta?: unknown
}
export interface Lead { coche_id: string; nombre: string; email: string | null; telefono: string | null; mensaje: string | null }

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "")

/** Valida el formulario de la web. robot = true → responder "ok" sin guardar nada */
export function validateLead(input: LeadInput): { ok: true; lead: Lead } | { ok: false; error: string; robot?: boolean } {
    if (str(input.empresa, 200)) return { ok: false, error: "spam", robot: true }
    const coche_id = str(input.coche_id, 40)
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(coche_id)) return { ok: false, error: "Coche no válido" }
    const nombre = str(input.nombre, 100)
    if (nombre.length < 2) return { ok: false, error: "Escribe tu nombre" }
    const email = str(input.email, 200).toLowerCase()
    const telefono = str(input.telefono, 30).replace(/[^\d+ ]/g, "").replace(/\s+/g, " ").trim()
    if (!email && !telefono) return { ok: false, error: "Deja un email o un teléfono para poder contestarte" }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { ok: false, error: "El email no parece correcto" }
    if (telefono && telefono.replace(/\D/g, "").length < 9) return { ok: false, error: "El teléfono no parece correcto" }
    if (input.acepta !== true) return { ok: false, error: "Tienes que aceptar que usemos tus datos para contestarte" }
    const mensaje = str(input.mensaje, 2000)
    return { ok: true, lead: { coche_id, nombre, email: email || null, telefono: telefono || null, mensaje: mensaje || null } }
}

/** Huella de la IP (SHA-256 con sal) para limitar abusos sin guardar la IP */
export async function ipHash(ip: string, salt: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${ip}`))
    return [...new Uint8Array(digest)].slice(0, 16).map(b => b.toString(16).padStart(2, "0")).join("")
}

/** Notificación al móvil cuando llega una solicitud */
export function leadNotice(car: { brand: string; model: string }, lead: Lead) {
    const contacto = [lead.telefono, lead.email].filter(Boolean).join(" · ")
    return {
        title: `📩 Solicitud: ${car.brand} ${car.model}`,
        body: [`${lead.nombre}${contacto ? ` · ${contacto}` : ""}`, lead.mensaje ? lead.mensaje.slice(0, 140) : null].filter(Boolean).join("\n"),
        url: "/?tab=requests",
        tag: `solicitud-${lead.coche_id}`,
    }
}

/** Enlace de WhatsApp para contestar (teléfonos españoles sin prefijo → +34) */
export function whatsappLink(telefono: string, texto: string): string {
    let digits = telefono.replace(/\D/g, "")
    if (digits.length === 9) digits = `34${digits}`
    return `https://wa.me/${digits}?text=${encodeURIComponent(texto)}`
}

/** Enlace a la ficha del coche en la web */
export const webCarUrl = (id: string) => `${WEB_SITE_URL}/coches/?coche=${id}`

// --- Formulario «Pide tu coche» (sustituye al de Tally) ---------------------------------------------------------------

/** Campos del formulario (los mismos que las columnas de solicitudes_importacion) */
export const CAR_REQUEST_FIELDS = ["region", "uso", "presupuesto", "coche_buscado", "plazo", "objetivo", "freno", "como_nos_conocio"] as const
export type CarRequestField = (typeof CAR_REQUEST_FIELDS)[number]

export const CAR_REQUEST_LABELS: Record<CarRequestField, string> = {
    region: "De dónde es",
    uso: "Uso",
    presupuesto: "Presupuesto total",
    coche_buscado: "Coche que busca",
    plazo: "Cuándo lo quiere",
    objetivo: "Qué quiere conseguir",
    freno: "Qué le frena",
    como_nos_conocio: "Cómo nos conoció",
}

export interface CarRequest extends Record<CarRequestField, string> { nombre: string; email: string; telefono: string }

/** Valida el formulario «Pide tu coche». Todas las preguntas son obligatorias, como en Tally */
export function validateCarRequest(input: Record<string, unknown>): { ok: true; request: CarRequest } | { ok: false; error: string; robot?: boolean } {
    if (str(input.empresa, 200)) return { ok: false, error: "spam", robot: true }
    const nombre = str(input.nombre, 100)
    if (nombre.length < 2) return { ok: false, error: "Escribe tu nombre y apellidos" }
    const email = str(input.email, 200).toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { ok: false, error: "El correo electrónico no parece correcto" }
    const telefono = str(input.telefono, 30).replace(/[^\d+ ]/g, "").replace(/\s+/g, " ").trim()
    if (telefono.replace(/\D/g, "").length < 9) return { ok: false, error: "El teléfono no parece correcto" }
    const answers = {} as Record<CarRequestField, string>
    for (const f of CAR_REQUEST_FIELDS) {
        const v = str(input[f], f === "coche_buscado" || f === "freno" ? 2000 : 200)
        if (!v) return { ok: false, error: `Falta responder: ${CAR_REQUEST_LABELS[f]}` }
        answers[f] = v
    }
    if (input.acepta !== true) return { ok: false, error: "Tienes que aceptar que usemos tus datos para contactarte" }
    return { ok: true, request: { nombre, email, telefono, ...answers } }
}

/** Notificación al móvil cuando llega una solicitud «Pide tu coche» */
export function carRequestNotice(r: Pick<CarRequest, "nombre" | "coche_buscado" | "presupuesto" | "plazo" | "telefono">) {
    return {
        title: `🚗 Pide tu coche: ${r.nombre}`,
        body: [r.coche_buscado.replace(/\s+/g, " ").slice(0, 110), `${r.presupuesto} · ${r.plazo} · ${r.telefono}`].join("\n"),
        url: "/?tab=requests",
        tag: "pide-tu-coche",
    }
}
