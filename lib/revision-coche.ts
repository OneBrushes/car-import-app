// «Revisión del coche»: checklist de inspección en el concesionario (coches en negociación o reservados).
// Lógica pura que comparten la app, el modo sin conexión, el PDF y el MCP (leer_revision): veredicto, avisos de km
// de la XTOOL, avisos del espesómetro, % revisado, costes de los fallos y el resumen en texto.
//
// Tablas (supabase/2026-12_revision_coche.sql): revisiones_coche → revision_secciones → revision_puntos.
// Al crear una revisión se COPIA la plantilla (revision_plantilla_*): si luego cambia, las revisiones viejas no cambian.

export const REVISIONS_TABLE = "revisiones_coche"
export const REVISION_SECTIONS_TABLE = "revision_secciones"
export const REVISION_POINTS_TABLE = "revision_puntos"
export const TEMPLATE_SECTIONS_TABLE = "revision_plantilla_secciones"
export const TEMPLATE_POINTS_TABLE = "revision_plantilla_puntos"
/** Bucket privado de fotos y PDF. Ruta: "<user_id>/<revision_id>/<archivo>" */
export const REVISION_BUCKET = "revisiones-coches"

export const POINT_STATES = ["pendiente", "ok", "fallo", "na"] as const
export type PointState = (typeof POINT_STATES)[number]
export const POINT_STATE_LABELS: Record<PointState, string> = { pendiente: "Sin revisar", ok: "OK", fallo: "Fallo", na: "No aplica" }

export interface RevisionPoint {
    id: string
    revision_id: string
    seccion_id: string
    orden: number
    texto: string
    ayuda: string | null
    clave: boolean
    estado: PointState
    nota: string | null
    /** Coste estimado del fallo en euros (para negociar el precio) */
    coste_estimado: number | null
    /** Rutas en el bucket revisiones-coches */
    fotos: string[]
    updated_at?: string
}

export interface RevisionSection {
    id: string
    revision_id: string
    orden: number
    titulo: string
    notas: string | null
    updated_at?: string
}

/** Lectura de kilometraje de una centralita con la XTOOL D8S (p. ej. "17 Cuadro" → 95.000) */
export interface XtoolReading { centralita: string; km: number | null }

export const THICKNESS_PARTS = [
    "capo", "techo", "porton",
    "aleta_del_izq", "aleta_del_der",
    "puerta_izq", "puerta_der",
    "aleta_tras_izq", "aleta_tras_der",
    "paragolpes_del", "paragolpes_tras",
] as const
export type ThicknessPart = (typeof THICKNESS_PARTS)[number]
export const THICKNESS_LABELS: Record<ThicknessPart, string> = {
    capo: "Capó",
    techo: "Techo",
    porton: "Portón",
    aleta_del_izq: "Aleta delantera izq.",
    aleta_del_der: "Aleta delantera der.",
    puerta_izq: "Puerta izq.",
    puerta_der: "Puerta der.",
    aleta_tras_izq: "Aleta trasera izq.",
    aleta_tras_der: "Aleta trasera der.",
    paragolpes_del: "Paragolpes delantero",
    paragolpes_tras: "Paragolpes trasero",
}
/** Parejas izquierda/derecha para comparar */
export const THICKNESS_PAIRS: { label: string; izq: ThicknessPart; der: ThicknessPart }[] = [
    { label: "Aletas delanteras", izq: "aleta_del_izq", der: "aleta_del_der" },
    { label: "Puertas", izq: "puerta_izq", der: "puerta_der" },
    { label: "Aletas traseras", izq: "aleta_tras_izq", der: "aleta_tras_der" },
]
export type Thickness = Partial<Record<ThicknessPart, number | null>>

/** Umbrales del espesómetro en µm */
export const THICKNESS_ORANGE = 250
export const THICKNESS_RED = 500
export const ROOF_RED = 250
/** Diferencia izquierda/derecha a partir de la que se marca en naranja (µm) */
export const THICKNESS_PAIR_DIFF = 100

export const VERDICTS = ["ok", "revisar", "no_comprar"] as const
export type Verdict = (typeof VERDICTS)[number]
export const VERDICT_LABELS: Record<Verdict, string> = { ok: "OK", revisar: "Revisar", no_comprar: "No comprar" }

export interface Revision {
    id: string
    user_id?: string
    coche_claude_id: string | null
    comprado_id: string | null
    /** Coche de Importación (columna «Negociando» del tablero de Comprados) */
    importado_id?: string | null
    /** "Previa", "Entrega"… */
    nombre: string
    /** AAAA-MM-DD */
    fecha: string
    /** Marca, modelo y versión del coche cuando se creó (para enseñarla sin conexión y en el PDF) */
    titulo_coche: string | null
    km_cuadro: number | null
    xtool_km: XtoolReading[]
    espesor: Thickness
    /** Se guardan en cada cambio para el indicador de la lista de coches y el MCP */
    veredicto: Verdict | null
    porcentaje: number | null
    finalizada_en: string | null
    pdf_ruta: string | null
    pdf_documento_id: string | null
    created_at?: string
    updated_at?: string
}

export interface RevisionBundle {
    revision: Revision
    secciones: RevisionSection[]
    puntos: RevisionPoint[]
}

// --- Números ----------------------------------------------------------------------------------------------------------

/** "95.000", "95 000", "95000 km" → 95000. Vacío o no válido → null */
export function parseKm(value: string | number | null | undefined): number | null {
    if (value == null) return null
    if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? Math.round(value) : null
    const clean = value.replace(/km/gi, "").replace(/[\s.]/g, "").replace(",", ".").trim()
    if (!clean || !/^\d+(\.\d+)?$/.test(clean)) return null
    return Math.round(Number(clean))
}

/** Una línea copiada de la XTOOL: "17 Cuadro 95.000" → { centralita: "17 Cuadro", km: 95000 } */
export function parseXtoolLine(line: string): XtoolReading | null {
    const m = line.trim().match(/^(.*?)[\s:=]+([\d][\d.\s]*\d|\d)\s*(km)?$/i)
    if (!m) return null
    const km = parseKm(m[2])
    const centralita = m[1].trim()
    if (!centralita || km == null) return null
    return { centralita, km }
}

export const formatKm = (n: number | null | undefined) => (n == null ? "—" : `${n.toLocaleString("es-ES")} km`)
export const formatEur = (n: number) => `${Math.round(n).toLocaleString("es-ES")} €`

// --- Avisos -----------------------------------------------------------------------------------------------------------

/** Centralitas con más km que el cuadro (km manipulados) */
export function kmAlerts(kmCuadro: number | null, lecturas: XtoolReading[] | null | undefined): XtoolReading[] {
    if (kmCuadro == null) return []
    return (lecturas ?? []).filter(l => l.km != null && l.km > kmCuadro)
}

export type ThicknessLevel = "ok" | "naranja" | "rojo"

/** Nivel de una pieza: rojo > 500 µm (o techo > 250 µm), naranja > 250 µm */
export function thicknessLevel(part: ThicknessPart, um: number | null | undefined): ThicknessLevel {
    if (um == null || !Number.isFinite(um)) return "ok"
    if (um > THICKNESS_RED) return "rojo"
    if (part === "techo" && um > ROOF_RED) return "rojo"
    if (um > THICKNESS_ORANGE) return "naranja"
    return "ok"
}

export interface ThicknessAlert { part: ThicknessPart; um: number; level: Exclude<ThicknessLevel, "ok"> }

export function thicknessAlerts(espesor: Thickness | null | undefined): ThicknessAlert[] {
    const out: ThicknessAlert[] = []
    for (const part of THICKNESS_PARTS) {
        const um = espesor?.[part]
        const level = thicknessLevel(part, um)
        if (level !== "ok") out.push({ part, um: um as number, level })
    }
    return out
}

/** Diferencia izquierda − derecha de cada pareja (null si falta uno de los dos) */
export function thicknessPairDiffs(espesor: Thickness | null | undefined) {
    return THICKNESS_PAIRS.map(p => {
        const izq = espesor?.[p.izq] ?? null
        const der = espesor?.[p.der] ?? null
        const diff = izq != null && der != null ? izq - der : null
        return { ...p, izqUm: izq, derUm: der, diff, alerta: diff != null && Math.abs(diff) >= THICKNESS_PAIR_DIFF }
    })
}

export const roofOver = (espesor: Thickness | null | undefined) => (espesor?.techo ?? 0) > ROOF_RED

// --- Progreso y veredicto ---------------------------------------------------------------------------------------------

export function revisionStats(puntos: Pick<RevisionPoint, "estado" | "clave">[]) {
    const total = puntos.length
    const revisados = puntos.filter(p => p.estado !== "pendiente").length
    return {
        total,
        revisados,
        porcentaje: total ? Math.round((revisados / total) * 100) : 0,
        fallos: puntos.filter(p => p.estado === "fallo").length,
        clavesPendientes: puntos.filter(p => p.clave && p.estado === "pendiente").length,
        clavesFallo: puntos.filter(p => p.clave && p.estado === "fallo").length,
    }
}

export interface VerdictResult {
    veredicto: Verdict
    /** Por qué (en el orden en que se enseñan) */
    motivos: string[]
}

/**
 * Veredicto automático:
 *  · No comprar: algún punto clave en Fallo, alguna centralita con más km que el cuadro o el techo > 250 µm.
 *  · Revisar: fallos que no son clave o puntos clave sin revisar.
 *  · OK: todo lo demás.
 */
export function computeVerdict(
    revision: Pick<Revision, "km_cuadro" | "xtool_km" | "espesor">,
    puntos: Pick<RevisionPoint, "estado" | "clave" | "texto">[],
): VerdictResult {
    const no: string[] = []
    const clavesFallo = puntos.filter(p => p.clave && p.estado === "fallo")
    if (clavesFallo.length) no.push(`${clavesFallo.length} punto(s) clave en Fallo`)
    const km = kmAlerts(revision.km_cuadro, revision.xtool_km)
    for (const k of km) no.push(`${k.centralita}: ${formatKm(k.km)} > cuadro ${formatKm(revision.km_cuadro)}`)
    if (roofOver(revision.espesor)) no.push(`Techo a ${revision.espesor.techo} µm (> ${ROOF_RED} µm)`)
    if (no.length) return { veredicto: "no_comprar", motivos: no }

    const revisar: string[] = []
    const otrosFallos = puntos.filter(p => !p.clave && p.estado === "fallo").length
    if (otrosFallos) revisar.push(`${otrosFallos} fallo(s) no clave`)
    const clavesPend = puntos.filter(p => p.clave && p.estado === "pendiente").length
    if (clavesPend) revisar.push(`${clavesPend} punto(s) clave sin revisar`)
    if (revisar.length) return { veredicto: "revisar", motivos: revisar }
    return { veredicto: "ok", motivos: [] }
}

/** Valores que se guardan en revisiones_coche en cada cambio (indicador de la lista y MCP) */
export function revisionSummaryFields(bundle: RevisionBundle) {
    return {
        veredicto: computeVerdict(bundle.revision, bundle.puntos).veredicto,
        porcentaje: revisionStats(bundle.puntos).porcentaje,
    }
}

// --- Indicador en la lista de coches ----------------------------------------------------------------------------------

export type RevisionIndicator = "sin_revision" | "en_curso" | Verdict
export const INDICATOR_LABELS: Record<RevisionIndicator, string> = {
    sin_revision: "Sin revisión",
    en_curso: "Revisión en curso",
    ok: "Revisión OK",
    revisar: "Revisar",
    no_comprar: "No comprar",
}

/**
 * Indicador de un coche a partir de su última revisión (por fecha): «No comprar» sale en cuanto se cumple;
 * el resto, solo al terminar la revisión (si no, «en curso»).
 */
export function revisionIndicator(revisiones: Pick<Revision, "fecha" | "created_at" | "veredicto" | "finalizada_en">[] | null | undefined): RevisionIndicator {
    const last = latestRevision(revisiones)
    if (!last) return "sin_revision"
    if (last.veredicto === "no_comprar") return "no_comprar"
    if (!last.finalizada_en || !last.veredicto) return "en_curso"
    return last.veredicto
}

export function latestRevision<T extends Pick<Revision, "fecha" | "created_at">>(revisiones: T[] | null | undefined): T | null {
    if (!revisiones?.length) return null
    return [...revisiones].sort((a, b) => (b.fecha + (b.created_at ?? "")).localeCompare(a.fecha + (a.created_at ?? "")))[0]
}

// --- Fallos y resumen -------------------------------------------------------------------------------------------------

export function failedPoints(bundle: RevisionBundle) {
    const secciones = new Map(bundle.secciones.map(s => [s.id, s]))
    return sortPoints(bundle).filter(p => p.estado === "fallo").map(p => ({ ...p, seccion: secciones.get(p.seccion_id)?.titulo ?? "" }))
}

export function sortPoints(bundle: RevisionBundle): RevisionPoint[] {
    const orden = new Map(bundle.secciones.map(s => [s.id, s.orden]))
    return [...bundle.puntos].sort((a, b) => (orden.get(a.seccion_id) ?? 0) - (orden.get(b.seccion_id) ?? 0) || a.orden - b.orden)
}

export const totalCost = (puntos: Pick<RevisionPoint, "estado" | "coste_estimado">[]) =>
    puntos.filter(p => p.estado === "fallo").reduce((s, p) => s + (p.coste_estimado ?? 0), 0)

const fechaEs = (iso: string) => {
    const [y, m, d] = iso.slice(0, 10).split("-")
    return d && m && y ? `${d}/${m}/${y}` : iso
}

/** Resumen en texto plano para pegarlo en un chat (WhatsApp, Claude…) */
export function revisionSummaryText(bundle: RevisionBundle): string {
    const { revision: r } = bundle
    const stats = revisionStats(bundle.puntos)
    const v = computeVerdict(r, bundle.puntos)
    const lines: string[] = []
    lines.push(`REVISIÓN · ${r.titulo_coche ?? "Coche"}`)
    lines.push(`${r.nombre} · ${fechaEs(r.fecha)} · ${stats.porcentaje} % revisado (${stats.revisados}/${stats.total})`)
    lines.push(`Veredicto: ${VERDICT_LABELS[v.veredicto].toUpperCase()}${v.motivos.length ? ` (${v.motivos.join("; ")})` : ""}`)
    if (stats.clavesPendientes) lines.push(`Puntos clave sin revisar: ${stats.clavesPendientes}`)

    lines.push("", `Km del cuadro: ${formatKm(r.km_cuadro)}`)
    if (r.xtool_km?.length) {
        lines.push("Km XTOOL:")
        const malos = new Set(kmAlerts(r.km_cuadro, r.xtool_km))
        for (const l of r.xtool_km) lines.push(`  · ${l.centralita}: ${formatKm(l.km)}${malos.has(l) ? "  ⚠️ MÁS QUE EL CUADRO" : ""}`)
    }

    const medidas = THICKNESS_PARTS.filter(p => r.espesor?.[p] != null)
    if (medidas.length) {
        lines.push("", "Espesómetro (µm):")
        for (const p of medidas) {
            const level = thicknessLevel(p, r.espesor[p])
            lines.push(`  · ${THICKNESS_LABELS[p]}: ${r.espesor[p]}${level === "rojo" ? "  🔴" : level === "naranja" ? "  🟠" : ""}`)
        }
        for (const d of thicknessPairDiffs(r.espesor)) {
            if (d.diff != null) lines.push(`  · ${d.label} izq.−der.: ${d.diff > 0 ? "+" : ""}${d.diff}${d.alerta ? "  🟠" : ""}`)
        }
    }

    const fallos = failedPoints(bundle)
    lines.push("", fallos.length ? `FALLOS (${fallos.length}):` : "Sin fallos.")
    for (const f of fallos) {
        const coste = f.coste_estimado ? ` · ${formatEur(f.coste_estimado)}` : ""
        lines.push(`- ${f.clave ? "[CLAVE] " : ""}${f.texto}${coste}`)
        if (f.nota) lines.push(`    ${f.nota}`)
    }
    const total = totalCost(bundle.puntos)
    if (total > 0) lines.push("", `Coste estimado de los fallos: ${formatEur(total)}`)

    const notas = [...bundle.secciones].sort((a, b) => a.orden - b.orden).filter(s => s.notas?.trim())
    if (notas.length) {
        lines.push("", "Notas:")
        for (const s of notas) lines.push(`- ${s.titulo}: ${s.notas!.trim()}`)
    }
    return lines.join("\n")
}

// --- Validación de lo que se guarda -----------------------------------------------------------------------------------

export const MAX_NOTE = 2000
export const MAX_COST = 1_000_000
export const MAX_KM = 2_000_000
export const MAX_UM = 5000

/** Limpia un cambio de punto antes de guardarlo (mismos límites que el CHECK de la base de datos) */
export function cleanPointPatch(patch: Partial<RevisionPoint>): Partial<RevisionPoint> {
    const out: Partial<RevisionPoint> = {}
    if (patch.estado !== undefined) {
        if (!(POINT_STATES as readonly string[]).includes(patch.estado)) throw new Error("Estado no válido")
        out.estado = patch.estado
    }
    if (patch.nota !== undefined) out.nota = patch.nota ? patch.nota.slice(0, MAX_NOTE) : null
    if (patch.coste_estimado !== undefined) {
        const c = patch.coste_estimado
        out.coste_estimado = c == null || !Number.isFinite(c) ? null : Math.min(MAX_COST, Math.max(0, Math.round(c)))
    }
    if (patch.fotos !== undefined) out.fotos = patch.fotos.slice(0, 20)
    return out
}

export function cleanThickness(espesor: Thickness): Thickness {
    const out: Thickness = {}
    for (const p of THICKNESS_PARTS) {
        const v = espesor[p]
        if (v != null && Number.isFinite(v)) out[p] = Math.min(MAX_UM, Math.max(0, Math.round(v)))
    }
    return out
}
