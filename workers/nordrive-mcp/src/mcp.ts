// Herramientas MCP de "Guardados por Claude". Solo leen y escriben coches_claude, contactos_claude y el bucket
// de fotos "coches-claude". Nunca tus coches (imported_cars).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker"
import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod"
import {
    CLAUDE_CAR_STATES,
    CONTACT_CHANNELS,
    CONTACT_DIRECTIONS,
    CONTACT_SENDERS,
    MAX_CLAUDE_PHOTOS,
    awaitingReplySince,
    saleEaseLabel,
    travelTransport,
    formatTravelHours,
    TRAVEL_DESTINATION,
    computeClaudeCar,
    daysSince,
    normalizeListingUrl,
    withContacts,
    type ClaudeCar,
    type ClaudeCarFields,
    type ClaudeContact,
} from "../../../lib/claude-cars"
import { HACIENDA_MIN_SCORE, buscarValorHacienda, needsVersionCheck, type HaciendaMatch } from "../../../lib/hacienda"
import {
    MANUAL_REVIEW_BATCH, MANUAL_REVIEW_MAX, nextReviewPrompt, reviewShard, REVIEWED_CAR_STATES, compareReviewPriority, manualReviewText, planManualReviews, listingPortal, madridDate, planReview, reviewDue, reviewedToday, revisionDayText, summarizeRevisionDays,
    type CarRow, type RevisionRow,
} from "../../../lib/listing-check"
import { notifyAlerts, saveReviews, saveSummary } from "./revision"
import { notifyOwner } from "./push"
import {
    EXPENSE_CATEGORIES, PURCHASE_STAGE_BY_NAME, PURCHASE_STAGE_NAMES, purchaseText, stagePatch, type PurchaseCar,
} from "../../../lib/purchases"
import {
    DOCUMENTS_BUCKET, DOCUMENTS_TABLE, DOCUMENT_TYPES, MAX_DOCUMENT_BYTES, documentPath, documentsText, formatBytes, sniffMime, validateDocument,
    type CarDocument,
} from "../../../lib/car-documents"
import { reviewChangeLines } from "../../../lib/listing-check"
import {
    INDICATOR_LABELS, REVISIONS_TABLE, REVISION_POINTS_TABLE, REVISION_SECTIONS_TABLE, VERDICT_LABELS,
    revisionIndicator, revisionStats, revisionSummaryText, type Revision, type RevisionPoint, type RevisionSection,
} from "../../../lib/revision-coche"
import { attachPendingRevisionPdfs } from "../../../lib/revision-link"
import { CAR_WORK_SELECT, CARS_TABLE, CONTACTS_TABLE, costSettings, db, logCall, ownerId, SHORT_LINE_SELECT } from "./db"
import { publicPrefix, pruneCarFolder, refreshFromListing, samePhoto, storePhotos, type StoredPhotos } from "./photos"
import type { Env } from "./env"
import { recalcNow, startRecalcAll } from "./venta"
import { changedColumns } from "../../../lib/claude-car-fields"
import { SUMMARY_HEADER, beforeRecalc, filterRecalcChanges, isLikelyDuplicate, keepSalePrice, shortCarLine, summaryLine, type HistoryRow } from "../../../lib/claude-car-summary"
import { BODY_LABELS, BODY_TYPES } from "../../../lib/spain-prices/classify"
import { EXTRA_BY_ID, EXTRA_IDS, EXTRAS, mergeEquipment, photoRule, sanitizeEquipment, withPhotos, type ExtraId, type StoredEquipment } from "../../../lib/spain-prices/equipment"
import { DEFAULT_PHOTO_OPTIONS, photoSummary, type CarPhotoAnalysis } from "../../../lib/spain-prices/photos-ai"

// --- Esquemas ---------------------------------------------------------------------------------------------------------

const euros = (what: string) => z.number().nonnegative().describe(`${what} en euros`)

/** Campos del coche (todos opcionales salvo la URL en guardar_coche) */
const carFields = {
    marca: z.string().trim().min(1).max(60).describe("Marca, p. ej. Volkswagen"),
    modelo: z.string().trim().min(1).max(80).describe("Modelo, p. ej. Golf"),
    version: z.string().trim().max(120).describe("Versión o acabado, p. ej. R 2.0 TSI 4Motion DSG"),
    anio: z.number().int().min(1950).max(2100).describe("Año de primera matriculación"),
    mes_matriculacion: z.number().int().min(1).max(12).describe("Mes de primera matriculación (1–12)"),
    km: z.number().int().nonnegative().describe("Kilómetros"),
    potencia_cv: z.number().int().positive().max(2000).describe("Potencia en CV"),
    combustible: z.string().trim().max(40).describe("Gasolina, Diésel, Híbrido, Eléctrico o Gas"),
    precio_alemania: euros("Precio del anuncio en Alemania (con IVA si lo lleva)"),
    precio_neto: euros("Precio neto sin IVA (el 'Netto' del anuncio); solo cuenta si iva_deducible es true"),
    iva_deducible: z.boolean().describe("true si compro como empresa y el IVA es deducible (concesionario con 'MwSt. ausweisbar'): el coste será el precio neto"),
    tipo_vendedor: z.enum(["particular", "concesionario"]).describe("Tipo de vendedor"),
    nombre_vendedor: z.string().trim().max(160).describe("Nombre del vendedor o concesionario"),
    valoracion_vendedor: z.number().min(0).max(5).describe("Valoración del vendedor (0–5 estrellas)"),
    unfallfrei: z.boolean().describe("true si el anuncio dice 'unfallfrei' (sin accidentes)"),
    duenos: z.number().int().min(0).max(20).describe("Número de dueños anteriores"),
    co2: z.number().nonnegative().max(1000).describe("Emisiones de CO2 WLTP en g/km"),
    valor_hacienda: euros("Valor de tablas de Hacienda del modelo nuevo (Orden HAC/1501/2025). Si no lo das, la app lo busca sola en las tablas con marca, modelo, versión, año, CV y combustible (y avisa si hay que verificar la versión); también puedes consultarlo con buscar_valor_hacienda"),
    impuesto_matriculacion: euros("Impuesto de matriculación (IEDMT) que has calculado. Si lo das, es el que se aplica al coste; la app guarda también el suyo y avisa si difieren más de 100 €"),
    precio_venta_estimado_espana: euros("Precio de venta estimado en España (el usuario puede recalcularlo después con anuncios comparables de Wallapop y AutoScout24.es)"),
    carroceria: z.enum(BODY_TYPES).describe("Carrocería: berlina, familiar (Estate, Avant, Touring, Kombi), suv, suv_coupe (Q3 Sportback, X4, GLC Coupé…), coupe, cabrio, compacto (hatchback), monovolumen o pickup. Sirve para buscar comparables en España"),
    acabado: z.string().trim().min(1).max(60).describe("Acabado o paquete de equipamiento: AMG Line, S line, M Sport, R-Line, GT Line… («base» si no lleva). Sirve para buscar comparables en España"),
    transporte: euros("Transporte (si no lo das, se usa el de los ajustes de la app). Si das viaje_coste_ruta, el transporte pasa a ser viaje_coste_ruta + viaje_extras"),
    viaje_ciudad_origen: z.string().trim().min(1).max(80).describe("Ciudad donde está el coche (origen del viaje para traerlo conduciendo), p. ej. Bitburg"),
    viaje_km: z.number().int().positive().max(5000).describe("Kilómetros de la ruta en coche hasta Sant Cugat (ViaMichelin)"),
    viaje_horas: z.number().positive().max(100).describe("Horas de conducción de la ruta, con decimales (13 h 10 min = 13.17)"),
    viaje_coste_ruta: euros("Coste de la ruta: gasolina + peajes según ViaMichelin. Si lo das, el transporte = viaje_coste_ruta + viaje_extras"),
    viaje_extras: euros("Extras del viaje: vuelo de ida + hotel + comidas + placas de exportación"),
    viaje_detalle: z.string().trim().max(1000).describe("Desglose del viaje: vuelo, hotel, peajes por país, paradas…"),
    itv: euros("ITV de importación (si no lo das, se usa el de los ajustes)"),
    homologacion: euros("Homologación / ficha técnica (si no lo das, se usa el de los ajustes)"),
    placas: euros("Placas (si no lo das, se usa el de los ajustes)"),
    gestoria: euros("Gestoría (si no lo das, se usa el de los ajustes)"),
    foto_url: z.string().url().max(2000).describe("URL de la foto principal (la que mejor muestre el coche entero). Si no la das, la principal es la primera de 'fotos'"),
    fotos: z.array(z.string().url().max(2000)).max(MAX_CLAUDE_PHOTOS).describe(
        `URLs de las fotos (máx. ${MAX_CLAUDE_PHOTOS}), en orden; la primera es la principal. Sustituyen a las que hubiera. ` +
        "En AutoScout24 la app las saca sola del anuncio; en mobile.de (que bloquea la lectura automática) pásalas tú: todas las de la galería. También sirve para elegir o reordenar fotos"),
    foto_posicion_y: z.number().int().min(0).max(100).describe("Encuadre vertical de la foto principal en la tarjeta: 0 = arriba, 100 = abajo. Si no lo das, la app lo calcula (en fotos verticales centra el tercio inferior, donde suele estar el coche)"),
    facilidad_venta: z.number().int().min(1).max(5).describe(
        "Lo fácil que será venderlo en España: 1 = fácil de vender, 2 = bastante fácil, 3 = venta media, 4 = bastante difícil, 5 = difícil de vender. " +
        "Valóralo por la demanda del modelo, motor y cambio, color, km, precio frente al mercado español y cuántos hay a la venta"),
    facilidad_venta_motivo: z.string().trim().max(500).describe("Por qué le das esa facilidad de venta, en una o dos frases"),
    notas: z.string().max(4000).describe("Tus notas: por qué es interesante, riesgos, qué preguntar al vendedor… Los mensajes con el vendedor NO van aquí: usa registrar_contacto"),
}

const optionalCarFields = Object.fromEntries(
    Object.entries(carFields).map(([key, schema]) => [key, schema.optional()]),
) as { [K in keyof typeof carFields]: z.ZodOptional<(typeof carFields)[K]> }

const urlSchema = z.string().trim().min(8).max(2000).describe("URL del anuncio (mobile.de, AutoScout24…). Si ya existe, se actualiza ese coche")
const stateSchema = z.enum(CLAUDE_CAR_STATES)
const responseSchema = z.enum(["corta", "completa"]).default("corta")
    .describe("corta = una línea con id, coche, coste, venta (con su fuente) y beneficio (por defecto); completa = el coche entero")
const forceSchema = z.boolean().optional()
    .describe("true = cambiar el precio de venta aunque venga del recálculo con comparables (confianza media o alta) o lo pusiera el usuario a mano")
const equipmentSchema = z.object(Object.fromEntries(EXTRA_IDS.map(id => [id, z.boolean().nullable().optional()])) as Record<ExtraId, z.ZodOptional<z.ZodNullable<z.ZodBoolean>>>)
    .partial().optional()
    .describe(`Equipamiento que mueve el precio (para comparar con anuncios del mismo equipamiento): true = lo tiene, false = NO lo tiene, null = no se sabe. ` +
        `Extras: ${EXTRAS.map(e => `${e.id} (${e.label})`).join(", ")}. Pasa false solo si el anuncio dice que no lo tiene o su lista completa de equipamiento no lo incluye; ` +
        `si el anuncio no lo menciona, no lo pases. Lo que mandes manda sobre lo que la app lea del anuncio (como una corrección a mano).`)

/** Equipamiento a guardar en equipamiento_manual (se mezcla con lo que ya hubiera) */
function manualEquipment(current: unknown, incoming: unknown): Record<string, boolean | null> | undefined {
    if (!incoming || typeof incoming !== "object") return undefined
    const clean = sanitizeEquipment(incoming)
    if (!Object.keys(clean).length) return undefined
    return { ...((current && typeof current === "object" ? current : {}) as Record<string, boolean | null>), ...clean }
}

/** Líneas de equipamiento para las respuestas (recalcular_venta) */
function equipmentLines(car: ClaudeCar): string[] {
    const c = car as ClaudeCar & { equipamiento?: StoredEquipment | null; equipamiento_manual?: Record<string, boolean | null> | null; ajuste_equipamiento?: { linea?: string } | null; equipamiento_fotos?: CarPhotoAnalysis | null }
    const fotos = c.equipamiento_fotos ?? null
    const valores = mergeEquipment(withPhotos(c.equipamiento?.valores, fotos?.extras, photoRule(DEFAULT_PHOTO_OPTIONS)), c.equipamiento_manual)
    const txt = EXTRA_IDS.map(id => `${EXTRA_BY_ID[id].short} ${valores[id] === true ? "sí" : valores[id] === false ? "no" : "?"}`).join(", ")
    const out = [`Equipamiento del coche: ${txt}${c.equipamiento?.origen ? ` (leído de ${c.equipamiento.origen}${c.equipamiento_manual ? "; con correcciones a mano" : ""})` : c.equipamiento_manual ? " (a mano)" : ""}. Si algo no es correcto, corrígelo con actualizar_coche (equipamiento) y vuelve a recalcular`]
    if (fotos) {
        out.push(photoSummary(fotos, photoRule(DEFAULT_PHOTO_OPTIONS)))
        if (fotos.avisos?.length) out.push(...fotos.avisos.map(a => `⚠️ ${a}`))
    }
    if (c.ajuste_equipamiento?.linea) out.push(c.ajuste_equipamiento.linea)
    return out
}
/** Columnas del formato «resumen» de listar_coches (sin fotos, desglose ni notas) */
const SUMMARY_COLUMNS = "id, marca, modelo, version, anio, km, precio_alemania, precio_venta_estimado_espana, beneficio, n_comparables, " +
    "confianza_precio, precio_venta_fuente, estado, fecha_recalculo, coste_total_espana"

/** Columnas que afectan al cálculo: si cambia alguna, se recalcula */
const CALC_KEYS: (keyof ClaudeCarFields)[] = [
    "anio", "mes_matriculacion", "km", "precio_alemania", "precio_neto", "iva_deducible", "co2", "valor_hacienda", "valor_hacienda_origen",
    "impuesto_matriculacion", "precio_venta_estimado_espana", "transporte", "itv", "homologacion", "placas", "gestoria",
    "viaje_coste_ruta", "viaje_extras",
]
const PHOTO_KEYS = ["foto_url", "fotos", "foto_posicion_y"] as const
/** Columnas que identifican la versión: si cambian, se vuelve a buscar el valor de Hacienda */
const IDENTITY_KEYS: (keyof ClaudeCarFields)[] = ["marca", "modelo", "version", "anio", "potencia_cv", "combustible"]

// --- Utilidades ---------------------------------------------------------------------------------------------------------

const eur = (n: number | null | undefined) =>
    n == null ? "—" : n.toLocaleString("es-ES", { style: "currency", currency: "EUR", maximumFractionDigits: 0 })

const fecha = (iso: string) => new Date(iso).toLocaleString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })

const carName = (c: Partial<ClaudeCar>) => [c.marca, c.modelo, c.version, c.anio ? `(${c.anio})` : null].filter(Boolean).join(" ") || c.url || "coche"

function summary(c: ClaudeCar) {
    const parts = [
        `${carName(c)} · ${c.estado}`,
        `Coste total en España: ${eur(c.coste_total_espana)}`,
        `Beneficio: ${c.beneficio == null ? "— (falta precio de venta estimado)" : `${eur(c.beneficio)}${c.margen_pct != null ? ` (${c.margen_pct} %)` : ""}`}`,
    ]
    if (c.valor_hacienda) {
        parts.push(`Valor Hacienda: ${eur(c.valor_hacienda)}${c.valor_hacienda_origen === "tabla" ? ` (de las tablas: ${c.valor_hacienda_version ?? "?"})` : ""}${c.verificar_version ? " · ⚠️ VERIFICAR VERSIÓN" : ""}`)
    }
    const ease = saleEaseLabel(c.facilidad_venta)
    if (ease) parts.push(`Facilidad de venta: ${ease} (${c.facilidad_venta}/5)${c.facilidad_venta_motivo ? ` — ${c.facilidad_venta_motivo}` : ""}`)
    if (c.viaje_ciudad_origen || c.viaje_km || c.viaje_coste_ruta != null) {
        const trip = [
            `${c.viaje_ciudad_origen ?? "?"} → ${TRAVEL_DESTINATION}`,
            c.viaje_km ? `${c.viaje_km.toLocaleString("es-ES")} km` : null,
            formatTravelHours(c.viaje_horas),
            c.viaje_coste_ruta != null ? `ruta ${eur(c.viaje_coste_ruta)}${c.viaje_extras ? ` + extras ${eur(c.viaje_extras)}` : ""} = transporte ${eur(travelTransport(c))}` : null,
        ].filter(Boolean).join(" · ")
        parts.push(`Viaje: ${trip}`)
    }
    if (c.fotos?.length) parts.push(`Fotos: ${c.fotos.length}`)
    const last = c.contactos?.at(-1)
    if (last) {
        const waiting = awaitingReplySince(c.contactos)
        parts.push(`Último contacto: ${fecha(last.fecha)} (${last.direccion}, ${last.canal})${waiting ? ` · sin respuesta desde hace ${daysSince(waiting)} día(s)` : ""}`)
    }
    const ad = c as ClaudeCar & { anuncio_estado?: string | null; anuncio_fallos_seguidos?: number | null; precio_bajado?: boolean | null }
    if (ad.anuncio_estado === "retirado") parts.push(`⚠️ Anuncio retirado en la última revisión (${ad.anuncio_fallos_seguidos ?? 1}/2)`)
    else if (ad.anuncio_estado === "no_comprobado") parts.push("Anuncio sin comprobar hoy (revisar con revisar_anuncios_pendientes)")
    if (ad.precio_bajado) parts.push("📉 Ha bajado de precio")
    if (c.precio_venta_fuente === "comparables" && c.confianza_precio) parts.push(`Venta según ${c.n_comparables ?? "?"} comparables en España (confianza ${c.confianza_precio}; p25 ${eur(c.comparables_p25)} · mediana ${eur(c.comparables_mediana)} · p75 ${eur(c.comparables_p75)})`)
    else if (c.precio_venta_fuente === "manual") parts.push(`Venta puesta a mano por el usuario${c.revisar_precio && c.precio_venta_propuesto ? ` · los comparables proponen ${eur(c.precio_venta_propuesto)}` : ""}`)
    if (c.aviso_impuesto) parts.push(`⚠️ ${c.aviso_impuesto}`)
    return parts.join("\n")
}

/** Lo que se devuelve a Claude: resumen legible + el coche completo con sus cálculos y contactos */
function carResult(c: ClaudeCar, prefix: string) {
    return {
        content: [
            { type: "text" as const, text: `${prefix}\n${summary(c)}` },
            { type: "text" as const, text: JSON.stringify(c, null, 2) },
        ],
    }
}

function errorResult(message: string) {
    return { isError: true, content: [{ type: "text" as const, text: message }] }
}

/** Quita undefined para no pisar columnas que Claude no ha mandado */
function defined<T extends object>(obj: T): Partial<T> {
    return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>
}

/** recalcular_hacienda: parecido mínimo para cambiar el valor, y coches por llamada (cada uno gasta ~4 de las 50 conexiones del plan gratuito) */
const RECALC_MIN_SCORE = 85
const RECALC_BATCH = 8

const versionName = (m: HaciendaMatch) =>
    `${m.marca} ${m.modelo} (${m.inicio ?? "?"}–${m.fin ?? "hoy"}${m.cc ? `, ${m.cc} cc` : ""}${m.cv ? `, ${m.cv} CV` : ""}${m.combustible ? `, ${m.combustible}` : ""})`

/**
 * Si el coche no trae valor_hacienda (o el que tiene lo puso la app), lo busca en las tablas de Hacienda (valores_hacienda).
 * Devuelve las columnas a guardar y un aviso para Claude; null si no hay que tocar nada.
 */
async function autoHaciendaValue(client: SupabaseClient, car: Partial<ClaudeCar>): Promise<{ fields: Partial<ClaudeCar>; note: string | null } | null> {
    if (car.valor_hacienda && car.valor_hacienda_origen !== "tabla") return null
    if (!car.marca || !car.modelo) return null
    const { matches, error } = await buscarValorHacienda(client, {
        marca: car.marca, modelo: car.modelo, version: car.version, anio: car.anio, cv: car.potencia_cv, combustible: car.combustible,
    }, 5)
    // Sin valor en las tablas: NO se usa el precio de compra como base; queda "pendiente" (el impuesto no entra en el coste) y se avisa
    const pending: Partial<ClaudeCar> = { valor_hacienda: null, valor_hacienda_origen: "pendiente", valor_hacienda_version: null, verificar_version: false }
    const pendingNote = (why: string) =>
        `⚠️ Valor de Hacienda PENDIENTE: ${why}. El impuesto de matriculación NO está incluido en el coste ni en el beneficio ` +
        "(no se usa el precio de compra). Búscalo con buscar_valor_hacienda y pásalo en valor_hacienda (o pasa impuesto_matriculacion)."
    if (error && !matches.length) return { fields: pending, note: pendingNote(`no se ha podido buscar en las tablas (${error})`) }
    const best = matches[0]
    if (!best || best.parecido < HACIENDA_MIN_SCORE) return { fields: pending, note: pendingNote("no hay ninguna versión parecida en las tablas del BOE") }
    const verify = needsVersionCheck(matches)
    const others = matches.slice(1, 4).map(m => `${versionName(m)}: ${eur(m.valor)}`).join("; ")
    return {
        fields: { valor_hacienda: best.valor, valor_hacienda_origen: "tabla", valor_hacienda_version: versionName(best), verificar_version: verify },
        note: `Valor de Hacienda de las tablas: ${eur(best.valor)} — ${versionName(best)} (parecido ${best.parecido}/100).` +
            (verify ? ` VERIFICAR VERSIÓN: hay otras posibles (${others}). Si no es la buena, pasa el valor correcto en valor_hacienda.` : ""),
    }
}

/** Columnas añadidas después (2026-11_coches_claude_facilidad_venta.sql, 2026-11_valores_hacienda.sql) */
const NEWER_COLUMNS = [
    "facilidad_venta", "facilidad_venta_motivo", "valor_hacienda_origen", "valor_hacienda_version", "verificar_version",
    "viaje_ciudad_origen", "viaje_km", "viaje_horas", "viaje_coste_ruta", "viaje_extras", "viaje_detalle", "retirado_en",
    "carroceria", "acabado", "precio_venta_fuente", "facilidad_venta_fuente",
]

/**
 * ¿Nombra el error de Supabase esta columna? Con el nombre entero: «facilidad_venta_fuente» no cuenta como «facilidad_venta»
 * (si no, al faltar la fuente se quitaba también la facilidad y Claude no podía ponerla)
 */
export function errorNamesColumn(message: string, col: string): boolean {
    return new RegExp(`(^|[^A-Za-z0-9_])${col}($|[^A-Za-z0-9_])`).test(message)
}

/** Guarda la fila; si falla porque aún no se ha ejecutado el SQL de alguna columna nueva, la guarda sin ellas */
async function saveTolerant<T extends { error: { message: string } | null }>(row: Record<string, unknown>, run: (r: Record<string, unknown>) => PromiseLike<T>): Promise<T> {
    const first = await run(row)
    if (!first.error || !NEWER_COLUMNS.some(c => errorNamesColumn(first.error!.message, c))) return first
    // Primero sin solo la que falta (p. ej. facilidad_venta_fuente) y, si sigue fallando, sin ninguna de las nuevas
    const missing = NEWER_COLUMNS.filter(c => errorNamesColumn(first.error!.message, c))
    const second = await run(Object.fromEntries(Object.entries(row).filter(([k]) => !missing.includes(k))))
    if (!second.error || !NEWER_COLUMNS.some(c => errorNamesColumn(second.error!.message, c))) return second
    return run(Object.fromEntries(Object.entries(row).filter(([k]) => !NEWER_COLUMNS.includes(k))))
}

/** Coches ya guardados que parecen el mismo: misma marca y modelo, mismo año, km ±1.000 y precio ±100 € (lib/claude-car-summary) */
async function duplicateNotes(client: SupabaseClient, car: ClaudeCarFields): Promise<string[]> {
    if (!car.anio || car.km == null || car.precio_alemania == null || !car.modelo) return []
    const { data } = await client.from(CARS_TABLE).select("id, url, marca, modelo, version, anio, km, precio_alemania, estado")
        .eq("anio", car.anio).gte("km", car.km - 1000).lte("km", car.km + 1000)
        .gte("precio_alemania", car.precio_alemania - 100).lte("precio_alemania", car.precio_alemania + 100)
        .neq("url", car.url).limit(5)
    return (data ?? []).filter(d => isLikelyDuplicate(car, d)).map(d =>
        `⚠️ POSIBLE DUPLICADO: ya está guardado ${d.id} (${carName(d as ClaudeCar)}, ${(d.km as number).toLocaleString("es-ES")} km, ${eur(d.precio_alemania as number)}, estado ${d.estado}) · ${d.url}. Si es el mismo coche, borra uno de los dos con borrar_coche.`)
}

const withWarnings = (prefix: string, avisos: string[]) => (avisos.length ? `${prefix}\n⚠️ ${avisos.join("\n⚠️ ")}` : prefix)

type ToolOutput = { content: { type: "text"; text: string }[]; isError?: boolean }

/** Ejecuta la herramienta y deja constancia en mcp_logs, salga bien o mal */
async function logged(client: SupabaseClient, tool: string, fn: () => Promise<{ result: ToolOutput; carId?: string | null; resumen?: string }>): Promise<ToolOutput> {
    try {
        const { result, carId, resumen } = await fn()
        await logCall(client, { herramienta: tool, ok: !result.isError, coche_id: carId, resumen, error: result.isError ? result.content[0]?.text : undefined })
        return result
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        await logCall(client, { herramienta: tool, ok: false, error: message })
        return errorResult(`Error: ${message}`)
    }
}

// --- Acceso a datos compartido (también lo usa el botón "Actualizar fotos" de la app) -----------------------------------

export async function loadContacts(client: SupabaseClient, carIds: string[]): Promise<ClaudeContact[]> {
    if (!carIds.length) return []
    const { data, error } = await client.from(CONTACTS_TABLE).select("*").in("coche_id", carIds).order("fecha", { ascending: true })
    // Tabla aún sin crear (falta ejecutar supabase/2026-11_contactos_claude.sql): sin historial, pero sin romper nada
    if (error && (error.code === "42P01" || error.code === "PGRST205")) return []
    if (error) throw new Error(`No se pudieron leer los contactos: ${error.message}`)
    return (data ?? []) as ClaudeContact[]
}

export async function attachContacts(client: SupabaseClient, cars: ClaudeCar[]): Promise<ClaudeCar[]> {
    const contacts = await loadContacts(client, cars.map(c => c.id))
    return cars.map(c => withContacts(c, contacts))
}

/** Columnas de fotos a partir de lo guardado */
function photoRow(stored: StoredPhotos, posicionPedida?: number) {
    return {
        foto_url: stored.fotos[0] ?? null,
        fotos: stored.fotos,
        ...(posicionPedida !== undefined ? { foto_posicion_y: posicionPedida } : stored.posicionY !== undefined ? { foto_posicion_y: stored.posicionY } : {}),
    }
}

/**
 * Saca todas las fotos del anuncio y las guarda en el coche (botón "Actualizar fotos" y guardar_coche sin fotos).
 * Devuelve el coche actualizado y los avisos.
 */
export async function refreshCarPhotos(client: SupabaseClient, env: Env, carId: string, given?: string[]) {
    const { data, error } = await client.from(CARS_TABLE).select("*").eq("id", carId).maybeSingle()
    if (error) throw new Error(error.message)
    if (!data) return null
    const car = data as ClaudeCar
    const stored = await refreshFromListing(client, env.SUPABASE_URL, car, given)
    if (!stored.fotos.length) return { car, avisos: stored.avisos, pendientes: 0, leidas: stored.leidas }
    // Misma principal (aunque ahora en más resolución): se respeta el encuadre guardado
    const keepY = car.foto_posicion_y != null && samePhoto(env.SUPABASE_URL, car.foto_url, stored.fotos[0]) ? car.foto_posicion_y : undefined
    const saved = await client.from(CARS_TABLE).update({ ...photoRow(stored, keepY), updated_at: new Date().toISOString() }).eq("id", carId).select("*").single()
    if (saved.error) throw new Error(saved.error.message)
    // Si se movió a "mis coches", esas URLs se usan allí: no se borra nada
    if (!car.movido_a && stored.pendientes === 0) await pruneCarFolder(client, env.SUPABASE_URL, carId, stored.fotos).catch(() => {})
    return { car: saved.data as ClaudeCar, avisos: stored.avisos, pendientes: stored.pendientes, leidas: stored.leidas }
}

function photoNotes(stored: { avisos: string[]; pendientes: number; leidas?: number | null } | null): string[] {
    if (!stored) return []
    const notes = [...stored.avisos]
    if (stored.pendientes) notes.push(`Quedan ${stored.pendientes} foto(s) por copiar al almacenamiento de la app; se copiarán en la siguiente actualización (botón "Actualizar fotos" de la app).`)
    return notes
}

// --- Servidor -----------------------------------------------------------------------------------------------------------

export function buildServer(env: Env): McpServer {
    const client = db(env)
    const server = new McpServer(
        { name: "nordrive-coches", version: "1.7.0" },
        {
            jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
            instructions:
                "Guarda coches de Alemania para NorDrive en la pestaña 'Guardados por Claude'. La app calcula el coste puesto en España " +
                "y el beneficio con su propia fórmula (impuesto de matriculación, IVA si toca, transporte, ITV, homologación, DGT, placas y gestoría) " +
                "y saca sola todas las fotos del anuncio. Confirma siempre al usuario el coste total y el beneficio que devuelve la herramienta. " +
                "Cada vez que envíes o recibas un mensaje de un vendedor, regístralo con registrar_contacto (no lo escribas en las notas). " +
                "Al guardar un coche, valora siempre facilidad_venta (1 fácil … 5 difícil) con su motivo. " +
                "Mientras se negocia el precio con el vendedor, pon el coche en estado negociacion (actualizar_coche). Para ayudar a negociar o decidir, lee la revisión del coche hecha en el concesionario con leer_revision (veredicto, fallos con sus costes, km de la XTOOL y espesómetro). " +
                "Cuando el usuario cierre un trato (señal pagada) usa pasar_a_comprados con estado reservado; cuando pague el resto, actualizar_comprado con estado comprado. " +
                "Los gastos del coche (vuelo, hotel, transporte…) se apuntan con anadir_gastos, aunque aún no esté pagado. " +
                "Al guardar un coche indica carroceria y acabado (sirven para buscar comparables en España) y, si el anuncio lo dice, el equipamiento que mueve el precio (techo panorámico, cuero, asientos de cubo…). El precio de venta con comparables solo se recalcula cuando el usuario lo pide (botón de la app o recalcular_venta si te lo pide).",
        },
    )

    server.registerTool(
        "guardar_coche",
        {
            title: "Guardar coche",
            description:
                "Guarda un coche de un anuncio alemán en 'Guardados por Claude'. Solo la URL es obligatoria. La app calcula el coste total " +
                "en España y el beneficio con su fórmula e intenta sacar todas las fotos del anuncio. mobile.de bloquea esa lectura automática: " +
                "en anuncios de mobile.de pasa tú en 'fotos' todas las URLs de las fotos de la galería (img.classistatic.de/…), en orden. " +
                "Si la URL ya está guardada, actualiza ese coche " +
                "(solo los campos que mandes) en vez de duplicarlo. Por defecto devuelve una línea (respuesta: \"corta\"); con respuesta: \"completa\", " +
                "el coche entero con sus cálculos y contactos. Si el coche ya tiene un precio de venta del recálculo con comparables (confianza media o alta) " +
                "o puesto a mano por el usuario, NO se cambia con el precio_venta_estimado_espana que mandes, salvo con forzar: true.",
            inputSchema: { url: urlSchema, ...optionalCarFields, equipamiento: equipmentSchema, respuesta: responseSchema, forzar: forceSchema },
        },
        async (args) => logged(client, "guardar_coche", async () => {
            const url = normalizeListingUrl(args.url)
            const { foto_url, fotos, foto_posicion_y, respuesta, forzar, equipamiento, ...rest } = args
            const incoming = defined({ ...rest, url }) as ClaudeCarFields
            if (incoming.precio_venta_estimado_espana !== undefined) incoming.precio_venta_fuente = "claude"
            const [owner, settings, existing] = await Promise.all([
                ownerId(client),
                costSettings(client),
                client.from(CARS_TABLE).select(CAR_WORK_SELECT).eq("url", url).maybeSingle(),
            ])
            if (existing.error) throw new Error(existing.error.message)
            // No pisar el precio de venta bueno de la app (comparables con confianza media/alta, o puesto a mano) salvo forzar
            const priceNotes: string[] = []
            if (incoming.precio_venta_estimado_espana !== undefined) {
                const keep = keepSalePrice(existing.data as ClaudeCar | null, forzar)
                if (keep) { delete incoming.precio_venta_estimado_espana; delete incoming.precio_venta_fuente; priceNotes.push(keep) }
            }
            // ¿Ya está guardado con otra URL (p. ej. el mismo coche en mobile.de y en AutoScout24)? Se guarda igual, pero se avisa
            if (!existing.data) priceNotes.push(...await duplicateNotes(client, incoming))

            // Valor de Hacienda: el de Claude si lo da; si no, la app lo busca en las tablas del BOE
            if (incoming.valor_hacienda !== undefined) Object.assign(incoming, { valor_hacienda_origen: "claude", valor_hacienda_version: null, verificar_version: false })
            const haciendaNotes: string[] = []
            const auto = await autoHaciendaValue(client, { ...(existing.data ?? {}), ...incoming })
                .catch(() => ({ fields: { valor_hacienda_origen: "pendiente" as const }, note: "⚠️ Valor de Hacienda PENDIENTE: falló la búsqueda en las tablas. El impuesto NO está incluido en el coste ni en el beneficio." }))
            if (auto) { Object.assign(incoming, auto.fields); if (auto.note) haciendaNotes.push(auto.note) }

            // Viaje: si hay coste de ruta, el transporte es ruta + extras (la columna transporte se mantiene igual que el cálculo)
            const viaje = travelTransport({ ...(existing.data ?? {}), ...incoming })
            if (viaje != null && (incoming.viaje_coste_ruta !== undefined || incoming.viaje_extras !== undefined)) incoming.transporte = viaje
            const merged = { ...(existing.data ?? {}), ...incoming } as ClaudeCarFields
            const manualEq = manualEquipment(existing.data?.equipamiento_manual, equipamiento)
            // La facilidad que da Claude queda marcada como suya: un recálculo solo la cambia con datos fiables (no con una estimada)
            if (incoming.facilidad_venta !== undefined) incoming.facilidad_venta_fuente = incoming.facilidad_venta == null ? null : "claude"
            const row = { ...incoming, ...computeClaudeCar(merged, settings), ...(manualEq ? { equipamiento_manual: manualEq } : {}), updated_at: new Date().toISOString() }
            // Respuesta corta: solo lo que enseña su línea (y las fotos, para saber si hay que copiarlas); la fila entera solo con «completa»
            const ret = respuesta === "completa" ? "*" : `${SHORT_LINE_SELECT}, fotos, valor_hacienda_origen` as "*"
            // Ya guardado: solo las columnas que cambian (nada si es igual); nuevo: la fila entera
            const write = changedColumns(row, existing.data as Record<string, unknown> | null)
            let car: ClaudeCar
            if (existing.data && !write.changed) {
                car = (respuesta === "completa" ? (await client.from(CARS_TABLE).select("*").eq("id", existing.data.id).single()).data : existing.data) as ClaudeCar
            } else {
                const saved = await saveTolerant(write.patch, r => existing.data
                    ? client.from(CARS_TABLE).update(r).eq("id", existing.data.id).select(ret).single()
                    : client.from(CARS_TABLE).insert({ ...r, user_id: owner, estado: "nuevo" }).select(ret).single())
                if (saved.error) throw new Error(saved.error.message)
                car = saved.data as ClaudeCar
            }

            // Fotos: las que indique Claude o, si no, todas las del anuncio (coche nuevo, sin fotos o con fotos por copiar)
            let notes: string[] = []
            const prefix = publicPrefix(env.SUPABASE_URL)
            if (foto_url !== undefined || fotos !== undefined) {
                const list = fotos ?? car.fotos ?? []
                const stored = await storePhotos(client, env.SUPABASE_URL, car.id, foto_url ? [foto_url, ...list] : list)
                const upd = await client.from(CARS_TABLE).update(photoRow(stored, foto_posicion_y)).eq("id", car.id).select(ret).single()
                if (upd.error) throw new Error(upd.error.message)
                car = upd.data as ClaudeCar
                notes = photoNotes(stored)
            } else if (!car.fotos?.length || car.fotos.some(u => !u.startsWith(prefix))) {
                const refreshed = await refreshCarPhotos(client, env, car.id)
                if (refreshed) { car = refreshed.car; notes = photoNotes(refreshed) }
                if (foto_posicion_y !== undefined) {
                    const upd = await client.from(CARS_TABLE).update({ foto_posicion_y }).eq("id", car.id).select(ret).single()
                    if (!upd.error) car = upd.data as ClaudeCar
                }
            } else if (foto_posicion_y !== undefined) {
                const upd = await client.from(CARS_TABLE).update({ foto_posicion_y }).eq("id", car.id).select(ret).single()
                if (!upd.error) car = upd.data as ClaudeCar
            }

            if (respuesta === "completa") [car] = await attachContacts(client, [car])
            const action = existing.data ? "Actualizado (la URL ya estaba guardada)" : "Guardado"
            if (!existing.data) await notifyOwner(client, env, {
                title: `🚗 Nuevo coche: ${carName(car)}`,
                body: [`Coste en España ${eur(car.coste_total_espana)} · beneficio ${eur(car.beneficio)}`, car.valor_hacienda_origen === "pendiente" ? "⚠️ Hacienda pendiente" : null].filter(Boolean).join("\n"),
                url: "/?tab=claude", tag: `coche-${car.id}`,
            })
            notes = [...priceNotes, ...haciendaNotes, ...notes]
            return {
                result: respuesta === "completa"
                    ? carResult(car, withWarnings(`${action} en 'Guardados por Claude'.`, notes))
                    : { content: [{ type: "text" as const, text: shortCarLine(`${action}:`, car, notes) }] },
                carId: car.id,
                resumen: `${action}: ${carName(car)}${car.fotos?.length ? ` · ${car.fotos.length} foto(s)` : ""}${notes.length ? ` · ${notes.length} aviso(s)` : ""}`,
            }
        }),
    )

    server.registerTool(
        "listar_coches",
        {
            title: "Listar coches",
            description:
                "Lista los coches de 'Guardados por Claude', del más reciente al más antiguo. Por defecto (formato \"resumen\") una línea por coche, " +
                "hasta 300: id | coche | año | km | precio en Alemania | venta en España actual | venta antes del recálculo con comparables | beneficio | " +
                "beneficio antes | nº comparables | confianza | fuente del precio (claude / comparables / manual) | estado | fecha del recálculo. " +
                "Con formato \"completo\", la ficha con desglose, fotos y contactos (máx. 50; con más de 5 coches sin el resumen de comparables ni el " +
                "ajuste del equipamiento, que se ven pidiendo ese coche con limite 1 o pocos). Filtros opcionales: estado, marca, beneficio " +
                "mínimo y cambios_recalculo (solo los coches cuyo precio de venta cambió al menos ese % con el recálculo, de mayor a menor cambio). " +
                "Para ver los siguientes, desde = cuántos saltar (p. ej. desde: 300).",
            inputSchema: {
                estado: stateSchema.optional().describe("Solo coches en este estado"),
                marca: z.string().trim().min(1).max(60).optional().describe("Solo esta marca (no distingue mayúsculas)"),
                margen_minimo: z.number().optional().describe("Beneficio mínimo en euros"),
                formato: z.enum(["resumen", "completo"]).default("resumen").describe("resumen = una línea por coche (por defecto); completo = ficha entera"),
                cambios_recalculo: z.union([z.boolean(), z.number().min(0).max(100)]).optional()
                    .describe("Solo coches cuyo precio de venta cambió con el recálculo al menos este % (true = 10 %), ordenados por el cambio de mayor a menor"),
                limite: z.number().int().min(1).max(300).optional().describe("Máximo de coches (por defecto 300 en resumen y 50 en completo)"),
                desde: z.number().int().min(0).max(5000).optional().describe("Saltar los N primeros (paginación; por defecto 0)"),
            },
            annotations: { readOnlyHint: true },
        },
        async ({ estado, marca, margen_minimo, formato, cambios_recalculo, limite, desde }) => logged(client, "listar_coches", async () => {
            const resumenFmt = formato !== "completo"
            const max = Math.min(limite ?? (resumenFmt ? 300 : 50), resumenFmt ? 300 : 50)
            const minPct = cambios_recalculo === true ? 10 : typeof cambios_recalculo === "number" ? cambios_recalculo : null
            // Con cambios_recalculo se miran todos (hasta 1000) y luego se recorta tras ordenar por el cambio
            // Completo con muchos coches: sin los JSON de la ficha (resumen de comparables, ajuste del equipamiento…)
            const from = minPct != null ? 0 : desde ?? 0
            let query = client.from(CARS_TABLE).select(resumenFmt ? SUMMARY_COLUMNS : max <= 5 ? "*" : CAR_WORK_SELECT)
                .order("created_at", { ascending: false }).range(from, from + (minPct != null ? 1000 : max) - 1)
            if (estado) query = query.eq("estado", estado)
            if (marca) query = query.ilike("marca", marca.replace(/[%_]/g, "\\$&"))
            if (margen_minimo != null) query = query.gte("beneficio", margen_minimo)
            const { data, error } = await query
            if (error) throw new Error(error.message)

            if (resumenFmt || minPct != null) {
                // Precio y beneficio de antes del recálculo con comparables (historial)
                // Solo las filas que usa beforeRecalc (el primer recálculo aplicado que cambió a comparables), no todo el historial
                const hist = await client.from("precio_venta_historial")
                    .select("coche_id, created_at, precio_anterior, beneficio_anterior, fuente_anterior, fuente_nueva, aplicado")
                    .eq("aplicado", true).eq("fuente_nueva", "comparables").or("fuente_anterior.is.null,fuente_anterior.neq.comparables").limit(20000)
                const before = beforeRecalc((hist.data ?? []) as HistoryRow[])
                let rows = (data ?? []) as unknown as ClaudeCar[]
                if (minPct != null) rows = filterRecalcChanges(rows, before, minPct).slice(0, max)
                if (resumenFmt) {
                    const head = minPct != null
                        ? `${rows.length} coche(s) cuyo precio de venta cambió ≥ ${minPct} % con el recálculo (de mayor a menor cambio).`
                        : `${rows.length} coche(s)${from ? ` (desde el ${from + 1})` : ""}.${rows.length === max ? ` Puede haber más: desde: ${from + max}.` : ""}`
                    const text = rows.length ? [SUMMARY_HEADER, ...rows.map(c => summaryLine(c, before.get(c.id)))].join("\n") : "No hay coches con esos filtros."
                    return {
                        result: { content: [{ type: "text", text: `${head}\n${text}` }] },
                        resumen: `${rows.length} coche(s) en resumen${estado ? ` · ${estado}` : ""}${minPct != null ? ` · cambio ≥ ${minPct} %` : ""}`,
                    }
                }
                data.splice(0, data.length, ...(rows as never[]))
            }
            const cars = await attachContacts(client, (data ?? []) as unknown as ClaudeCar[])
            const text = cars.length
                ? cars.map(c => `• [${c.id}] ${summary(c).replace(/\n/g, " · ")}\n  ${c.url}`).join("\n")
                : "No hay coches con esos filtros."
            return {
                result: { content: [{ type: "text", text: `${cars.length} coche(s).${cars.length === max ? ` Puede haber más: desde: ${from + max}.` : ""}\n${text}` }, { type: "text", text: JSON.stringify(cars, null, 2) }] },
                resumen: `${cars.length} coche(s)${estado ? ` · ${estado}` : ""}${marca ? ` · ${marca}` : ""}${margen_minimo != null ? ` · ≥ ${margen_minimo} €` : ""}`,
            }
        }),
    )

    server.registerTool(
        "actualizar_coche",
        {
            title: "Actualizar coche",
            description:
                "Cambia cualquier campo o el estado (candidato, nuevo, interesante, contactado, descartado, reservado, comprado, retirado = vendido / anuncio retirado) de un coche de 'Guardados por Claude', por su id. " +
                "Para reservar (señal pagada) o comprar un coche usa pasar_a_comprados, que además lo pone en la pestaña Comprados. " +
                "Si cambian datos que afectan al precio, la app recalcula el coste y el beneficio. Por defecto devuelve una línea (respuesta: \"corta\"); " +
                "con respuesta: \"completa\", el coche entero con su historial de contactos. Si el coche tiene un precio de venta del recálculo con " +
                "comparables (confianza media o alta) o puesto a mano por el usuario, NO se cambia con el precio_venta_estimado_espana que mandes, salvo con forzar: true.",
            inputSchema: {
                id: z.string().uuid().describe("id del coche (lo devuelven guardar_coche y listar_coches)"),
                url: urlSchema.optional(),
                estado: stateSchema.optional().describe("Nuevo estado"),
                ...optionalCarFields,
                equipamiento: equipmentSchema,
                respuesta: responseSchema,
                forzar: forceSchema,
            },
        },
        async ({ id, foto_url, fotos, foto_posicion_y, respuesta, forzar, equipamiento, ...changes }) => logged(client, "actualizar_coche", async () => {
            const patch = defined({ ...changes, url: changes.url ? normalizeListingUrl(changes.url) : undefined }) as Partial<ClaudeCar>
            const equipmentChange = !!equipamiento && Object.keys(sanitizeEquipment(equipamiento)).length > 0
            if (patch.precio_venta_estimado_espana !== undefined) patch.precio_venta_fuente = "claude"
            const photoChange = foto_url !== undefined || fotos !== undefined || foto_posicion_y !== undefined
            if (Object.keys(patch).length === 0 && !photoChange && !equipmentChange) return { result: errorResult("No has indicado ningún cambio."), carId: id }

            const current = await client.from(CARS_TABLE).select(CAR_WORK_SELECT).eq("id", id).maybeSingle()
            if (current.error) throw new Error(current.error.message)
            if (!current.data) return { result: errorResult(`No existe ningún coche de Claude con id ${id}.`), carId: id }

            let notes: string[] = []
            // No pisar el precio de venta bueno de la app (comparables con confianza media/alta, o puesto a mano) salvo forzar
            const priceNotes: string[] = []
            if (patch.precio_venta_estimado_espana !== undefined) {
                const keep = keepSalePrice(current.data as ClaudeCar, forzar)
                if (keep) { delete patch.precio_venta_estimado_espana; delete patch.precio_venta_fuente; priceNotes.push(keep) }
                if (keep && Object.keys(patch).length === 0 && !photoChange && !equipmentChange) {
                    return { result: { content: [{ type: "text" as const, text: shortCarLine("Sin cambios:", current.data as ClaudeCar, priceNotes) }] }, carId: id, resumen: "precio de venta protegido" }
                }
            }
            // Valor de Hacienda: el que pase Claude; si cambia el coche y el valor era de las tablas, se vuelve a buscar
            if (patch.valor_hacienda !== undefined) Object.assign(patch, { valor_hacienda_origen: "claude", valor_hacienda_version: null, verificar_version: false })
            else if (IDENTITY_KEYS.some(key => key in patch)) {
                const auto = await autoHaciendaValue(client, { ...current.data, ...patch }).catch(() => null)
                if (auto) { Object.assign(patch, auto.fields); if (auto.note) notes.push(auto.note) }
            }
            let row: Record<string, unknown> = { ...patch, updated_at: new Date().toISOString() }
            if ("facilidad_venta" in patch) row.facilidad_venta_fuente = patch.facilidad_venta == null ? null : "claude"
            const manualEq = manualEquipment(current.data.equipamiento_manual, equipamiento)
            if (manualEq) row.equipamiento_manual = manualEq
            // Vendido / retirado: se guarda cuándo (al salir de ese estado se borra)
            if (patch.estado && patch.estado !== current.data.estado) row.retirado_en = patch.estado === "retirado" ? new Date().toISOString() : null
            if ("viaje_coste_ruta" in patch || "viaje_extras" in patch) {
                const viaje = travelTransport({ ...current.data, ...patch })
                if (viaje != null) { patch.transporte = viaje; row.transporte = viaje }
            }
            if (CALC_KEYS.some(key => key in patch)) {
                const settings = await costSettings(client)
                row = { ...row, ...computeClaudeCar({ ...current.data, ...patch } as ClaudeCarFields, settings) }
            }
            if (foto_url !== undefined || fotos !== undefined) {
                const list = fotos ?? (current.data.fotos as string[] | null) ?? []
                const stored = await storePhotos(client, env.SUPABASE_URL, id, foto_url ? [foto_url, ...list] : list)
                row = { ...row, ...photoRow(stored, foto_posicion_y) }
                notes = photoNotes(stored)
            } else if (foto_posicion_y !== undefined) {
                row.foto_posicion_y = foto_posicion_y
            }
            // Respuesta corta: solo lo que enseña su línea; la fila entera (con contactos) solo con «completa»
            const completa = respuesta === "completa"
            // Solo las columnas cuyo valor cambia (no se reescriben el desglose ni las fotos si son iguales); si no cambia nada, nada
            const write = changedColumns(row, current.data as Record<string, unknown>)
            let savedRow: ClaudeCar
            if (!write.changed) {
                savedRow = (completa ? (await client.from(CARS_TABLE).select("*").eq("id", id).single()).data : current.data) as ClaudeCar
            } else {
                const saved = await saveTolerant(write.patch, r => client.from(CARS_TABLE).update(r).eq("id", id).select(completa ? "*" : SHORT_LINE_SELECT).single())
                if (saved.error) throw new Error(saved.error.message)
                savedRow = saved.data as unknown as ClaudeCar
            }
            const [car] = completa ? await attachContacts(client, [savedRow]) : [savedRow]
            const changed = [...Object.keys(patch), ...(equipmentChange ? ["equipamiento"] : []), ...PHOTO_KEYS.filter(k => ({ foto_url, fotos, foto_posicion_y })[k] !== undefined)]
            notes = [...priceNotes, ...notes]
            return {
                result: respuesta === "completa"
                    ? carResult(car, withWarnings("Actualizado.", notes))
                    : { content: [{ type: "text" as const, text: shortCarLine("Actualizado:", car, notes) }] },
                carId: id, resumen: `${carName(car)}: ${changed.join(", ")}${priceNotes.length ? " (precio de venta protegido)" : ""}`,
            }
        }),
    )


    // --- Comprados (inventory_cars + car_expenses): reservar, comprar y apuntar gastos ---------------------------------

    const INVENTORY = "inventory_cars"
    const EXPENSES = "car_expenses"
    const missingSql = (msg: string) => /senal|coche_claude_id|reservado|check constraint/i.test(msg)
        ? `${msg} — falta ejecutar supabase/2026-11_reservados.sql en Supabase` : msg

    /** Coche de Comprados de la cuenta dueña, por su id o por el id del coche de Claude del que viene */
    async function findPurchase(ref: string): Promise<PurchaseCar | null> {
        const owner = await ownerId(client)
        const byId = await client.from(INVENTORY).select("*, expenses:car_expenses(*)").eq("user_id", owner).eq("id", ref).maybeSingle()
        if (byId.error) throw new Error(missingSql(byId.error.message))
        if (byId.data) return byId.data as PurchaseCar
        const byClaude = await client.from(INVENTORY).select("*, expenses:car_expenses(*)").eq("user_id", owner).eq("coche_claude_id", ref).maybeSingle()
        if (byClaude.error && !missingSql(byClaude.error.message).includes("2026-11_reservados")) throw new Error(byClaude.error.message)
        return (byClaude.data as PurchaseCar | null) ?? null
    }

    async function setClaudeState(cocheId: string | null | undefined, estado: "reservado" | "comprado") {
        if (!cocheId) return
        const { error } = await client.from(CARS_TABLE).update({ estado, updated_at: new Date().toISOString() }).eq("id", cocheId)
        if (error) throw new Error(missingSql(error.message))
    }

    const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha AAAA-MM-DD")

    server.registerTool(
        "pasar_a_comprados",
        {
            title: "Pasar a Comprados (reservado o comprado)",
            description:
                "Lleva un coche de 'Guardados por Claude' a la pestaña Comprados de la app. estado 'reservado' = precio ya negociado y señal " +
                "pagada, falta pagar el resto (es lo normal antes de ir a por él); 'comprado' = pagado del todo. Desde ese momento se le pueden " +
                "apuntar gastos con anadir_gastos (vuelo, hotel…) aunque aún no esté pagado. El coche de Claude pasa a estado reservado o comprado. " +
                "Si ya estaba en Comprados, lo actualiza en vez de duplicarlo. Devuelve el id de Comprados, lo que falta por pagar y los gastos.",
            inputSchema: {
                id: z.string().uuid().describe("id del coche de Claude"),
                estado: z.enum(["reservado", "comprado"]).default("reservado"),
                precio: z.number().positive().optional().describe("Precio acordado del coche en euros (si no, el del anuncio)"),
                senal: z.number().nonnegative().optional().describe("Señal / paga y señal ya pagada, en euros"),
                fecha: dateSchema.optional().describe("Fecha de la reserva o de la compra (AAAA-MM-DD; por defecto hoy)"),
            },
        },
        async ({ id, estado, precio, senal, fecha }) => logged(client, "pasar_a_comprados", async () => {
            const claude = await client.from(CARS_TABLE).select("*").eq("id", id).maybeSingle()
            if (claude.error) throw new Error(claude.error.message)
            if (!claude.data) return { result: errorResult(`No existe ningún coche de Claude con id ${id}.`), carId: id }
            const c = claude.data as ClaudeCar
            const stage = PURCHASE_STAGE_BY_NAME[estado]
            const today = new Date().toISOString().slice(0, 10)
            const existing = await findPurchase(id)
            let saved
            if (existing) {
                if (existing.status === "sold") return { result: errorResult("Ese coche ya está vendido en Comprados."), carId: id }
                const patch: Record<string, unknown> = { ...stagePatch(existing, stage, fecha, today) }
                if (precio !== undefined) patch.initial_price = Math.round(precio)
                if (senal !== undefined) patch.senal = Math.round(senal)
                saved = await client.from(INVENTORY).update(patch).eq("id", existing.id).select("*, expenses:car_expenses(*)").single()
            } else {
                const owner = await ownerId(client)
                saved = await client.from(INVENTORY).insert({
                    user_id: owner,
                    brand: c.marca || "Coche",
                    model: [c.modelo, c.version].filter(Boolean).join(" ") || "—",
                    year: c.anio ?? null,
                    mileage: c.km ?? null,
                    initial_price: Math.round(precio ?? c.precio_alemania ?? 0),
                    initial_expenses: 0,
                    date_purchased: fecha || today,
                    status: "inventory",
                    logistic_status: stage,
                    senal: senal !== undefined ? Math.round(senal) : null,
                    coche_claude_id: id,
                }).select("*, expenses:car_expenses(*)").single()
            }
            if (saved.error) throw new Error(missingSql(saved.error.message))
            await setClaudeState(id, estado)
            const car = saved.data as PurchaseCar
            const action = existing ? "Actualizado en Comprados" : estado === "reservado" ? "Reservado y añadido a Comprados" : "Añadido a Comprados"
            // Revisiones del coche: la base de datos las enlaza sola al comprado; aquí se copian sus PDF a Documentos
            let revNote = ""
            try {
                const n = await attachPendingRevisionPdfs(client, car.id, await ownerId(client))
                if (n) revNote = `\n${n} informe(s) PDF de la revisión del coche copiados a sus Documentos.`
            } catch (e) {
                if (!/revisiones_coche|does not exist|schema cache/i.test((e as Error).message)) revNote = `\n⚠️ No se pudo copiar el PDF de la revisión a Documentos: ${(e as Error).message}`
            }
            return { result: { content: [{ type: "text", text: `${action}.\n${purchaseText(car)}${revNote}` }] }, carId: id, resumen: `${action}: ${car.brand} ${car.model}` }
        }),
    )

    server.registerTool(
        "actualizar_comprado",
        {
            title: "Actualizar coche de Comprados",
            description:
                "Cambia un coche de la pestaña Comprados: fase (reservado → comprado cuando pagues el resto → transporte → tramites → taller → " +
                "a_la_venta), precio acordado, señal, fecha de compra, matrícula o bastidor. Acepta el id de Comprados o el del coche de Claude. " +
                "Para venderlo se usa la app (factura y cliente).",
            inputSchema: {
                id: z.string().uuid().describe("id de Comprados o del coche de Claude"),
                estado: z.enum(PURCHASE_STAGE_NAMES).optional(),
                precio: z.number().positive().optional().describe("Precio del coche en euros"),
                senal: z.number().nonnegative().optional().describe("Señal pagada en euros"),
                fecha_compra: dateSchema.optional().describe("AAAA-MM-DD. Al pasar de reservado a comprado, por defecto hoy"),
                matricula: z.string().trim().max(20).optional(),
                vin: z.string().trim().max(30).optional(),
            },
        },
        async ({ id, estado, precio, senal, fecha_compra, matricula, vin }) => logged(client, "actualizar_comprado", async () => {
            const car = await findPurchase(id)
            if (!car) return { result: errorResult(`No hay ningún coche tuyo en Comprados con id ${id}. Usa listar_comprados o pasar_a_comprados.`) }
            if (car.status === "sold") return { result: errorResult("Ese coche ya está vendido.") }
            const patch: Record<string, unknown> = estado ? stagePatch(car, PURCHASE_STAGE_BY_NAME[estado], fecha_compra) : {}
            if (!estado && fecha_compra) patch.date_purchased = fecha_compra
            if (precio !== undefined) patch.initial_price = Math.round(precio)
            if (senal !== undefined) patch.senal = Math.round(senal)
            if (matricula !== undefined) patch.plate = matricula || null
            if (vin !== undefined) patch.vin = vin || null
            if (!Object.keys(patch).length) return { result: errorResult("No has indicado ningún cambio.") }
            const saved = await client.from(INVENTORY).update(patch).eq("id", car.id).select("*, expenses:car_expenses(*)").single()
            if (saved.error) throw new Error(missingSql(saved.error.message))
            if (estado) await setClaudeState(car.coche_claude_id, estado === "reservado" ? "reservado" : "comprado")
            const updated = saved.data as PurchaseCar
            return { result: { content: [{ type: "text", text: `Actualizado.\n${purchaseText(updated)}` }] }, carId: car.coche_claude_id ?? null, resumen: `${car.brand} ${car.model}: ${Object.keys(patch).join(", ")}` }
        }),
    )

    server.registerTool(
        "anadir_gastos",
        {
            title: "Añadir gastos a un coche de Comprados",
            description:
                "Apunta uno o varios gastos (hasta 20) en un coche de Comprados, también si solo está reservado: vuelo, hotel, gasolina, " +
                "peajes, transporte, ITV, trámites, reparaciones… Categorías: " + EXPENSE_CATEGORIES.join(", ") + " (vuelos, hoteles y dietas = Viaje). " +
                "Acepta el id de Comprados o el del coche de Claude. No apuntes aquí el precio del coche ni la señal: van en el propio coche.",
            inputSchema: {
                id: z.string().uuid().describe("id de Comprados o del coche de Claude"),
                gastos: z.array(z.object({
                    concepto: z.string().trim().min(1).max(200),
                    importe: z.number().positive().describe("Euros"),
                    fecha: dateSchema.optional().describe("AAAA-MM-DD (por defecto hoy)"),
                    categoria: z.enum(EXPENSE_CATEGORIES).default("Otro"),
                    notas: z.string().trim().max(500).optional(),
                })).min(1).max(20),
            },
        },
        async ({ id, gastos }) => logged(client, "anadir_gastos", async () => {
            const car = await findPurchase(id)
            if (!car) return { result: errorResult(`No hay ningún coche tuyo en Comprados con id ${id}. Primero pásalo con pasar_a_comprados.`) }
            const today = new Date().toISOString().slice(0, 10)
            const { error } = await client.from(EXPENSES).insert(gastos.map(g => ({
                car_id: car.id, concept: g.concepto, amount: Math.round(g.importe * 100) / 100, date: g.fecha || today, category: g.categoria, notes: g.notas || null,
            })))
            if (error) throw new Error(error.message)
            const updated = (await findPurchase(car.id))!
            const total = gastos.reduce((n, g) => n + g.importe, 0)
            return {
                result: { content: [{ type: "text", text: `Apuntados ${gastos.length} gasto(s) por ${eur(total)}.\n${purchaseText(updated)}` }] },
                carId: car.coche_claude_id ?? null,
                resumen: `${car.brand} ${car.model}: ${gastos.map(g => `${g.concepto} ${eur(g.importe)}`).join(", ")}`.slice(0, 400),
            }
        }),
    )

    server.registerTool(
        "borrar_gasto",
        {
            title: "Borrar un gasto",
            description: "Borra un gasto de un coche de Comprados por su id (lo dan listar_comprados y anadir_gastos). Úsalo para corregir errores.",
            inputSchema: { gasto_id: z.string().uuid() },
        },
        async ({ gasto_id }) => logged(client, "borrar_gasto", async () => {
            const { data: g, error } = await client.from(EXPENSES).select("id, car_id, concept, amount").eq("id", gasto_id).maybeSingle()
            if (error) throw new Error(error.message)
            const car = g ? await findPurchase(g.car_id as string) : null
            if (!g || !car) return { result: errorResult("No existe ese gasto en tus coches de Comprados.") }
            const del = await client.from(EXPENSES).delete().eq("id", gasto_id)
            if (del.error) throw new Error(del.error.message)
            const updated = (await findPurchase(car.id))!
            return { result: { content: [{ type: "text", text: `Borrado «${g.concept}» (${eur(Number(g.amount))}).\n${purchaseText(updated)}` }] }, carId: car.coche_claude_id ?? null, resumen: `${car.brand} ${car.model}: borrado ${g.concept}` }
        }),
    )

    server.registerTool(
        "listar_comprados",
        {
            title: "Listar Comprados",
            description: "Coches de la pestaña Comprados (reservados, comprados y en proceso) con lo que falta por pagar y sus gastos con sus ids.",
            inputSchema: {
                estado: z.enum(PURCHASE_STAGE_NAMES).optional().describe("Solo los de esta fase"),
                incluir_vendidos: z.boolean().default(false),
            },
        },
        async ({ estado, incluir_vendidos }) => logged(client, "listar_comprados", async () => {
            let q = client.from(INVENTORY).select("*, expenses:car_expenses(*)").eq("user_id", await ownerId(client)).order("created_at", { ascending: false }).limit(50)
            if (!incluir_vendidos) q = q.neq("status", "sold")
            if (estado) q = q.eq("logistic_status", PURCHASE_STAGE_BY_NAME[estado])
            const { data, error } = await q
            if (error) throw new Error(error.message)
            const cars = (data ?? []) as PurchaseCar[]
            const text = cars.length ? cars.map(purchaseText).join("\n\n") : "No hay coches en Comprados con ese filtro."
            return { result: { content: [{ type: "text", text }] }, resumen: `${cars.length} coche(s)` }
        }),
    )


    // --- Documentos de los coches de Comprados (bucket privado documentos-coches) --------------------------------------

    const docsMissing = (msg: string) => /coche_documentos|PGRST205|42P01|bucket/i.test(msg)
        ? `${msg} — falta ejecutar supabase/2026-11_documentos_coches.sql en Supabase` : msg

    async function listDocuments(compradoId: string, withLinks: boolean): Promise<string> {
        const { data, error } = await client.from(DOCUMENTS_TABLE).select("*").eq("comprado_id", compradoId).order("creado_en", { ascending: false })
        if (error) throw new Error(docsMissing(`${error.message} ${error.code ?? ""}`))
        const docs = (data ?? []) as CarDocument[]
        const urls: Record<string, string | undefined> = {}
        if (withLinks && docs.length) {
            const signed = await client.storage.from(DOCUMENTS_BUCKET).createSignedUrls(docs.map(d => d.ruta_storage), 3600)
            docs.forEach((d, i) => { urls[d.id] = signed.data?.[i]?.signedUrl ?? undefined })
        }
        return documentsText(docs, urls)
    }

    server.registerTool(
        "subir_documento",
        {
            title: "Subir documento a un coche de Comprados",
            description:
                "Guarda un documento (PDF o imagen: reserva del viaje, factura, ficha técnica, informe…) en un coche de Comprados. " +
                "Pasa el archivo en base64 (archivo_base64) o una URL pública (url), solo una de las dos. Máximo 20 MB. " +
                "Tipos: viaje, tramites, factura, informe, otro. Acepta el id de Comprados o el del coche de Claude.",
            inputSchema: {
                comprado_id: z.string().uuid().describe("id de Comprados (o del coche de Claude)"),
                nombre: z.string().trim().min(1).max(120).describe("Nombre para mostrar, p. ej. 'Reserva hotel Múnich'"),
                tipo: z.enum(DOCUMENT_TYPES).default("otro"),
                archivo_base64: z.string().optional().describe("Contenido del archivo en base64 (se admite el prefijo data:...;base64,)"),
                url: z.string().url().optional().describe("URL pública https del archivo"),
            },
        },
        async ({ comprado_id, nombre, tipo, archivo_base64, url }) => logged(client, "subir_documento", async () => {
            if (!archivo_base64 === !url) return { result: errorResult("Pasa el archivo en archivo_base64 o en url (solo una de las dos).") }
            const car = await findPurchase(comprado_id)
            if (!car) return { result: errorResult(`No hay ningún coche tuyo en Comprados con id ${comprado_id}.`) }

            let bytes: Uint8Array
            if (archivo_base64) {
                const clean = archivo_base64.replace(/^data:[^,]*,/, "").replace(/\s+/g, "")
                if (clean.length > Math.ceil(MAX_DOCUMENT_BYTES / 3) * 4 + 4) return { result: errorResult("El archivo pasa de 20 MB.") }
                try { bytes = Uint8Array.from(atob(clean), c => c.charCodeAt(0)) } catch { return { result: errorResult("archivo_base64 no es base64 válido.") } }
            } else {
                if (!url!.startsWith("https://")) return { result: errorResult("La URL tiene que ser https.") }
                const res = await fetch(url!, { redirect: "follow" })
                if (!res.ok) return { result: errorResult(`No se pudo descargar el archivo (HTTP ${res.status}).`) }
                const declared = Number(res.headers.get("content-length") ?? 0)
                if (declared > MAX_DOCUMENT_BYTES) return { result: errorResult(`El archivo pesa ${formatBytes(declared)}: el máximo son 20 MB.`) }
                bytes = new Uint8Array(await res.arrayBuffer())
            }
            const mime = sniffMime(bytes)
            const problem = validateDocument(mime, bytes.length)
            if (problem) return { result: errorResult(problem) }

            const path = documentPath(car.id, nombre, mime!)
            const up = await client.storage.from(DOCUMENTS_BUCKET).upload(path, bytes, { contentType: mime!, upsert: false })
            if (up.error) throw new Error(docsMissing(up.error.message))
            const ins = await client.from(DOCUMENTS_TABLE).insert({ comprado_id: car.id, nombre, tipo, ruta_storage: path, tamano_bytes: bytes.length })
            if (ins.error) {
                await client.storage.from(DOCUMENTS_BUCKET).remove([path])
                throw new Error(docsMissing(`${ins.error.message} ${ins.error.code ?? ""}`))
            }
            const list = await listDocuments(car.id, false)
            return {
                result: { content: [{ type: "text", text: `Subido «${nombre}» (${formatBytes(bytes.length)}) a ${car.brand} ${car.model}.\nDocumentos:\n${list}` }] },
                carId: car.coche_claude_id ?? null,
                resumen: `${car.brand} ${car.model}: ${nombre} (${tipo}, ${formatBytes(bytes.length)})`,
            }
        }),
    )

    server.registerTool(
        "listar_documentos",
        {
            title: "Listar documentos de un coche de Comprados",
            description: "Documentos de un coche de Comprados con un enlace temporal (1 hora) para abrir cada uno. Acepta el id de Comprados o el del coche de Claude.",
            inputSchema: { comprado_id: z.string().uuid().describe("id de Comprados (o del coche de Claude)") },
        },
        async ({ comprado_id }) => logged(client, "listar_documentos", async () => {
            const car = await findPurchase(comprado_id)
            if (!car) return { result: errorResult(`No hay ningún coche tuyo en Comprados con id ${comprado_id}.`) }
            const text = await listDocuments(car.id, true)
            return { result: { content: [{ type: "text", text: `${car.brand} ${car.model}:\n${text}` }] }, carId: car.coche_claude_id ?? null, resumen: `${car.brand} ${car.model}` }
        }),
    )

    server.registerTool(
        "leer_revision",
        {
            title: "Leer la revisión del coche",
            description:
                "Revisión del coche hecha en el concesionario con la app (checklist de inspección de coches en negociación o reservados): " +
                "veredicto (OK / Revisar / No comprar) y por qué, % revisado, puntos clave sin revisar o en Fallo, fallos con su nota y " +
                "coste estimado (para negociar el precio), km del cuadro y de cada centralita leídos con la XTOOL D8S (avisa si alguna " +
                "marca más que el cuadro) y lecturas del espesómetro por pieza en µm (con la diferencia izquierda/derecha). " +
                "Acepta el id del coche de Comprados, de Importación o de Claude. Por defecto la revisión más reciente; con revision_id, esa. Solo lee.",
            inputSchema: {
                id: z.string().uuid().describe("id del coche de Comprados, de Importación o de Claude"),
                revision_id: z.string().uuid().optional().describe("id de una revisión concreta (si el coche tiene varias, p. ej. previa y entrega)"),
            },
        },
        async ({ id, revision_id }) => logged(client, "leer_revision", async () => {
            const owner = await ownerId(client)
            // Si es un coche de Comprados que viene de Claude, también las revisiones hechas en negociación
            const inv = await client.from(INVENTORY).select("coche_claude_id, imported_car_id").eq("user_id", owner).eq("id", id).maybeSingle()
            const ids = [id, inv.data?.coche_claude_id, inv.data?.imported_car_id].filter(Boolean) as string[]
            const ors = ids.flatMap(x => [`coche_claude_id.eq.${x}`, `comprado_id.eq.${x}`, `importado_id.eq.${x}`]).join(",")
            const revs = await client.from(REVISIONS_TABLE).select("*").eq("user_id", owner).or(ors)
                .order("fecha", { ascending: false }).order("created_at", { ascending: false })
            if (revs.error) {
                const msg = /revisiones_coche|does not exist|schema cache/i.test(revs.error.message) ? `${revs.error.message} — falta ejecutar supabase/2026-12_revision_coche.sql en Supabase` : revs.error.message
                throw new Error(msg)
            }
            const list = (revs.data ?? []) as Revision[]
            if (!list.length) return { result: errorResult("Ese coche aún no tiene ninguna revisión. Se crea en la app: Operaciones → Comprados, botón «Revisión» de la tarjeta del coche en «Negociando» o «Reservado»."), carId: id }
            const rev = revision_id ? list.find(r => r.id === revision_id) : list[0]
            if (!rev) return { result: errorResult(`La revisión ${revision_id} no es de este coche. Revisiones: ${list.map(r => `${r.nombre} ${r.fecha} (id ${r.id})`).join("; ")}`), carId: id }
            const [secs, pts] = await Promise.all([
                client.from(REVISION_SECTIONS_TABLE).select("*").eq("revision_id", rev.id).order("orden"),
                client.from(REVISION_POINTS_TABLE).select("*").eq("revision_id", rev.id).order("orden"),
            ])
            if (secs.error || pts.error) throw new Error((secs.error ?? pts.error)!.message)
            const bundle = {
                revision: { ...rev, xtool_km: rev.xtool_km ?? [], espesor: rev.espesor ?? {} },
                secciones: secs.data as RevisionSection[],
                puntos: ((pts.data ?? []) as RevisionPoint[]).map(p => ({ ...p, fotos: p.fotos ?? [] })),
            }
            const stats = revisionStats(bundle.puntos)
            const fotosFallos = bundle.puntos.filter(p => p.estado === "fallo").reduce((n, p) => n + p.fotos.length, 0)
            const extra = [
                "",
                `Estado del coche: ${INDICATOR_LABELS[revisionIndicator(list)]} · revisión ${rev.finalizada_en ? `terminada el ${new Date(rev.finalizada_en).toLocaleDateString("es-ES")}` : "sin terminar (en curso)"}`,
                `Puntos clave: ${stats.clavesFallo} en Fallo, ${stats.clavesPendientes} sin revisar · ${stats.fallos} fallo(s) en total${fotosFallos ? ` con ${fotosFallos} foto(s)` : ""}`,
                rev.pdf_ruta ? `Informe PDF: ${rev.pdf_documento_id ? "en los Documentos del coche (listar_documentos)" : "generado, aún no en Documentos (se copia al pasarlo a Comprados)"}` : "Informe PDF: no generado",
                `id de la revisión: ${rev.id}`,
            ]
            if (list.length > 1) {
                extra.push("", `Otras revisiones de este coche (${list.length - 1}):`)
                for (const r of list.filter(x => x.id !== rev.id)) extra.push(`  · ${r.nombre} ${r.fecha} · ${r.porcentaje ?? 0} % · ${r.veredicto ? VERDICT_LABELS[r.veredicto] : "sin veredicto"} · id ${r.id}`)
            }
            return {
                result: { content: [{ type: "text", text: revisionSummaryText(bundle) + "\n" + extra.join("\n") }] },
                carId: rev.coche_claude_id ?? null,
                resumen: `${rev.titulo_coche ?? "coche"}: ${rev.veredicto ? VERDICT_LABELS[rev.veredicto] : "sin veredicto"} · ${stats.porcentaje} %`,
            }
        }),
    )

    server.registerTool(
        "registrar_contacto",
        {
            title: "Registrar contacto",
            description:
                "Registra un mensaje enviado o recibido con el vendedor. Úsala SIEMPRE justo después de contactar a un vendedor. " +
                "Indica el coche por coche_id o por url. Al registrar un mensaje enviado, si el coche está en 'nuevo' o 'interesante' pasa a 'contactado'. " +
                "Devuelve el coche con todo su historial de contactos.",
            inputSchema: {
                coche_id: z.string().uuid().optional().describe("id del coche (o usa url)"),
                url: z.string().trim().min(8).max(2000).optional().describe("URL del anuncio del coche (o usa coche_id)"),
                canal: z.enum(CONTACT_CHANNELS).describe("Por dónde: mobile.de, autoscout24 (formulario o chat de AutoScout24), email, whatsapp, telefono u otro"),
                direccion: z.enum(CONTACT_DIRECTIONS).describe("'enviado' si lo mandamos nosotros, 'recibido' si es la respuesta del vendedor"),
                mensaje: z.string().trim().min(1).max(20000).describe("Texto completo del mensaje (o resumen de la llamada)"),
                asunto: z.string().trim().max(300).optional().describe("Asunto, si lo tiene"),
                fecha: z.string().datetime({ offset: true }).optional().describe("Fecha y hora ISO 8601 (p. ej. 2026-11-21T20:45:00+01:00). Si no la das, ahora"),
                enviado_por: z.enum(CONTACT_SENDERS).optional().describe("Quién lo escribió o envió: 'claude' (por defecto) o 'usuario'"),
                notas: z.string().trim().max(2000).optional().describe("Notas sobre este mensaje (p. ej. 'pidió el VIN')"),
            },
        },
        async ({ coche_id, url, canal, direccion, mensaje, asunto, fecha: when, enviado_por, notas }) => logged(client, "registrar_contacto", async () => {
            if (!coche_id && !url) return { result: errorResult("Indica coche_id o url.") }
            const found = coche_id
                ? await client.from(CARS_TABLE).select("*").eq("id", coche_id).maybeSingle()
                : await client.from(CARS_TABLE).select("*").eq("url", normalizeListingUrl(url!)).maybeSingle()
            if (found.error) throw new Error(found.error.message)
            if (!found.data) return { result: errorResult(`No existe ese coche en 'Guardados por Claude'${url ? ` (${url})` : ""}. Guárdalo primero con guardar_coche.`), carId: coche_id ?? null }
            let car = found.data as ClaudeCar

            const { error } = await client.from(CONTACTS_TABLE).insert({
                coche_id: car.id, canal, direccion, mensaje, asunto: asunto ?? null, notas: notas ?? null,
                fecha: when ?? new Date().toISOString(), enviado_por: enviado_por ?? "claude",
            })
            if (error) throw new Error(error.message)

            let stateNote = ""
            if (direccion === "enviado" && (car.estado === "nuevo" || car.estado === "interesante")) {
                const upd = await client.from(CARS_TABLE).update({ estado: "contactado", updated_at: new Date().toISOString() }).eq("id", car.id).select("*").single()
                if (upd.error) throw new Error(upd.error.message)
                car = upd.data as ClaudeCar
                stateNote = " El coche pasa a 'contactado'."
            }
            ;[car] = await attachContacts(client, [car])
            return {
                result: carResult(car, `Contacto registrado (${direccion}, ${canal}).${stateNote}`),
                carId: car.id,
                resumen: `${carName(car)}: ${direccion} por ${canal}`,
            }
        }),
    )

    server.registerTool(
        "buscar_valor_hacienda",
        {
            title: "Buscar valor de Hacienda",
            description:
                "Busca en las tablas oficiales de precios medios de venta de Hacienda 2026 (Orden HAC/1501/2025, anexo I, turismos y todoterrenos) " +
                "el valor del coche nuevo con el que se calcula el impuesto de matriculación. Devuelve las versiones que encajan, ordenadas por parecido " +
                "(0–100), con su periodo comercial, cilindrada, potencia, combustible y valor. Pasa el que corresponda en valor_hacienda al guardar el coche.",
            inputSchema: {
                marca: z.string().trim().min(1).max(60).describe("Marca, p. ej. Volkswagen, Mercedes-Benz, BMW"),
                modelo: z.string().trim().min(1).max(160).describe("Modelo, p. ej. 'Golf', 'Clase E' o 'C 63 AMG W204'"),
                version: z.string().trim().max(160).optional().describe("Versión o acabado del anuncio, p. ej. 'R 2.0 TSI 4Motion DSG' o 'Mercedes-AMG E 43 4MATIC' (se busca también sola)"),
                anio: z.number().int().min(1950).max(2100).optional().describe("Año de primera matriculación"),
                cc: z.number().int().positive().max(10000).optional().describe("Cilindrada en cc"),
                cv: z.number().int().positive().max(2000).optional().describe("Potencia en CV"),
                combustible: z.string().trim().max(40).optional().describe("Gasolina, Diésel, Híbrido, Eléctrico…"),
                limite: z.number().int().min(1).max(30).optional().describe("Máximo de versiones a devolver (por defecto 10)"),
            },
            annotations: { readOnlyHint: true },
        },
        async ({ marca, modelo, version, anio, cc, cv, combustible, limite }) => logged(client, "buscar_valor_hacienda", async () => {
            const { matches, error } = await buscarValorHacienda(client, { marca, modelo, version, anio, cc, cv, combustible }, limite ?? 10)
            if (error && !matches.length) return { result: errorResult(`No se ha podido buscar: ${error}`), resumen: `${marca} ${modelo}` }
            if (!matches.length) return { result: { content: [{ type: "text", text: "No hay ninguna versión con esa marca y modelo en las tablas de Hacienda 2026." }] }, resumen: `${marca} ${modelo}: 0` }
            const verify = needsVersionCheck(matches)
            const text = matches.map((m, i) => `${i + 1}. ${eur(m.valor)} — ${versionName(m)} · parecido ${m.parecido}/100 (${m.motivo})`).join("\n")
            return {
                result: {
                    content: [
                        { type: "text", text: `${verify ? "Hay varias versiones posibles: verifica cuál es." : "La más parecida es la primera."}\n${text}` },
                        { type: "text", text: JSON.stringify(matches, null, 2) },
                    ],
                },
                resumen: `${marca} ${modelo}${anio ? ` ${anio}` : ""}: ${matches.length} versión(es), mejor ${eur(matches[0].valor)}`,
            }
        }),
    )

    server.registerTool(
        "recalcular_hacienda",
        {
            title: "Recalcular con las tablas de Hacienda",
            description:
                "Vuelve a calcular el impuesto de matriculación de los coches guardados con las tablas oficiales de Hacienda 2026. Para cada coche busca su " +
                `versión en valores_hacienda (marca, modelo + versión, año, CV, combustible); si encuentra una con parecido ≥ ${RECALC_MIN_SCORE}, guarda ese ` +
                "valor_hacienda, BORRA el impuesto_matriculacion manual para que se use el calculado por la app y marca verificar_version si hay varias candidatas. " +
                `Va por tandas de ${RECALC_BATCH} coches (límites del servidor): si quedan más, vuelve a llamarla con 'saltar' = los ya revisados. ` +
                "Los coches cuyo valor_hacienda puso Claude (valor_hacienda_origen = claude) NO se tocan salvo forzar: true; se listan aparte con lo que dan las tablas. " +
                "Devuelve, por coche, el valor elegido, el impuesto y el beneficio antes y después, y los que no ha encontrado.",
            inputSchema: {
                ids: z.array(z.string().uuid()).max(RECALC_BATCH).optional().describe(`ids de los coches (máx. ${RECALC_BATCH}). Sin ids, todos los coches, del más antiguo al más reciente`),
                saltar: z.number().int().min(0).optional().describe("Sin ids: cuántos coches saltar (para seguir con la siguiente tanda)"),
                simular: z.boolean().optional().describe("true = solo enseñar lo que cambiaría, sin guardar"),
                forzar: z.boolean().optional().describe("true = cambiar también los coches cuyo valor_hacienda puso Claude"),
            },
        },
        async ({ ids, saltar, simular, forzar }) => logged(client, "recalcular_hacienda", async () => {
            let query = client.from(CARS_TABLE).select("*", { count: "exact" }).order("created_at", { ascending: true })
            query = ids?.length ? query.in("id", ids) : query.range(saltar ?? 0, (saltar ?? 0) + RECALC_BATCH - 1)
            const [{ data, error, count }, settings] = await Promise.all([query, costSettings(client)])
            if (error) throw new Error(error.message)
            const cars = (data ?? []) as ClaudeCar[]
            const cache: { marcas?: string[] } = {}
            const taxOf = (c: Pick<ClaudeCar, "desglose">) => c.desglose?.lines?.find(l => l.label === "Impuesto de matriculación")?.amount ?? null

            const done: string[] = []
            const missing: string[] = []
            const kept: string[] = []
            for (const car of cars) {
                const name = carName(car)
                if (!car.marca || !car.modelo) { missing.push(`• ${name}: falta marca o modelo`); continue }
                const { matches, error: searchError } = await buscarValorHacienda(client, {
                    marca: car.marca, modelo: car.modelo, version: car.version, anio: car.anio, cv: car.potencia_cv, combustible: car.combustible,
                }, 5, cache)
                const best = matches[0]
                if (!best || best.parecido < RECALC_MIN_SCORE) {
                    missing.push(`• ${name}: ${searchError ?? (best ? `ninguna versión con parecido ≥ ${RECALC_MIN_SCORE} (la mejor: ${versionName(best)}, ${eur(best.valor)}, ${best.parecido}/100)` : "no hay versiones en las tablas")}`)
                    continue
                }
                const verify = needsVersionCheck(matches)
                // El valor que puso Claude se respeta salvo que se pida forzar
                if (car.valor_hacienda && car.valor_hacienda_origen === "claude" && !forzar) {
                    const diff = best.valor - car.valor_hacienda
                    kept.push(`• ${name}: Claude ${eur(car.valor_hacienda)} · tablas ${eur(best.valor)} — ${versionName(best)}${verify ? " ⚠️ varias versiones" : ""} (${diff ? `difiere ${eur(Math.abs(diff))}` : "coincide"})`)
                    continue
                }
                const patch: Partial<ClaudeCar> = {
                    valor_hacienda: best.valor, valor_hacienda_origen: "tabla", valor_hacienda_version: versionName(best),
                    verificar_version: verify, impuesto_matriculacion: null,
                }
                const calc = computeClaudeCar({ ...car, ...patch } as ClaudeCarFields, settings)
                if (!simular) {
                    const saved = await saveTolerant({ ...patch, ...calc, updated_at: new Date().toISOString() }, r => client.from(CARS_TABLE).update(r).eq("id", car.id).select("id").single())
                    if (saved.error) { missing.push(`• ${name}: no se pudo guardar (${saved.error.message})`); continue }
                }
                const benefit = (n: number | null | undefined) => (n == null ? "— (sin precio de venta)" : eur(n))
                done.push(
                    `• ${name}: ${eur(best.valor)} — ${versionName(best)} (${best.parecido}/100)${verify ? " ⚠️ VERIFICAR VERSIÓN" : ""}\n` +
                    `  impuesto ${eur(taxOf(car))} → ${eur(taxOf(calc))} · beneficio ${benefit(car.beneficio)} → ${benefit(calc.beneficio)}`,
                )
            }

            const from = saltar ?? 0
            const left = !ids?.length && count != null ? Math.max(0, count - from - cars.length) : 0
            const text = [
                `${simular ? "SIMULACIÓN (no se ha guardado nada). " : ""}Revisados ${cars.length} coche(s)${ids?.length ? "" : ` (del ${from + 1} al ${from + cars.length} de ${count ?? "?"})`}: ${done.length} recalculado(s), ${kept.length} con valor de Claude sin tocar, ${missing.length} sin encontrar.`,
                done.length ? `\nRecalculados:\n${done.join("\n")}` : "",
                kept.length ? `\nCon valor_hacienda de Claude (no se tocan; usa forzar: true para cambiarlos):\n${kept.join("\n")}` : "",
                missing.length ? `\nNo encontrados:\n${missing.join("\n")}` : "",
                left ? `\nQuedan ${left} coche(s): vuelve a llamar con saltar = ${from + cars.length}.` : "",
            ].filter(Boolean).join("\n")
            return {
                result: { content: [{ type: "text", text }] },
                resumen: `${simular ? "simulación · " : ""}${done.length} recalculados, ${kept.length} de Claude sin tocar, ${missing.length} sin encontrar${forzar ? " (forzado)" : ""}${left ? `, quedan ${left}` : ""}`,
            }
        }),
    )

    const SEARCHES_TABLE = "busquedas"
    const busquedaTexto = (b: Record<string, any>) => [
        `${b.activa ? "▶" : "⏸"} [${b.id}] ${b.nombre}`,
        `${b.marca} ${(b.modelos ?? []).join("/")}${b.palabras_version?.length ? ` (versión con: ${b.palabras_version.join(", ")})` : ""}`,
        [b.anio_min || b.anio_max ? `${b.anio_min ?? "…"}–${b.anio_max ?? "…"}` : null, b.km_max ? `≤ ${Number(b.km_max).toLocaleString("es-ES")} km` : null,
            b.precio_max ? `≤ ${eur(b.precio_max)}` : null, b.cv_min ? `≥ ${b.cv_min} CV` : null, b.combustibles?.length ? b.combustibles.join("/") : null,
            b.carrocerias_excluidas?.length ? `sin ${b.carrocerias_excluidas.join(", ")}` : null].filter(Boolean).join(" · "),
        b.ultima_ejecucion ? `última noche: ${fecha(b.ultima_ejecucion)}` : "aún no se ha ejecutado",
    ].join(" · ")

    server.registerTool(
        "crear_busqueda",
        {
            title: "Crear búsqueda automática",
            description:
                "Crea una búsqueda que el buscador de NorDrive ejecuta cada noche a las 02:00 en el PC (AutoScout24.de y Kleinanzeigen; precio de " +
                "venta con Wallapop y AutoScout24.es; filtros de alarma, lectura con IA, impuesto con las tablas de Hacienda). Lo que pase todos los " +
                "filtros (beneficio > 3.000 € y facilidad de venta ≤ 3) aparece en 'Guardados por Claude' con estado 'candidato'.",
            inputSchema: {
                nombre: z.string().trim().min(2).max(80).describe("Nombre corto, p. ej. 'Golf R 2020-2022'"),
                marca: z.string().trim().min(1).max(40).describe("Marca como en los portales: Volkswagen, Cupra, Mercedes-Benz, BMW…"),
                modelos: z.array(z.string().trim().min(1).max(40)).min(1).max(5).describe("Modelos, p. ej. ['Golf'] o ['Leon']"),
                palabras_version: z.array(z.string().trim().min(1).max(20)).max(5).optional().describe("Palabras que debe tener la versión: ['R'] para Golf R, ['VZ'] para León VZ, ['AMG','63']…"),
                anio_min: z.number().int().min(1980).max(2100).optional(),
                anio_max: z.number().int().min(1980).max(2100).optional(),
                km_max: z.number().int().positive().optional(),
                precio_max: z.number().int().positive().optional().describe("Precio máximo en Alemania (€)"),
                cv_min: z.number().int().positive().optional(),
                combustibles: z.array(z.enum(["Benzin", "Diesel", "Elektro", "Hybrid"])).optional().describe("Combustibles (nombres alemanes de los portales)"),
                carrocerias_excluidas: z.array(z.enum(["familiar", "descapotable", "suv", "coupe", "sedan", "monovolumen"])).optional(),
            },
        },
        async (args) => logged(client, "crear_busqueda", async () => {
            const { data, error } = await client.from(SEARCHES_TABLE).insert({ ...args, activa: true }).select("*").single()
            if (error) throw new Error(`${error.message}${/busquedas/.test(error.message) ? " (falta ejecutar supabase/2026-11_busquedas.sql)" : ""}`)
            return { result: { content: [{ type: "text", text: `Búsqueda creada. Se ejecutará esta noche a las 02:00.\n${busquedaTexto(data)}` }] }, resumen: args.nombre }
        }),
    )

    server.registerTool(
        "listar_busquedas",
        {
            title: "Listar búsquedas automáticas",
            description:
                "Lista las búsquedas automáticas (activas y pausadas) y el resultado de la última noche. La búsqueda nocturna NO cubre mobile.de " +
                "(bloquea al navegador automatizado): si el usuario te lo pide, ábrela tú con el navegador (Claude en Chrome) con los mismos filtros, " +
                "y guarda con guardar_coche (estado 'candidato' vía actualizar_coche) lo que valga la pena.",
            inputSchema: {},
            annotations: { readOnlyHint: true },
        },
        async () => logged(client, "listar_busquedas", async () => {
            const [{ data, error }, last] = await Promise.all([
                client.from(SEARCHES_TABLE).select("*").order("created_at", { ascending: true }),
                client.from("ejecuciones").select("inicio, fichas_vistas, candidatos, descartes, simulacion").eq("simulacion", false).order("inicio", { ascending: false }).limit(1).maybeSingle(),
            ])
            if (error) throw new Error(error.message)
            const lines = (data ?? []).map(busquedaTexto)
            const noche = last.data ? `Última noche (${fecha(last.data.inicio)}): ${last.data.fichas_vistas} fichas, ${last.data.candidatos} candidato(s), descartes ${JSON.stringify(last.data.descartes)}` : "Aún no ha corrido ninguna noche."
            return { result: { content: [{ type: "text", text: `${lines.length ? lines.join("\n") : "No hay búsquedas."}\n\n${noche}` }] }, resumen: `${lines.length} búsqueda(s)` }
        }),
    )

    server.registerTool(
        "pausar_busqueda",
        {
            title: "Pausar o reanudar búsqueda",
            description: "Pausa (activa = false) o reanuda (activa = true) una búsqueda automática.",
            inputSchema: { id: z.string().uuid(), activa: z.boolean().optional().describe("false = pausar (por defecto), true = reanudar") },
        },
        async ({ id, activa }) => logged(client, "pausar_busqueda", async () => {
            const { data, error } = await client.from(SEARCHES_TABLE).update({ activa: activa ?? false }).eq("id", id).select("*").maybeSingle()
            if (error) throw new Error(error.message)
            if (!data) return { result: errorResult(`No existe la búsqueda ${id}.`) }
            return { result: { content: [{ type: "text", text: `${data.activa ? "Reanudada" : "Pausada"}: ${busquedaTexto(data)}` }] }, resumen: `${data.nombre}: ${data.activa ? "activa" : "pausada"}` }
        }),
    )

    server.registerTool(
        "revisar_anuncios_pendientes",
        {
            title: "Anuncios pendientes de comprobar",
            description:
                "Lista los coches activos (nuevo, interesante, contactado) cuyo anuncio no se ha podido comprobar hoy: los que la revisión automática " +
                "dejó en no_comprobado y los de mobile.de que el PC de casa aún no ha revisado hoy (por ejemplo, si estaba apagado o con VPN). " +
                "Ábrelos con el navegador (Claude en Chrome), mira si el anuncio sigue publicado y su precio, y guarda los resultados con marcar_anuncios " +
                `(de 10 en 10). Da una tanda de ${MANUAL_REVIEW_BATCH}: al acabarla, para y di al usuario que siga en un chat nuevo (los chats largos van lentos). ` +
                "Para revisar con 2 o 3 chats a la vez, cada chat pasa chat (1, 2 o 3) y de (2 o 3): se reparten los coches sin repetir ninguno.",
            inputSchema: {
                limite: z.number().int().min(1).max(100).optional().describe(`Coches por tanda (por defecto ${MANUAL_REVIEW_BATCH})`),
                chat: z.number().int().min(1).max(3).optional().describe("Número de este chat si se revisa con varios a la vez (1, 2 o 3)"),
                de: z.number().int().min(2).max(3).optional().describe("Cuántos chats revisan a la vez (2 o 3)"),
            },
            annotations: { readOnlyHint: true },
        },
        async ({ limite, chat, de }) => logged(client, "revisar_anuncios_pendientes", async () => {
            if ((chat == null) !== (de == null) || (chat && de && chat > de))
                return { result: errorResult("Pasa chat y de juntos, con chat entre 1 y de (p. ej. chat=2, de=3).") }
            const { data, error } = await client.from(CARS_TABLE)
                .select("id, marca, modelo, anio, url, estado, beneficio, precio_alemania, anuncio_estado, anuncio_ultima_comprobacion, anuncio_fallos_seguidos, created_at")
                .in("estado", [...REVIEWED_CAR_STATES]).or("anuncio_estado.eq.no_comprobado,url.ilike.*mobile.de*")
            if (error) throw new Error(error.message)
            const now = new Date()
            const pendientes = (data ?? [])
                .filter(c => c.anuncio_estado === "no_comprobado" || reviewDue(c, now))
                .filter(c => !de || reviewShard(c.id, de) === chat)
                .sort(compareReviewPriority)
            const cars = pendientes.slice(0, limite ?? MANUAL_REVIEW_BATCH)
            const quedan = pendientes.length - cars.length
            const deEsteChat = de ? ` (chat ${chat} de ${de})` : ""
            // Sin el JSON de cada coche y sin capturas: cuanto menos texto entra en el chat, más rápido va cada anuncio
            const text = cars.length
                ? [
                    `${cars.length} anuncio(s) por comprobar en esta tanda${deEsteChat}; después quedarán ${quedan}.`,
                    "Cómo hacerlo rápido: abre cada URL en la misma pestaña y lee el texto de la página (título y precio), sin capturas de pantalla. " +
                    "«Zugriff verweigert», captcha o página de comprobación: no lo marques y sigue con el siguiente. " +
                    "Guarda con marcar_anuncios de 10 en 10 (id, estado, precio).",
                    ...cars.map(c => `• [${c.id}] ${carName(c as Partial<ClaudeCar>)} · guardado ${eur(c.precio_alemania)}${c.anuncio_fallos_seguidos ? ` · ya salió retirado ${c.anuncio_fallos_seguidos} vez` : ""}\n  ${c.url}`),
                    quedan
                        ? `Al acabar esta tanda, PARA y dile al usuario: «Tanda terminada, quedan ${quedan}${deEsteChat}. Para ir rápido, abre un chat nuevo y pega: ${nextReviewPrompt(chat, de)}»`
                        : "Es la última tanda: al acabar, di al usuario que ya no quedan anuncios pendientes" + (de ? " en este chat (los otros chats pueden seguir con los suyos)." : "."),
                ].join("\n")
                : `No hay anuncios pendientes de comprobar${deEsteChat}.`
            return { result: { content: [{ type: "text", text }] }, resumen: `${cars.length} de ${pendientes.length} pendiente(s)${deEsteChat}` }
        }),
    )

    server.registerTool(
        "resumen_revision",
        {
            title: "Resumen de la revisión de anuncios",
            description:
                "Resumen de la revisión diaria de anuncios por día y origen: 'worker' (servidor, AutoScout24 y demás, cada mañana de 06:00 a 06:55) " +
                "y 'local' (PC de casa, solo mobile.de). Por día: revisados, activos, retirados, cambios de precio, errores, si se completó y cuántos " +
                "coches activos quedan sin revisar hoy.",
            inputSchema: { dias: z.number().int().min(1).max(30).optional().describe("Días hacia atrás (por defecto 7)") },
            annotations: { readOnlyHint: true },
        },
        async ({ dias }) => logged(client, "resumen_revision", async () => {
            const n = dias ?? 7
            const desde = madridDate(new Date(Date.now() - (n - 1) * 86_400_000))
            const [{ data, error }, cars] = await Promise.all([
                client.from("revisiones").select("*").gte("fecha", desde).order("fecha", { ascending: false }).order("inicio", { ascending: true }),
                client.from(CARS_TABLE).select("url, estado, anuncio_ultima_comprobacion, anuncio_estado, anuncio_fallos_seguidos, created_at").in("estado", [...REVIEWED_CAR_STATES]),
            ])
            if (error) throw new Error(`${error.message} (¿falta ejecutar supabase/2026-11_revision_v2.sql?)`)
            const days = summarizeRevisionDays((data ?? []) as RevisionRow[])
            const now = new Date()
            const sinRevisar = (cars.data ?? []).filter(c => reviewDue(c, now))
            const mobile = sinRevisar.filter(c => listingPortal(c.url) === "mobile.de").length
            const lines = days.length ? days.map(revisionDayText) : ["No hay revisiones registradas en esos días."]
            const text = [
                `Hoy (${madridDate(now)}) quedan ${sinRevisar.length} coche(s) activos sin revisar${sinRevisar.length ? ` (${mobile} de mobile.de, ${sinRevisar.length - mobile} de otros portales)` : ""}.`,
                ...lines,
            ].join("\n")
            return { result: { content: [{ type: "text", text }] }, resumen: `${days.length} día(s)` }
        }),
    )

    server.registerTool(
        "marcar_anuncios",
        {
            title: "Marcar varios anuncios comprobados",
            description:
                `Guarda de una vez el resultado de una revisión manual de anuncios (hasta ${MANUAL_REVIEW_MAX}). Cada elemento: id, estado ('activo' o ` +
                "'retirado'), precio que ves si está activo, y nota opcional. Mismas reglas que marcar_anuncio: retirado dos veces seguidas → " +
                "'retirado' (Vendido / retirado); bajadas y subidas de precio → se recalculan coste y beneficio (el precio inicial queda en precio_original). " +
                "Úsala en lugar de llamar muchas veces a marcar_anuncio. Devuelve solo el resumen y lo que ha cambiado; los ids que fallen van en 'errores'. " +
                "No marques los que no hayas podido ver (captcha).",
            inputSchema: {
                anuncios: z.array(z.object({
                    id: z.string().describe("id del coche"),
                    estado: z.enum(["activo", "retirado"]).describe("Lo que has visto"),
                    precio: z.number().positive().optional().describe("Precio que muestra el anuncio ahora, en euros (si está activo)"),
                    nota: z.string().trim().max(300).optional(),
                })).min(1).max(MANUAL_REVIEW_MAX).describe(`Anuncios revisados (máx. ${MANUAL_REVIEW_MAX})`),
            },
        },
        async ({ anuncios }) => logged(client, "marcar_anuncios", async () => {
            const inicio = new Date()
            const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
            const ids = [...new Set(anuncios.map(a => a.id).filter(id => uuid.test(id)))]
            const [{ data, error }, settings] = await Promise.all([
                ids.length ? client.from(CARS_TABLE).select(CAR_WORK_SELECT).in("id", ids) : Promise.resolve({ data: [], error: null }),
                costSettings(client),
            ])
            if (error) throw new Error(error.message)
            const plan = planManualReviews((data ?? []) as CarRow[], anuncios, settings, inicio)
            await saveReviews(client, plan.reviews)
            const r = plan.resumen
            await saveSummary(client, {
                origen: "manual", inicio, completa: true,
                revisados: r.revisados, activos: r.activos, retirados: r.retirados, cambios_precio: r.cambios_precio, errores: r.errores,
                detalle: { pasan_a_retirado: r.pasan_a_retirado, cambios: reviewChangeLines(plan.reviews).slice(0, 40), ...(plan.errores.length ? { errores: plan.errores.slice(0, 50) } : {}) },
            })
            const lines = reviewChangeLines(plan.reviews)
            if (lines.length) await notifyOwner(client, env, {
                title: `Revisión manual · ${r.revisados} anuncios`,
                body: [...lines.slice(0, 4), ...(lines.length > 4 ? [`… y ${lines.length - 4} más`] : [])].join("\n"),
                url: "/?tab=claude", tag: "revision-manual",
            })
            return {
                result: { content: [{ type: "text", text: manualReviewText(plan) }] },
                resumen: `${r.revisados} revisados · ${r.activos} activos · ${r.retirados} retirados · ${r.cambios_precio} cambios de precio${r.errores ? ` · ${r.errores} errores` : ""}`,
            }
        }),
    )

    server.registerTool(
        "marcar_anuncio",
        {
            title: "Marcar anuncio comprobado",
            description:
                "Guarda lo que has visto al abrir un anuncio con el navegador: 'activo' (sigue publicado; pasa el precio que ves) o 'retirado' " +
                "(la página dice que ya no está, redirige al buscador o da 404). Igual que la revisión automática: retirado dos veces seguidas → el coche " +
                "pasa a 'retirado' (Vendido / retirado) con una nota y la fecha; si el precio ha bajado, se recalculan el coste y el beneficio. Si no has podido verlo (captcha), no lo marques.",
            inputSchema: {
                id: z.string().uuid().describe("id del coche (de revisar_anuncios_pendientes)"),
                estado: z.enum(["activo", "retirado"]).describe("Lo que has visto"),
                precio: z.number().positive().optional().describe("Precio que muestra el anuncio ahora, en euros (si está activo)"),
                nota: z.string().trim().max(300).optional().describe("Detalle opcional, p. ej. 'redirige al buscador' o 'reservado'"),
            },
        },
        async ({ id, estado, precio, nota }) => logged(client, "marcar_anuncio", async () => {
            const [{ data: car, error }, settings] = await Promise.all([client.from(CARS_TABLE).select(CAR_WORK_SELECT).eq("id", id).maybeSingle(), costSettings(client)])
            if (error) throw new Error(error.message)
            if (!car) return { result: errorResult(`No existe ningún coche de Claude con id ${id}.`), carId: id }
            const review = planReview(car as CarRow, {
                resultado: estado, precio: estado === "activo" ? precio ?? null : null, http_status: null,
                motivo: `comprobado por Claude con el navegador${nota ? `: ${nota}` : ""}`,
            }, settings, new Date(), "claude")
            await saveReviews(client, [review])
            await notifyAlerts(client, env, [review])
            return {
                result: { content: [{ type: "text", text: `${review.nombre}: ${estado}. ${review.cambios.join("; ")}.` }] },
                carId: id,
                resumen: `${review.nombre}: ${estado}${precio ? ` · ${eur(precio)}` : ""}${review.patch.estado === "retirado" ? " → vendido / retirado" : ""}`,
            }
        }),
    )

    server.registerTool(
        "recalcular_venta",
        {
            title: "Recalcular precio de venta en España",
            description:
                "Recalcula el precio de venta en España con anuncios comparables de Wallapop y AutoScout24.es, y coches.net cuando es un solo coche (mismo modelo, combustible, carrocería y acabado; " +
                "año, km y potencia parecidos), descuenta la negociación y actualiza el beneficio. Con id: ese coche, tarda unos 20 s y devuelve el resumen. " +
                "Con todos=true: mete en la cola todos los coches activos (se procesan de uno en uno). El recálculo nunca es automático: usa esta herramienta SOLO si el usuario lo pide expresamente. " +
                "Si el usuario puso el precio a mano, no se cambia: queda una propuesta para que la revise en la app.",
            inputSchema: {
                id: z.string().uuid().optional().describe("id del coche (lo devuelven guardar_coche y listar_coches)"),
                todos: z.boolean().optional().describe("true = todos los coches activos a la cola"),
                solo_nuevos: z.boolean().optional().describe("Con todos=true: solo los coches que aún no tienen precio con comparables"),
                analizar_fotos: z.boolean().optional().describe("Con id: analizar también las fotos con IA (equipamiento visible, color, daños). Si no se pasa, se usa el ajuste general de la app (apagado por defecto). Tiene un tope de gasto al mes"),
                reanalizar_fotos: z.boolean().optional().describe("Con id: volver a analizar las fotos aunque ya estén analizadas (lo analizado se guarda y no se repite salvo esto). Solo si el usuario lo pide"),
            },
        },
        async ({ id, todos, solo_nuevos, analizar_fotos, reanalizar_fotos }) => logged(client, "recalcular_venta", async () => {
            if (todos) {
                const { total: n } = await startRecalcAll(client, solo_nuevos === true)
                return { result: { content: [{ type: "text", text: `${n} coche(s) en la cola (los que ya estaban no se repiten). Se recalculan de uno en uno, ~1 por minuto; el progreso se ve en la app.` }] }, resumen: `${n} en cola` }
            }
            if (!id) return { result: errorResult("Indica el id del coche o todos=true.") }
            const out = await recalcNow(client, env, id, "mcp", analizar_fotos, reanalizar_fotos)
            if (!out.ok) return { result: errorResult(out.resumen), carId: id }
            const { data } = await client.from(CARS_TABLE).select("*").eq("id", id).maybeSingle()
            const c = data as ClaudeCar | null
            const lines = [out.resumen]
            if (c) {
                if (c.n_comparables) lines.push(`Comparables: ${c.n_comparables} · p25 ${eur(c.comparables_p25)} · mediana ${eur(c.comparables_mediana)} · p75 ${eur(c.comparables_p75)}${c.dias_publicado_mediana != null ? ` · días publicado (mediana) ${c.dias_publicado_mediana}${c.dias_publicado_n != null ? ` en ${c.dias_publicado_n} anuncios de Wallapop` : ""}` : ""}${c.portales_faltan?.length ? ` · ⚠️ incompleto: faltó ${c.portales_faltan.join(" y ")}` : ""}`)
                lines.push(`Clasificado como ${c.carroceria ? BODY_LABELS[c.carroceria as keyof typeof BODY_LABELS] ?? c.carroceria : "¿?"}, acabado ${c.acabado ?? "¿?"} (si no es correcto, corrígelo con actualizar_coche y vuelve a recalcular)`)
                lines.push(...equipmentLines(c))
                if (c.avisos_recalculo) lines.push(`⚠️ ${c.avisos_recalculo}`)
                lines.push(`Coste en España ${eur(c.coste_total_espana)} · beneficio ${eur(c.beneficio)}`)
            }
            return { result: { content: [{ type: "text", text: lines.join("\n") }] }, carId: id, resumen: out.resumen }
        }),
    )

    server.registerTool(
        "borrar_coche",
        {
            title: "Borrar coche",
            description: "Borra definitivamente un coche de 'Guardados por Claude' (con sus fotos y su historial de contactos), por su id. Para apartarlo sin borrarlo, usa actualizar_coche con estado 'descartado'.",
            inputSchema: { id: z.string().uuid().describe("id del coche") },
            annotations: { destructiveHint: true },
        },
        async ({ id }) => logged(client, "borrar_coche", async () => {
            const { data, error } = await client.from(CARS_TABLE).delete().eq("id", id).select("*").maybeSingle()
            if (error) throw new Error(error.message)
            if (!data) return { result: errorResult(`No existe ningún coche de Claude con id ${id}.`), carId: id }
            const car = data as ClaudeCar
            // Si se movió a "mis coches", sus fotos siguen en uso allí
            if (!car.movido_a) await pruneCarFolder(client, env.SUPABASE_URL, id, []).catch(e => console.error("No se pudieron borrar las fotos:", e))
            return { result: { content: [{ type: "text", text: `Borrado: ${carName(car)}\n${car.url}` }] }, carId: id, resumen: `Borrado: ${carName(car)}` }
        }),
    )

    return server
}

/** Una petición MCP (Streamable HTTP, sin sesión: cada petición es independiente) */
export async function handleMcp(request: Request, env: Env): Promise<Response> {
    const server = buildServer(env)
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    await server.connect(transport)
    try {
        return await transport.handleRequest(request)
    } finally {
        // En modo JSON la respuesta ya está completa al volver de handleRequest
        void server.close()
    }
}
