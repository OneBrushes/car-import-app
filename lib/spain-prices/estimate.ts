// Precio de venta en España a partir de comparables: filtrar como con como, estadísticas y precio estimado.
import { BODY_LABELS, sameTrim, type BodyType, type Classification, type Fuel } from "./classify"
import type { SpainListing } from "./sources"
import {
  comparableAdjustment, DEFAULT_EQUIPMENT_OPTIONS, EXTRA_BY_ID, EXTRA_IDS, hasKnownExpensive, isProbablyAbsent, mostlyUnknown, sameExpensiveEquipment,
  type ComparableEquipment, type EquipmentOptions, type EquipmentTarget, type ExtraId,
} from "./equipment"

export interface Target {
  carroceria: BodyType | null
  acabado: string | null
  cv: number | null
  anio: number | null
  km: number | null
  combustible?: Fuel | null
  mhev?: boolean
  /** Cambio del coche (automático incluye DSG / doble embrague). null = no se sabe: no se filtra por cambio */
  cambio?: "automatico" | "manual" | null
  /** Equipamiento del coche alemán (con precios de los extras y coeficiente de antigüedad). null = no interviene */
  equipo?: EquipmentTarget | null
}

export interface Comparable extends SpainListing {
  carroceria: BodyType | null
  acabado: string | null
  accidentado: boolean
  renting: boolean
  clasificacion_fuente: Classification["fuente"]
  /** El anuncio es de otro modelo (p. ej. un CLA o un Clase E al buscar un Clase C) */
  otro_modelo?: boolean
  combustible?: Fuel | null
  /** Motor microhíbrido (48 V): suele ser otra generación del mismo modelo */
  mhev?: boolean
  /** Cambio normalizado (del portal o, si no lo da, del texto). null = no se sabe */
  cambio?: "automatico" | "manual" | null
  /** Distorsiona el precio (volante a la derecha / Reino Unido, coche modificado): por qué. null = sirve */
  distorsion?: string | null
  /** Equipamiento leído del anuncio (título, descripción y, si se ha abierto la ficha, su lista) */
  equipamiento?: ComparableEquipment | null
}

export interface Decision {
  usado: boolean; motivo: string | null; peso: number
  /** Ajuste por equipamiento (€) y por extra; el precio con el que cuenta es precio + ajuste */
  ajuste?: number
  ajustes?: Partial<Record<ExtraId, number>>
  /** Mismo equipamiento que el coche en los extras caros */
  mismo_equipamiento?: boolean
}

/** Lo que se ha hecho con el equipamiento en este cálculo (se guarda en el coche y lo devuelve el MCP) */
export interface EquipmentSummary {
  /** A = solo los de mismo equipamiento · B = todos, ajustados · C = como B pero con año y km ampliados · null = sin datos del coche */
  nivel: "A" | "B" | "C" | null
  n: number
  n_mismo_equipamiento: number
  coef: number
  factor: number
  /**
   * Por extra: con / sin (seguro), probable = «probablemente no lo tiene» (su descripción enumera mucho equipamiento y no lo
   * nombra; ajuste al 50 %), por_foto = cuántos de los con / sin salen del análisis de fotos
   */
  por_extra: {
    id: ExtraId; coche: boolean | null; con: number; sin: number; probable: number; por_foto: number; desconocido: number
    ajuste_unitario: number; ajuste_probable: number; ajuste_total: number
  }[]
  excluidos: { anuncio: string; url: string; ajuste: number; pct: number }[]
  pesan_menos: number
  ajuste_medio: number
  ajuste_medio_pct: number | null
  /** La subida por el peso que dan las fotos se ha limitado al 1 % (por qué) */
  aviso_peso_fotos?: string
  linea: string
}

export interface EstimateOptions {
  /** Descuento de negociación sobre el precio pedido (0.05 = 5 %) */
  negociacion: number
  /** Días a partir de los cuales un anuncio pesa menos (suelen estar caros) */
  diasViejo: number
  pesoViejo: number
  /** La IA no estaba disponible: la confianza no pasa de media */
  sinIA?: boolean
  /** Ajustes del equipamiento (factor 0,6, límite 8 %…) */
  equipo?: EquipmentOptions
  /** Dónde busca en Wallapop: toda España (por defecto) o solo Cataluña */
  wallapopAmbito?: WallapopAmbito
}
export type WallapopAmbito = "espana" | "cataluna"
export const DEFAULT_OPTIONS: EstimateOptions = { negociacion: 0.05, diasViejo: 60, pesoViejo: 0.5, equipo: DEFAULT_EQUIPMENT_OPTIONS, wallapopAmbito: "espana" }

export type Confidence = "alta" | "media" | "baja"

export interface EstimateResult {
  precio: number | null
  /** Antes del descuento de negociación */
  precio_pedido: number | null
  confianza: Confidence
  n: number
  p25: number | null
  mediana: number | null
  p75: number | null
  /**
   * Días publicado (mediana) de los anuncios activos de Wallapop parecidos (los únicos con fecha fiable). No es «tiempo de
   * venta»: son anuncios que siguen sin venderse
   */
  dias_mediana: number | null
  /** Cuántos anuncios entran en dias_mediana */
  dias_n: number
  /** Se ha ampliado la tolerancia de km (±25 %) por falta de anuncios */
  km_ampliado: boolean
  /** € por km (negativo: cada km más baja el precio) */
  euros_km: number | null
  /**
   * 1 = mismo acabado (año ±1, km ±35.000) · 2 = mismo acabado o sin indicar (año ±1, km ±35.000)
   * 3 = mismo acabado o sin indicar (año ±2, km ±50.000) · 4 = cualquier acabado (año ±2, km ±50.000)
   */
  nivel: 1 | 2 | 3 | 4
  facilidad_venta: number | null
  /** Por qué esa facilidad */
  facilidad_motivo: string
  /** La facilidad sale de pocos datos (menos de 3 anuncios de Wallapop con fecha): no pisa la de Claude ni la manual */
  facilidad_estimada?: boolean
  /** Particulares y profesionales por separado, y de quién sale el precio */
  vendedores?: SellerSummary
  /** Cuántos anuncios se han quitado por duplicados y por cada motivo de exclusión (para el resumen) */
  descartes?: { duplicados: number; excluidos: Record<string, number> }
  resumen: string
  decisiones: Map<string, Decision>
  equipamiento: EquipmentSummary | null
}

/** Lo más que puede subir la venta por el cambio de peso de los comparables gracias a las fotos (1 %) */
export const MAX_SUBIDA_PESO_FOTOS = 0.01

const key = (c: SpainListing) => `${c.fuente}:${c.anuncio_id}`
const eur = (n: number | null) => (n == null ? "—" : `${Math.round(n).toLocaleString("es-ES", { useGrouping: true })} €`)

/** Percentil ponderado (p entre 0 y 1) */
export function weightedPercentile(values: { v: number; w: number }[], p: number): number | null {
  const s = values.filter(x => x.w > 0).sort((a, b) => a.v - b.v)
  if (!s.length) return null
  const total = s.reduce((n, x) => n + x.w, 0)
  let acc = 0
  for (let i = 0; i < s.length; i++) {
    acc += s[i].w
    if (acc / total >= p - 1e-9) {
      // interpolación con el siguiente si cae justo en el borde (mediana de un número par de valores iguales en peso)
      if (Math.abs(acc / total - p) < 1e-9 && i + 1 < s.length) return (s[i].v + s[i + 1].v) / 2
      return s[i].v
    }
  }
  return s[s.length - 1].v
}

/** Recta precio = a + b·km (mínimos cuadrados ponderados). null si hay pocos datos o poca dispersión de km */
export function kmSlope(points: { km: number; precio: number; w: number }[]): number | null {
  const pts = points.filter(p => p.w > 0)
  if (pts.length < 4) return null
  const W = pts.reduce((n, p) => n + p.w, 0)
  const mx = pts.reduce((n, p) => n + p.w * p.km, 0) / W
  const my = pts.reduce((n, p) => n + p.w * p.precio, 0) / W
  const sxx = pts.reduce((n, p) => n + p.w * (p.km - mx) ** 2, 0)
  if (Math.sqrt(sxx / W) < 10000) return null // todos con km parecidos: la recta no dice nada
  const b = pts.reduce((n, p) => n + p.w * (p.km - mx) * (p.precio - my), 0) / sxx
  // Límites razonables: entre 0 y −0,25 €/km (si sale positiva o disparada, no se usa)
  return b > 0 ? 0 : Math.max(b, -0.25)
}

/** Facilidad de venta por la mediana de días publicados */
export function facilidadPorDias(dias: number | null): number | null {
  if (dias == null) return null
  return dias <= 15 ? 1 : dias <= 30 ? 2 : dias <= 60 ? 3 : dias <= 120 ? 4 : 5
}

/** Con menos anuncios con fecha fiable la facilidad es solo una estimación */
export const MIN_FECHAS_FACILIDAD = 3
/** Con menos anuncios con fecha fiable, nunca «fácil» (1): como mucho 2 */
export const MIN_FECHAS_FACIL = 5
/** Sin fechas: con al menos tantos coches parecidos a la venta hay mercado (3, normal); con menos, mercado pequeño (4) */
export const MIN_PARECIDOS_MERCADO = 3

/**
 * Facilidad de venta con los días publicados de los anuncios con fecha fiable (Wallapop).
 * - 3 o más con fecha: la mediana de días (fiable).
 * - 1 o 2 con fecha: estimada con su mediana, pero nunca 1 ni 5 (entre 2 y 4).
 * - Ninguno: estimada por cuántos coches parecidos hay a la venta en España (3 si hay mercado, 4 si casi no hay).
 * Las estimadas llevan estimada = true: no pisan una facilidad de Claude o puesta a mano (lib/spain-prices/apply.ts).
 */
export function facilidadVenta(dias: number | null, n: number, parecidos = 0): { facilidad: number; motivo: string; estimada: boolean } {
  if (dias != null && n >= MIN_FECHAS_FACILIDAD) {
    let f = facilidadPorDias(dias)!
    if (f === 1 && n < MIN_FECHAS_FACIL) f = 2
    return { facilidad: f, estimada: false, motivo: `Días publicado (mediana): ${dias} días en ${n} anuncios activos de Wallapop parecidos` }
  }
  if (dias != null && n > 0) {
    const f = Math.min(4, Math.max(2, facilidadPorDias(dias)!))
    return { facilidad: f, estimada: true, motivo: `Estimada con pocos datos: ${dias} días publicado (mediana) en ${n} anuncio(s) de Wallapop parecidos (con ${MIN_FECHAS_FACILIDAD} o más sería fiable)` }
  }
  const hay = parecidos >= MIN_PARECIDOS_MERCADO
  return {
    facilidad: hay ? 3 : 4, estimada: true,
    motivo: `Estimada con pocos datos: sin fechas de Wallapop; ${parecidos} anuncio(s) parecido(s) a la venta en España (${hay ? "hay mercado" : "mercado pequeño"})`,
  }
}

function sameBody(t: Target, c: Comparable) {
  return !!t.carroceria && c.carroceria === t.carroceria
}
/** exact: solo el mismo acabado · unknown: también los que no indican acabado (nunca los que dicen otro distinto) */
function trimMatches(t: Target, c: Comparable, mode: "exact" | "unknown" | "any") {
  if (mode === "any") return true
  const base = (x: string | null) => x == null || x === "base"
  if (base(t.acabado)) return base(c.acabado)
  return sameTrim(t.acabado, c.acabado) || (mode === "unknown" && c.acabado == null)
}

/** A partir de aquí la tolerancia de km es relativa (un coche de 228.000 km no vale lo mismo que uno de 180.000) */
export const HIGH_KM = 150000
export const HIGH_KM_TOLERANCE = 0.2

/** Si con ±20 % salen menos de MIN_ANTES_DE_AMPLIAR comparables, se amplía a ±25 % (coches de más de 150.000 km) */
export const HIGH_KM_TOLERANCE_WIDE = 0.25
export const MIN_ANTES_DE_AMPLIAR = 5

/** Tolerancia de km: la del nivel (±35.000 / ±50.000) y, con más de 150.000 km, ±20 % (o ±25 % ampliada) de los km del coche */
export function kmTolerance(targetKm: number | null | undefined, levelKm: number, highPct = HIGH_KM_TOLERANCE): number {
  return targetKm != null && targetKm > HIGH_KM ? Math.round(targetKm * highPct) : levelKm
}

/**
 * Motivo de descarte agrupado para el resumen: «otro año (2015)» → «otro año»; «distorsiona el precio: volante a la derecha / …
 * («rhd»)» → «volante a la derecha»; «profesional: con 5 particulares…» → «profesional»
 */
export function motivoCategoria(motivo: string | null | undefined): string {
  let m = (motivo ?? "no pasa los filtros").replace(/^distorsiona el precio: /, "")
  m = m.split(/ \(|:| \/ /)[0].trim()
  return m || "no pasa los filtros"
}

/** Con al menos tantos particulares, el precio sale solo de ellos (vendemos como particular) */
export const MIN_PARTICULARES = 4

export interface SellerStats { n: number; p25: number | null; mediana: number | null }
/** Precio por tipo de vendedor: de quién sale el precio y las estadísticas de cada grupo (para comparar) */
export interface SellerSummary {
  base: "particulares" | "todos"
  particulares: SellerStats | null
  profesionales: SellerStats | null
  /** Comparables cuyo vendedor no se sabe (no cuentan en ningún grupo) */
  sin_saber: number
}

/** Por debajo de esto un anuncio es de relleno (cuota, entrada, «consultar») o no es un coche para comparar */
export const MIN_PRECIO_COMPARABLE = 3000
/** Duplicados: km ±1.000 (mismo portal y entre portales) y precio ±5 % entre portales */
export const DUP_KM = 1000
export const DUP_PRECIO_PCT = 0.05
/** Con los mismos km exactos, el precio puede separarse hasta un 20 % (financiado / contado) y sigue siendo el mismo coche */
export const DUP_PRECIO_KM_EXACTOS = 0.2
/** Fuera de comparación los precios por debajo del 60 % o por encima del 160 % de la mediana */
export const PRECIO_MIN_MEDIANA = 0.6
export const PRECIO_MAX_MEDIANA = 1.6

export const SOURCE_LABEL: Record<SpainListing["fuente"], string> = { wallapop: "Wallapop", autoscout24: "AutoScout24", cochesnet: "coches.net" }

const normTitle = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim()

/**
 * ¿Son el mismo coche? Mismo portal (las cadenas lo publican en cada sucursal con otro id): mismo precio y año, km ±1.000.
 * Entre portales: mismo año, km ±1.000 y precio ±5 %. Sin km solo se junta lo idéntico del mismo portal (precio y título).
 */
export function sameCar(a: SpainListing, b: SpainListing): boolean {
  if (a.anio !== b.anio) return false
  if (a.km == null || b.km == null) {
    return a.km == null && b.km == null && a.fuente === b.fuente && a.precio === b.precio && normTitle(a.titulo) === normTitle(b.titulo)
  }
  // Entre portales, mismos km exactos (y año): el mismo coche aunque uno tenga el precio financiado y otro el de contado (±20 %)
  if (a.fuente !== b.fuente && a.km === b.km && a.km > 0) return Math.abs(a.precio - b.precio) <= Math.max(a.precio, b.precio) * DUP_PRECIO_KM_EXACTOS
  if (Math.abs(a.km - b.km) > DUP_KM) return false
  if (a.fuente === b.fuente) return a.precio === b.precio
  return Math.abs(a.precio - b.precio) <= Math.max(a.precio, b.precio) * DUP_PRECIO_PCT
}

/**
 * Duplicados: de cada grupo de anuncios del mismo coche se queda el más reciente (menos días publicado; sin fecha, detrás).
 * Devuelve cada duplicado con el anuncio que se queda.
 */
export function dedupe<T extends SpainListing>(list: T[]): Map<T, T> {
  const age = (c: T) => c.dias_publicado ?? Number.POSITIVE_INFINITY
  const ordered = list.map((c, i) => ({ c, i })).sort((x, y) => age(x.c) - age(y.c) || x.i - y.i).map(x => x.c)
  const kept: T[] = []
  const dups = new Map<T, T>()
  for (const c of ordered) {
    const orig = kept.find(k => sameCar(k, c))
    if (orig) dups.set(c, orig)
    else kept.push(c)
  }
  return dups
}

export function estimate(target: Target, comparables: Comparable[], opts: EstimateOptions = DEFAULT_OPTIONS): EstimateResult {
  const decisions = new Map<string, Decision>()
  const reject = (c: Comparable, motivo: string) => decisions.set(key(c), { usado: false, motivo, peso: 0 })

  // 1) Descartes fijos: accidentados / piezas / averiados, renting, precio de relleno y, al final, duplicados
  const candidatos: Comparable[] = []
  for (const c of comparables) {
    if (c.otro_modelo) { reject(c, "otro modelo"); continue }
    if (target.combustible && c.combustible && c.combustible !== target.combustible) { reject(c, `otro combustible (${c.combustible})`); continue }
    // Cambio: solo si se saben los dos (un anuncio que no lo dice no se descarta)
    if (target.cambio && c.cambio && c.cambio !== target.cambio) { reject(c, `otro cambio (${c.cambio})`); continue }
    if (c.distorsion) { reject(c, `distorsiona el precio: ${c.distorsion}`); continue }
    if (c.accidentado) { reject(c, "accidentado / piezas / averiado"); continue }
    if (c.renting) { reject(c, "renting o precio por cuota"); continue }
    if (c.precio < MIN_PRECIO_COMPARABLE) { reject(c, `precio de relleno (menos de ${eur(MIN_PRECIO_COMPARABLE)})`); continue }
    candidatos.push(c)
  }
  // Duplicados: de cada coche se queda el anuncio más reciente; los demás se descartan diciendo con cuál coinciden
  const duplicados = dedupe(candidatos)
  for (const [c, orig] of duplicados) {
    reject(c, `duplicado de ${SOURCE_LABEL[orig.fuente]} ${eur(orig.precio)}${orig.km != null ? `, ${orig.km.toLocaleString("es-ES")} km` : ""} (${orig.url})`)
  }
  const clean = candidatos.filter(c => !duplicados.has(c))

  // 2) Filtros como con como, ampliando si hacen falta más
  // Potencia: ±5 CV en los niveles estrictos (un cambio de pocos CV suele ser otra generación, p. ej. C 220 d de 194 a 200 CV)
  // y ±10 CV al ampliar
  const pass = (c: Comparable, years: number, kms: number, trim: "exact" | "unknown" | "any", cvTol = 10, highPct = HIGH_KM_TOLERANCE): string | null => {
    if (trim !== "any" && target.mhev === false && c.mhev) return "motor mild hybrid (otra generación)"
    if (!sameBody(target, c)) return `otra carrocería (${c.carroceria ? BODY_LABELS[c.carroceria] : "desconocida"})`
    if (!trimMatches(target, c, trim)) return `otro acabado (${c.acabado ?? "sin indicar"})`
    if (target.cv && c.cv && Math.abs(c.cv - target.cv) > cvTol) return `otra potencia (${c.cv} CV)`
    if (target.anio && c.anio && Math.abs(c.anio - target.anio) > years) return `otro año (${c.anio})`
    const kmTol = kmTolerance(target.km, kms, highPct)
    if (target.km != null && c.km == null && target.km > HIGH_KM) return "no dice los km (coche con muchos km: hacen falta)"
    if (target.km != null && c.km != null && Math.abs(c.km - target.km) > kmTol) return `km muy distintos (${c.km.toLocaleString("es-ES")})`
    return null
  }
  const levels: [1 | 2 | 3 | 4, number, number, "exact" | "unknown" | "any", number][] = [
    [1, 1, 35000, "exact", 5], [2, 1, 35000, "unknown", 5], [3, 2, 50000, "unknown", 10], [4, 2, 50000, "any", 10],
  ]
  // Equipamiento: solo interviene si sabemos algo del coche alemán en los extras caros (si no, todo como antes)
  const eqOpts = opts.equipo ?? DEFAULT_EQUIPMENT_OPTIONS
  const equipo = target.equipo && hasKnownExpensive(target.equipo, eqOpts.umbralCaro) ? target.equipo : null
  const adj = new Map<string, { total: number; porExtra: Partial<Record<ExtraId, number>> }>()
  const adjOf = (c: Comparable) => {
    if (!equipo) return { total: 0, porExtra: {} }
    let a = adj.get(key(c))
    if (!a) { a = comparableAdjustment(equipo, c.equipamiento, eqOpts); adj.set(key(c), a) }
    return a
  }
  const same = (c: Comparable) => !!equipo && sameExpensiveEquipment(equipo, c.equipamiento, eqOpts.umbralCaro)

  type Pick = { chosen: Comparable[]; nivel: 1 | 2 | 3 | 4; eqNivel: "A" | "B" | "C" | null; reasons: Map<string, string>; excluidos: Comparable[] }
  /** minStop: con cuántos comparables se deja de ampliar el nivel (4; 5 en la pasada a ±25 %) */
  const pickLevels = (highPct: number, minStop = 4): Pick => {
  let chosen: Comparable[] = []
  let nivel: 1 | 2 | 3 | 4 = 1
  let eqNivel: "A" | "B" | "C" | null = null
  let reasons = new Map<string, string>()
  let excluidos: Comparable[] = []
  for (const [lvl, years, kms, trim, cvTol] of levels) {
    reasons = new Map()
    const ok = clean.filter(c => { const r = pass(c, years, kms, trim, cvTol, highPct); if (r) reasons.set(key(c), r); return !r })
    // Precios por debajo del 60 % de la mediana (error o trampa) o por encima del 160 % (otro coche, error o pedir por pedir)
    const med = weightedPercentile(ok.map(c => ({ v: c.precio, w: 1 })), 0.5)
    const final = med ? ok.filter(c => {
      if (c.precio < med * PRECIO_MIN_MEDIANA) { reasons.set(key(c), "precio por debajo del 60 % de la mediana"); return false }
      if (c.precio > med * PRECIO_MAX_MEDIANA) { reasons.set(key(c), "precio por encima del 160 % de la mediana"); return false }
      return true
    }) : ok
    nivel = lvl
    if (!equipo) {
      chosen = final
      if (final.length >= minStop) break
      continue
    }
    // Nivel A: bastantes con el mismo equipamiento (en los extras caros que conocemos del coche): solo esos, sin ajustes
    const mismos = final.filter(same)
    if (mismos.length >= eqOpts.minNivelA) {
      for (const c of final) if (!mismos.includes(c)) reasons.set(key(c), "otro equipamiento (hay bastantes con el mismo)")
      chosen = mismos; eqNivel = "A"; excluidos = []
      break
    }
    // Nivel B (C si ya se han ampliado año y km): todos, con el precio ajustado; fuera los que necesitan un ajuste muy grande
    excluidos = final.filter(c => Math.abs(adjOf(c).total) > c.precio * eqOpts.limiteAjuste)
    for (const c of excluidos) {
      const a = adjOf(c).total
      reasons.set(key(c), `ajuste por equipamiento demasiado grande (${a > 0 ? "+" : "−"}${eur(Math.abs(a))}, ${Math.round((Math.abs(a) / c.precio) * 100)} % del precio)`)
    }
    chosen = final.filter(c => !excluidos.includes(c))
    eqNivel = lvl <= 2 ? "B" : "C"
    if (chosen.length >= minStop) break
  }
  return { chosen, nivel, eqNivel, reasons, excluidos }
  }
  // Con ±20 % de km (coches de más de 150.000 km) salen pocos: se amplía a ±25 % y se dice en el resumen
  let picked = pickLevels(HIGH_KM_TOLERANCE)
  let km_ampliado = false
  if (picked.chosen.length < MIN_ANTES_DE_AMPLIAR && target.km != null && target.km > HIGH_KM) {
    const wide = pickLevels(HIGH_KM_TOLERANCE_WIDE, MIN_ANTES_DE_AMPLIAR)
    if (wide.chosen.length > picked.chosen.length) { picked = wide; km_ampliado = true }
  }
  const { chosen: elegidos, nivel, eqNivel, reasons, excluidos } = picked
  const highPct = km_ampliado ? HIGH_KM_TOLERANCE_WIDE : HIGH_KM_TOLERANCE
  for (const c of clean) if (!elegidos.includes(c)) reject(c, reasons.get(key(c)) ?? "no pasa los filtros")

  // Vendemos como particular: con bastantes particulares, el precio sale solo de ellos (los profesionales quedan para comparar)
  const particulares = elegidos.filter(c => c.profesional === false)
  const profesionales = elegidos.filter(c => c.profesional === true)
  const usaParticulares = particulares.length >= MIN_PARTICULARES
  const chosen = usaParticulares ? particulares : elegidos
  for (const c of elegidos) {
    if (!chosen.includes(c)) reject(c, `${c.profesional ? "profesional" : "vendedor sin identificar"}: con ${particulares.length} particulares el precio sale solo de ellos`)
  }

  // 3) Pesos: los anuncios que llevan mucho tiempo publicados suelen estar caros; los de equipamiento casi desconocido, también menos
  const lessKnown = (c: Comparable) => !!equipo && eqNivel !== "A" && mostlyUnknown(equipo.precios, c.equipamiento, eqOpts.umbralCaro)
  const weight = (c: Comparable) => (c.dias_publicado != null && c.dias_publicado > opts.diasViejo ? opts.pesoViejo : 1) * (lessKnown(c) ? eqOpts.pesoDesconocidos : 1)
  const ajuste = (c: Comparable) => (eqNivel === "A" ? 0 : adjOf(c).total)
  const price = (c: Comparable) => c.precio + ajuste(c)
  for (const c of chosen) {
    const a = eqNivel === "A" ? { total: 0, porExtra: {} } : adjOf(c)
    decisions.set(key(c), { usado: true, motivo: null, peso: weight(c), ...(equipo ? { ajuste: a.total, ajustes: a.porExtra, mismo_equipamiento: same(c) } : {}) })
  }
  for (const c of excluidos) { const d = decisions.get(key(c)); if (d) decisions.set(key(c), { ...d, ajuste: adjOf(c).total, ajustes: adjOf(c).porExtra }) }

  // p25 y mediana de particulares y de profesionales por separado (con los mismos pesos y ajustes que el precio)
  const grupo = (list: Comparable[]): SellerStats | null => {
    if (!list.length) return null
    const vals = list.map(c => ({ v: price(c), w: weight(c) }))
    const r = (v: number | null) => (v != null ? Math.round(v) : null)
    return { n: list.length, p25: r(weightedPercentile(vals, 0.25)), mediana: r(weightedPercentile(vals, 0.5)) }
  }
  const vendedores: SellerSummary = {
    base: usaParticulares ? "particulares" : "todos",
    particulares: grupo(particulares), profesionales: grupo(profesionales),
    sin_saber: elegidos.length - particulares.length - profesionales.length,
  }

  // Días publicado: solo anuncios con fecha fiable (Wallapop), de los parecidos al coche (los que pasan el nivel más amplio
  // de año, km y potencia), no solo los elegidos para el precio: así hay más datos
  const conFecha = clean.filter(c => c.fecha_fiable && c.dias_publicado != null && !pass(c, 2, 50000, "any", 10, highPct))
  const dias_mediana = weightedPercentile(conFecha.map(c => ({ v: c.dias_publicado!, w: 1 })), 0.5)
  const dias_n = conFecha.length
  // Sin bastantes fechas, la facilidad se estima por cuántos coches parecidos hay a la venta (todos los portales, sin duplicados)
  const parecidos = clean.filter(c => !pass(c, 2, 50000, "any", 10, highPct)).length

  // 4) Precio: entre el p25 y la mediana, ajustado por los km del coche con la recta, y menos la negociación
  const priceWith = (w: (c: Comparable) => number) => {
    const vals = chosen.map(c => ({ v: price(c), w: w(c) }))
    const p25 = weightedPercentile(vals, 0.25)
    const mediana = weightedPercentile(vals, 0.5)
    const p75 = weightedPercentile(vals, 0.75)
    const slope = kmSlope(chosen.filter(c => c.km != null).map(c => ({ km: c.km!, precio: price(c), w: w(c) })))
    let pedido: number | null = null
    if (p25 != null && mediana != null) {
      pedido = (p25 + mediana) / 2
      const withKm = chosen.filter(c => c.km != null)
      if (slope != null && target.km != null && withKm.length) {
        const W = withKm.reduce((n, c) => n + w(c), 0)
        const kmMedio = withKm.reduce((n, c) => n + w(c) * c.km!, 0) / W
        pedido += slope * (target.km - kmMedio)
      }
      // El ajuste por km no puede sacar el precio de lo razonable: entre el 90 % del p25 y el p75
      if (p75 != null) pedido = Math.min(Math.max(pedido, p25 * 0.9), p75)
    }
    const precio = pedido != null ? Math.round((pedido * (1 - opts.negociacion)) / 100) * 100 : null
    return { p25, mediana, p75, slope, pedido, precio }
  }
  const calc = priceWith(weight)
  const { p25, mediana, p75, slope } = calc
  let { pedido, precio } = calc

  // Lo visto en las fotos puede dar peso entero a un comparable que pesaba la mitad (ya se sabe su equipamiento). Eso solo
  // puede subir la venta hasta un 1 %: si la sube más, se limita y se avisa
  let avisoPesoFotos: string | null = null
  if (equipo && eqNivel !== "A" && precio != null) {
    const sinFotos = (c: Comparable) => {
      const ids = c.equipamiento?.por_foto ?? []
      if (!ids.length) return c.equipamiento
      return { ...c.equipamiento, ...Object.fromEntries(ids.map(id => [id, null])) }
    }
    const changed = chosen.filter(c => c.equipamiento?.por_foto?.length && !mostlyUnknown(equipo.precios, c.equipamiento, eqOpts.umbralCaro) && mostlyUnknown(equipo.precios, sinFotos(c), eqOpts.umbralCaro))
    if (changed.length) {
      const base = priceWith(c => (changed.includes(c) ? weight(c) * eqOpts.pesoDesconocidos : weight(c)))
      const techo = base.precio != null ? Math.floor((base.precio * (1 + MAX_SUBIDA_PESO_FOTOS)) / 100) * 100 : null
      if (base.precio != null && techo != null && precio > techo) {
        avisoPesoFotos = `Las fotos han dado peso entero (de ${String(eqOpts.pesoDesconocidos).replace(".", ",")} a 1) a ${changed.length} comparable(s) y eso subía la venta de ${eur(base.precio)} a ${eur(precio)} (+${(((precio - base.precio) / base.precio) * 100).toFixed(1).replace(".", ",")} %); limitado al ${Math.round(MAX_SUBIDA_PESO_FOTOS * 100)} %: ${eur(techo)}`
        precio = techo
        pedido = techo / (1 - opts.negociacion)
      }
    }
  }

  // 5) Confianza
  let confianza: Confidence = chosen.length >= 8 ? "alta" : chosen.length >= 4 ? "media" : "baja"
  // Sin el acabado confirmado no puede ser «alta»; con cualquier acabado, siempre «baja»
  if ((nivel === 2 || nivel === 3) && confianza === "alta") confianza = "media"
  if (nivel === 4) confianza = "baja"
  if (opts.sinIA && confianza === "alta") confianza = "media"
  const down = (c: Confidence): Confidence => (c === "alta" ? "media" : "baja")

  // Equipamiento: un nivel menos de confianza con año y km ampliados (C) o si el ajuste medio pasa del 4 % de la venta
  let equipamiento: EquipmentSummary | null = null
  if (target.equipo) {
    const W = chosen.reduce((n, c) => n + weight(c), 0)
    const ajusteMedio = W ? chosen.reduce((n, c) => n + weight(c) * Math.abs(ajuste(c)), 0) / W : 0
    const ajusteMedioPct = precio ? ajusteMedio / precio : null
    if (eqNivel === "C") confianza = down(confianza)
    if (ajusteMedioPct != null && ajusteMedioPct > eqOpts.ajusteMedioConfianza) confianza = down(confianza)
    equipamiento = equipmentSummary(target.equipo, eqNivel, chosen, excluidos, c => decisions.get(key(c))!, same, lessKnown, ajusteMedio, ajusteMedioPct, eqOpts, !!equipo)
    if (avisoPesoFotos) equipamiento = { ...equipamiento, aviso_peso_fotos: avisoPesoFotos, linea: `${equipamiento.linea}; ⚠️ ${avisoPesoFotos}` }
  }

  const porFuente = (f: string) => chosen.filter(c => c.fuente === f).length
  const fuentes = ([["cochesnet", "coches.net"], ["wallapop", "Wallapop"], ["autoscout24", "AutoScout24"]] as const)
    .map(([f, name]) => porFuente(f) && `${name} ${porFuente(f)}`).filter(Boolean).join(", ")
  // Descartes: duplicados y, de los demás, cuántos por cada motivo
  const descartes = { duplicados: 0, excluidos: {} as Record<string, number> }
  for (const c of comparables) {
    const d = decisions.get(key(c))
    if (!d || d.usado) continue
    if (d.motivo?.startsWith("duplicado")) { descartes.duplicados++; continue }
    const cat = motivoCategoria(d.motivo)
    descartes.excluidos[cat] = (descartes.excluidos[cat] ?? 0) + 1
  }
  const nExcluidos = Object.values(descartes.excluidos).reduce((a, b) => a + b, 0)
  const quitados = [descartes.duplicados ? `${descartes.duplicados} duplicado${descartes.duplicados === 1 ? "" : "s"} quitado${descartes.duplicados === 1 ? "" : "s"}` : "",
    nExcluidos ? `${nExcluidos} excluido${nExcluidos === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ")
  const porQue = Object.entries(descartes.excluidos).sort((a, b) => b[1] - a[1]).map(([m, n]) => `${m} ${n}`).join(", ")
  const coincidencia = nivel <= 2 ? "coincidencia A (estricta)" : "coincidencia B (ampliada)"
  const diasTxt = dias_mediana != null ? ` · días publicado (mediana) ${Math.round(dias_mediana)} (${dias_n} de Wallapop)` : ""
  const st = (g: SellerStats | null) => (g ? `${g.n} (p25 ${eur(g.p25)}, mediana ${eur(g.mediana)})` : "0")
  const vendedorTxt = chosen.length
    ? `Vendedor: ${vendedores.base === "particulares" ? `el precio sale de los ${particulares.length} particulares` : `el precio sale de todos (hacen falta ${MIN_PARTICULARES} particulares para usar solo los suyos)`} · particulares ${st(vendedores.particulares)} · profesionales ${st(vendedores.profesionales)}${vendedores.sin_saber ? ` · sin saber ${vendedores.sin_saber}` : ""}`
    : ""
  // La tolerancia de km que se ha aplicado de verdad (±20 % de los km si el coche pasa de 150.000)
  const kmText = (base: number) => `km ±${kmTolerance(target.km, base, highPct).toLocaleString("es-ES")}${target.km != null && target.km > HIGH_KM ? ` (±${Math.round(highPct * 100)} %)` : ""}`
  const criterio = ["", `mismo acabado · ±5 CV, año ±1, ${kmText(35000)}`, `mismo acabado o sin indicar · ±5 CV, año ±1, ${kmText(35000)}`,
    `mismo acabado o sin indicar · ±10 CV, año ±2, ${kmText(50000)}`, `cualquier acabado · ±10 CV, año ±2, ${kmText(50000)}`][nivel]
  const comoQue = [target.carroceria ? BODY_LABELS[target.carroceria] : null, target.acabado && target.acabado !== "base" ? target.acabado : "sin acabado"].filter(Boolean).join(" ")
  const ampliado = km_ampliado ? ` · ampliado a ±${Math.round(HIGH_KM_TOLERANCE_WIDE * 100)} % km por falta de anuncios` : ""
  const cambioTxt = target.cambio ? ` · cambio ${target.cambio === "automatico" ? "automático" : "manual"}` : ""
  const origen = [fuentes, quitados].filter(Boolean).join("; ")
  const resumen = chosen.length
    ? `${chosen.length} comparables únicos${origen ? ` (${origen})` : ""} · ${coincidencia} · ${comoQue}${cambioTxt} · ${criterio}${ampliado} · p25 ${eur(p25)} · mediana ${eur(mediana)} · p75 ${eur(p75)} · venta ${eur(precio)} (−${Math.round(opts.negociacion * 100)} % negociación) · confianza ${confianza}${diasTxt}`
    : `Sin comparables (${comoQue}${quitados ? `; ${quitados}` : ""}) · confianza baja`
  const resumenFinal = [resumen, porQue ? `Excluidos: ${porQue}` : "", vendedorTxt, equipamiento?.linea ?? ""].filter(Boolean).join("\n")

  return {
    precio, precio_pedido: pedido != null ? Math.round(pedido) : null, confianza, n: chosen.length,
    p25: p25 != null ? Math.round(p25) : null, mediana: mediana != null ? Math.round(mediana) : null, p75: p75 != null ? Math.round(p75) : null,
    dias_mediana: dias_mediana != null ? Math.round(dias_mediana) : null, dias_n, km_ampliado, euros_km: slope, nivel,
    ...(() => { const f = facilidadVenta(dias_mediana != null ? Math.round(dias_mediana) : null, dias_n, parecidos); return { facilidad_venta: f.facilidad, facilidad_motivo: f.motivo, facilidad_estimada: f.estimada } })(),
    resumen: resumenFinal, decisiones: decisions, equipamiento, vendedores, descartes,
  }
}

/** Resumen del equipamiento: la línea para resumen_comparables y el detalle por extra */
function equipmentSummary(
  t: EquipmentTarget, nivel: "A" | "B" | "C" | null, chosen: Comparable[], excluidos: Comparable[], dec: (c: Comparable) => Decision,
  same: (c: Comparable) => boolean, lessKnown: (c: Comparable) => boolean, ajusteMedio: number, ajusteMedioPct: number | null,
  opts: EquipmentOptions, active: boolean,
): EquipmentSummary {
  const n = chosen.length
  const nMismo = chosen.filter(same).length
  const por_extra: EquipmentSummary["por_extra"] = []
  for (const id of EXTRA_IDS) {
    const coche = t.valores[id]
    const con = chosen.filter(c => c.equipamiento?.[id] === true).length
    const sin = chosen.filter(c => c.equipamiento?.[id] === false).length
    const probables = chosen.filter(c => isProbablyAbsent(c.equipamiento, id))
    const por_foto = chosen.filter(c => c.equipamiento?.[id] != null && c.equipamiento?.por_foto?.includes(id)).length
    if (coche == null && !con && !sin) continue
    const totals = chosen.map(c => dec(c).ajustes?.[id] ?? 0)
    por_extra.push({
      id, coche, con, sin, probable: probables.length, por_foto, desconocido: n - con - sin - probables.length,
      ajuste_unitario: chosen.filter(c => !isProbablyAbsent(c.equipamiento, id)).map(c => dec(c).ajustes?.[id] ?? 0).find(v => v !== 0) ?? 0,
      ajuste_probable: probables.map(c => dec(c).ajustes?.[id] ?? 0).find(v => v !== 0) ?? 0,
      ajuste_total: totals.reduce((a, b) => a + b, 0),
    })
  }
  const pesanMenos = chosen.filter(lessKnown).length
  const excl = excluidos.map(c => {
    const a = dec(c)?.ajuste ?? 0
    return { anuncio: c.titulo.slice(0, 80), url: c.url, ajuste: a, pct: Math.round((Math.abs(a) / c.precio) * 1000) / 10 }
  })
  const signed = (v: number) => `${v > 0 ? "+" : "−"}${eur(Math.abs(v))}`

  let linea: string
  if (!active) {
    linea = "Equipamiento: no se sabe si el coche lleva los extras caros (corrígelo en la ficha); no se ajusta"
  } else if (nivel === "A") {
    const desc = por_extra.filter(e => e.coche != null && t.precios[e.id] >= opts.umbralCaro).map(e => `${e.coche ? "con" : "sin"} ${EXTRA_BY_ID[e.id].short}`).join(", ")
    linea = `Equipamiento: ${n} comparables con el mismo equipamiento que el coche (${desc}); se usan solo esos, sin ajustes · nivel A`
  } else {
    // Extras con ajuste (seguro o probable) y, aparte, los «probablemente ausentes» aunque no se ajusten (el coche tampoco lo tiene)
    const sinAjuste = por_extra.filter(e => e.coche != null && e.probable && !e.ajuste_probable).map(e => `${EXTRA_BY_ID[e.id].short} ${e.probable}`)
    const partes = por_extra.filter(e => e.coche != null && e.ajuste_total !== 0).map(e => {
      const name = EXTRA_BY_ID[e.id].short
      const foto = e.por_foto ? ` (${e.por_foto} por foto)` : ""
      return [
        e.con && `${e.con} con ${name}${e.coche === false ? ` (${signed(e.ajuste_unitario)} cada uno)` : ""}`,
        e.sin && `${e.sin} sin ${name}${e.coche === true ? ` (${signed(e.ajuste_unitario)} cada uno)` : ""}`,
        e.probable && e.ajuste_probable && `${e.probable} con ${name} probablemente ausente (ajuste al ${Math.round(opts.factorProbable * 100)} %: ${signed(e.ajuste_probable)} cada uno)`,
        e.desconocido && `${e.desconocido} sin saber`,
      ].filter(Boolean).join(", ") + foto
    })
    linea = [
      `Equipamiento: ${n} comparables`,
      partes.length ? partes.join(" · ") : "ninguno con un extra distinto conocido (sin ajustes)",
      sinAjuste.length ? `probablemente ausentes, sin ajuste (una suposición solo puede bajar el precio, y aquí lo subiría o el coche tampoco lo tiene): ${sinAjuste.join(", ")}` : null,
      nMismo ? `${nMismo} con el mismo equipamiento` : null,
      pesanMenos ? `${pesanMenos} con el equipamiento casi desconocido (pesan ${String(opts.pesoDesconocidos).replace(".", ",")})` : null,
      excl.length ? `${excl.length} fuera por un ajuste de más del ${Math.round(opts.limiteAjuste * 100)} %` : null,
      ajusteMedioPct != null && ajusteMedioPct > opts.ajusteMedioConfianza ? `ajuste medio ${eur(ajusteMedio)} (más del ${Math.round(opts.ajusteMedioConfianza * 100)} %: baja la confianza)` : null,
      `nivel ${nivel}${nivel === "C" ? " (año y km ampliados: baja la confianza)" : ""}`,
    ].filter(Boolean).join("; ")
  }
  return {
    nivel: active ? nivel : null, n, n_mismo_equipamiento: nMismo, coef: t.coef, factor: opts.factorUsado, por_extra, excluidos: excl,
    pesan_menos: pesanMenos, ajuste_medio: Math.round(ajusteMedio),
    ajuste_medio_pct: ajusteMedioPct != null ? Math.round(ajusteMedioPct * 1000) / 10 : null, linea,
  }
}
