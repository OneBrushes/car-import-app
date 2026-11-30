// Precio de venta en España a partir de comparables: filtrar como con como, estadísticas y precio estimado.
import { BODY_LABELS, sameTrim, type BodyType, type Classification, type Fuel } from "./classify"
import type { SpainListing } from "./sources"

export interface Target {
  carroceria: BodyType | null
  acabado: string | null
  cv: number | null
  anio: number | null
  km: number | null
  combustible?: Fuel | null
  mhev?: boolean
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
}

export interface Decision { usado: boolean; motivo: string | null; peso: number }

export interface EstimateOptions {
  /** Descuento de negociación sobre el precio pedido (0.05 = 5 %) */
  negociacion: number
  /** Días a partir de los cuales un anuncio pesa menos (suelen estar caros) */
  diasViejo: number
  pesoViejo: number
  /** La IA no estaba disponible: la confianza no pasa de media */
  sinIA?: boolean
}
export const DEFAULT_OPTIONS: EstimateOptions = { negociacion: 0.05, diasViejo: 60, pesoViejo: 0.5 }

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
  dias_mediana: number | null
  /** € por km (negativo: cada km más baja el precio) */
  euros_km: number | null
  /**
   * 1 = mismo acabado (año ±1, km ±35.000) · 2 = mismo acabado o sin indicar (año ±1, km ±35.000)
   * 3 = mismo acabado o sin indicar (año ±2, km ±50.000) · 4 = cualquier acabado (año ±2, km ±50.000)
   */
  nivel: 1 | 2 | 3 | 4
  facilidad_venta: number | null
  resumen: string
  decisiones: Map<string, Decision>
}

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

/** Tolerancia de km: la del nivel (±35.000 / ±50.000) y, con más de 150.000 km, ±20 % de los km del coche en todos los niveles */
export function kmTolerance(targetKm: number | null | undefined, levelKm: number): number {
  return targetKm != null && targetKm > HIGH_KM ? Math.round(targetKm * HIGH_KM_TOLERANCE) : levelKm
}

export function estimate(target: Target, comparables: Comparable[], opts: EstimateOptions = DEFAULT_OPTIONS): EstimateResult {
  const decisions = new Map<string, Decision>()
  const reject = (c: Comparable, motivo: string) => decisions.set(key(c), { usado: false, motivo, peso: 0 })

  // 1) Descartes fijos: accidentados / piezas / averiados, renting y duplicados
  const seen = new Set<string>()
  const clean: Comparable[] = []
  for (const c of comparables) {
    if (c.otro_modelo) { reject(c, "otro modelo"); continue }
    if (target.combustible && c.combustible && c.combustible !== target.combustible) { reject(c, `otro combustible (${c.combustible})`); continue }
    if (c.accidentado) { reject(c, "accidentado / piezas / averiado"); continue }
    if (c.renting || c.precio < 1500) { reject(c, "renting o precio por cuota"); continue }
    const dup = `${c.precio}|${c.anio}|${c.km == null ? "?" : Math.round(c.km / 500)}`
    if (seen.has(dup)) { reject(c, "duplicado (mismo precio, año y km)"); continue }
    seen.add(dup)
    clean.push(c)
  }

  // 2) Filtros como con como, ampliando si hacen falta más
  // Potencia: ±5 CV en los niveles estrictos (un cambio de pocos CV suele ser otra generación, p. ej. C 220 d de 194 a 200 CV)
  // y ±10 CV al ampliar
  const pass = (c: Comparable, years: number, kms: number, trim: "exact" | "unknown" | "any", cvTol = 10): string | null => {
    if (trim !== "any" && target.mhev === false && c.mhev) return "motor mild hybrid (otra generación)"
    if (!sameBody(target, c)) return `otra carrocería (${c.carroceria ? BODY_LABELS[c.carroceria] : "desconocida"})`
    if (!trimMatches(target, c, trim)) return `otro acabado (${c.acabado ?? "sin indicar"})`
    if (target.cv && c.cv && Math.abs(c.cv - target.cv) > cvTol) return `otra potencia (${c.cv} CV)`
    if (target.anio && c.anio && Math.abs(c.anio - target.anio) > years) return `otro año (${c.anio})`
    const kmTol = kmTolerance(target.km, kms)
    if (target.km != null && c.km == null && target.km > HIGH_KM) return "no dice los km (coche con muchos km: hacen falta)"
    if (target.km != null && c.km != null && Math.abs(c.km - target.km) > kmTol) return `km muy distintos (${c.km.toLocaleString("es-ES")})`
    return null
  }
  const levels: [1 | 2 | 3 | 4, number, number, "exact" | "unknown" | "any", number][] = [
    [1, 1, 35000, "exact", 5], [2, 1, 35000, "unknown", 5], [3, 2, 50000, "unknown", 10], [4, 2, 50000, "any", 10],
  ]
  let chosen: Comparable[] = []
  let nivel: 1 | 2 | 3 | 4 = 1
  let reasons = new Map<string, string>()
  for (const [lvl, years, kms, trim, cvTol] of levels) {
    reasons = new Map()
    const ok = clean.filter(c => { const r = pass(c, years, kms, trim, cvTol); if (r) reasons.set(key(c), r); return !r })
    // Precios por debajo del 60 % de la mediana: casi seguro error o trampa
    const med = weightedPercentile(ok.map(c => ({ v: c.precio, w: 1 })), 0.5)
    const final = med ? ok.filter(c => { if (c.precio < med * 0.6) { reasons.set(key(c), "precio por debajo del 60 % de la mediana"); return false } return true }) : ok
    chosen = final; nivel = lvl
    if (final.length >= 4) break
  }
  for (const c of clean) if (!chosen.includes(c)) reject(c, reasons.get(key(c)) ?? "no pasa los filtros")

  // 3) Pesos: los anuncios que llevan mucho tiempo publicados suelen estar caros
  const weight = (c: Comparable) => (c.dias_publicado != null && c.dias_publicado > opts.diasViejo ? opts.pesoViejo : 1)
  for (const c of chosen) decisions.set(key(c), { usado: true, motivo: null, peso: weight(c) })

  const vals = chosen.map(c => ({ v: c.precio, w: weight(c) }))
  const p25 = weightedPercentile(vals, 0.25)
  const mediana = weightedPercentile(vals, 0.5)
  const p75 = weightedPercentile(vals, 0.75)
  const dias = chosen.filter(c => c.dias_publicado != null).map(c => ({ v: c.dias_publicado!, w: 1 }))
  const dias_mediana = weightedPercentile(dias, 0.5)

  // 4) Precio: entre el p25 y la mediana, ajustado por los km del coche con la recta, y menos la negociación
  const slope = kmSlope(chosen.filter(c => c.km != null).map(c => ({ km: c.km!, precio: c.precio, w: weight(c) })))
  let pedido: number | null = null
  if (p25 != null && mediana != null) {
    pedido = (p25 + mediana) / 2
    const withKm = chosen.filter(c => c.km != null)
    if (slope != null && target.km != null && withKm.length) {
      const W = withKm.reduce((n, c) => n + weight(c), 0)
      const kmMedio = withKm.reduce((n, c) => n + weight(c) * c.km!, 0) / W
      pedido += slope * (target.km - kmMedio)
    }
    // El ajuste por km no puede sacar el precio de lo razonable: entre el 90 % del p25 y el p75
    if (p75 != null) pedido = Math.min(Math.max(pedido, p25 * 0.9), p75)
  }
  const precio = pedido != null ? Math.round((pedido * (1 - opts.negociacion)) / 100) * 100 : null

  // 5) Confianza
  let confianza: Confidence = chosen.length >= 8 ? "alta" : chosen.length >= 4 ? "media" : "baja"
  // Sin el acabado confirmado no puede ser «alta»; con cualquier acabado, siempre «baja»
  if ((nivel === 2 || nivel === 3) && confianza === "alta") confianza = "media"
  if (nivel === 4) confianza = "baja"
  if (opts.sinIA && confianza === "alta") confianza = "media"

  const porFuente = (f: string) => chosen.filter(c => c.fuente === f).length
  const fuentes = ([["wallapop", "Wallapop"], ["autoscout24", "AutoScout24"], ["cochesnet", "coches.net"]] as const)
    .map(([f, name]) => porFuente(f) && `${name} ${porFuente(f)}`).filter(Boolean).join(", ")
  // La tolerancia de km que se ha aplicado de verdad (±20 % de los km si el coche pasa de 150.000)
  const kmText = (base: number) => `km ±${kmTolerance(target.km, base).toLocaleString("es-ES")}${target.km != null && target.km > HIGH_KM ? " (±20 %)" : ""}`
  const criterio = ["", `mismo acabado · ±5 CV, año ±1, ${kmText(35000)}`, `mismo acabado o sin indicar · ±5 CV, año ±1, ${kmText(35000)}`,
    `mismo acabado o sin indicar · ±10 CV, año ±2, ${kmText(50000)}`, `cualquier acabado · ±10 CV, año ±2, ${kmText(50000)}`][nivel]
  const comoQue = [target.carroceria ? BODY_LABELS[target.carroceria] : null, target.acabado && target.acabado !== "base" ? target.acabado : "sin acabado"].filter(Boolean).join(" ")
  const resumen = chosen.length
    ? `${chosen.length} comparables${fuentes ? ` (${fuentes})` : ""} · ${comoQue} · ${criterio} · mediana ${eur(mediana)} · p25 ${eur(p25)} · venta ${eur(precio)} (−${Math.round(opts.negociacion * 100)} % negociación) · confianza ${confianza}`
    : `Sin comparables (${comoQue}) · confianza baja`

  return {
    precio, precio_pedido: pedido != null ? Math.round(pedido) : null, confianza, n: chosen.length,
    p25: p25 != null ? Math.round(p25) : null, mediana: mediana != null ? Math.round(mediana) : null, p75: p75 != null ? Math.round(p75) : null,
    dias_mediana: dias_mediana != null ? Math.round(dias_mediana) : null, euros_km: slope, nivel,
    facilidad_venta: facilidadPorDias(dias_mediana), resumen, decisiones: decisions,
  }
}
