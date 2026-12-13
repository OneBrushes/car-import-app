// Qué se guarda tras un recálculo: columnas del coche, fila del historial y comparables. Sin acceso a la base de datos
// (lo usan el Worker y los tests).
//  · Precio manual (precio_venta_fuente = "manual"): NO se toca; la propuesta va a precio_venta_propuesto y se marca para revisar.
//  · Sin comparables suficientes: no se toca el precio; quedan las estadísticas y el aviso.
//  · Si no: precio_venta_estimado_espana = el de los comparables, y se recalculan coste, beneficio y margen con la fórmula de la app.
import { computeClaudeCar, type ClaudeCarFields } from "../claude-cars"
import { stableJson } from "../claude-car-fields"
import type { ImportCostSettings } from "../import-costs"
import type { EstimateOptions } from "./estimate"
import { DEFAULT_EQUIPMENT_OPTIONS, type EquipmentOptions } from "./equipment"
import type { PipelineResult } from "./pipeline"

export type SalePriceSource = "claude" | "comparables" | "manual"
export type RecalcOrigin = "boton" | "mcp" | "nuevo" | "todos" | "noche"

/** Con menos comparables que esto, el precio de los comparables no sustituye al actual: queda como propuesta (revisar_precio) */
export const MIN_COMPARABLES_TO_APPLY = 3

export const RECALC_PRIORITY: Record<RecalcOrigin, number> = { boton: 3, mcp: 3, nuevo: 2, todos: 1, noche: 0 }

/** Estados en los que se recalcula («Recalcular todos» y cada noche) */
export const RECALC_STATES = ["candidato", "nuevo", "interesante", "contactado", "negociacion"] as const

export type RecalcCar = ClaudeCarFields & {
  id: string
  beneficio?: number | null
  precio_venta_fuente?: SalePriceSource | null
  facilidad_venta?: number | null
  facilidad_venta_motivo?: string | null
  /** De dónde viene la facilidad: la valoró Claude al guardar, la puso el usuario a mano o la calculó un recálculo */
  facilidad_venta_fuente?: EaseSource | null
}

export type EaseSource = "claude" | "manual" | "recalculo"

/** Motivos que escribe el recálculo (para saber de dónde viene una facilidad si aún no existe facilidad_venta_fuente) */
const RECALC_EASE_MOTIVO = /^(Los comparables llevan|Días publicado|Sin datos suficientes|Estimada con pocos datos)/

/** ¿La facilidad que tiene el coche la puso un recálculo (y no Claude ni el usuario)? */
export function easeFromRecalc(car: Pick<RecalcCar, "facilidad_venta_motivo" | "facilidad_venta_fuente">): boolean {
  if (car.facilidad_venta_fuente) return car.facilidad_venta_fuente === "recalculo"
  return RECALC_EASE_MOTIVO.test(car.facilidad_venta_motivo?.trim() ?? "")
}

/**
 * ¿Escribe el recálculo la facilidad de venta?
 * - Con datos fiables (3+ anuncios de Wallapop con fecha): siempre, venga de donde venga la anterior.
 * - Estimada con pocos datos: si el coche no tenía ninguna o la anterior era de otro recálculo; la de Claude o la manual se queda.
 * - Sin ninguna (no debería pasar): solo si el coche no tenía.
 */
export function recalcWritesEase(
  car: Pick<RecalcCar, "facilidad_venta" | "facilidad_venta_motivo" | "facilidad_venta_fuente">,
  nueva: number | null, estimada = false,
): boolean {
  if (car.facilidad_venta == null) return true
  if (nueva == null) return false
  return !estimada || easeFromRecalc(car)
}

export interface SalePricePlan {
  carPatch: Record<string, unknown>
  historial: Record<string, unknown>
  comparables: Record<string, unknown>[]
  /** Una línea para el registro, el MCP y los avisos */
  resumen: string
  aplicado: boolean
}

const eur = (n: number | null | undefined) => (n == null ? "—" : `${Math.round(n).toLocaleString("es-ES")} €`)

/** Columnas enteras: algunos anuncios traen decimales raros (p. ej. «1.4» en la potencia) */
const int = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.round(n))

/** Comparables guardados por coche: todos los usados y, como mucho, estos descartados (los más parecidos) */
export const MAX_DESCARTADOS = 30

export function planSalePrice(car: RecalcCar, r: PipelineResult, settings: ImportCostSettings, origen: RecalcOrigin | "app", now = new Date()): SalePricePlan {
  const res = r.result
  const nowIso = now.toISOString()
  const name = [car.marca, car.modelo, car.version].filter(Boolean).join(" ") || car.url
  const before = car.precio_venta_estimado_espana ?? null
  const fuenteAntes = car.precio_venta_fuente ?? (before != null ? "claude" : null)

  const stats: Record<string, unknown> = {
    carroceria: r.target.carroceria,
    acabado: r.target.acabado,
    traccion: r.target.traccion,
    cambio: r.target.cambio,
    confianza_precio: res.precio != null ? res.confianza : null,
    n_comparables: res.n,
    nivel_comparables: res.precio != null ? res.nivel : null,
    comparables_p25: res.p25,
    comparables_mediana: res.mediana,
    comparables_p75: res.p75,
    dias_publicado_mediana: res.dias_mediana,
    // Cuántos anuncios entran en la mediana de días (solo Wallapop: fecha fiable)
    dias_publicado_n: res.dias_n,
    // Portales que no se han podido consultar (bloqueo o error): el resultado está incompleto
    portales_faltan: r.portales_faltan?.length ? r.portales_faltan : null,
    resumen_comparables: res.resumen,
    ajuste_equipamiento: res.equipamiento ?? null,
    // p25 y mediana de particulares y de profesionales, y de quién sale el precio (2026-12_vendedor_duplicados.sql)
    precios_vendedor: res.precio != null ? res.vendedores ?? null : null,
    avisos_recalculo: r.avisos.length ? r.avisos.join(" · ") : null,
    fecha_recalculo: nowIso,
    updated_at: nowIso,
  }
  // Facilidad de venta: con datos fiables, la de ESTE recálculo (pisa a la anterior, sea de quien sea). Con pocos datos, una
  // estimada, salvo que haya una de Claude o manual: esa se queda y el resumen lo dice
  if (recalcWritesEase(car, res.facilidad_venta, res.facilidad_estimada)) {
    stats.facilidad_venta = res.facilidad_venta
    stats.facilidad_venta_motivo = res.facilidad_motivo
    stats.facilidad_venta_fuente = res.facilidad_venta != null ? "recalculo" : null
  } else {
    stats.resumen_comparables = `${res.resumen}\nDías publicado: pocos datos (${res.dias_n} anuncio(s) de Wallapop con fecha); se queda la facilidad anterior`
  }

  let carPatch: Record<string, unknown>
  let aplicado = false
  let beneficioNuevo: number | null = null
  let resumen: string
  if (res.precio == null) {
    carPatch = { ...stats, precio_venta_propuesto: null, beneficio_propuesto: null, revisar_precio: false }
    resumen = `${name}: sin comparables suficientes (${res.n}); el precio de venta no cambia (${eur(before)})`
  } else if (res.n < MIN_COMPARABLES_TO_APPLY) {
    // Con 1 o 2 comparables el precio no es fiable: no se sustituye, queda como propuesta para revisar
    beneficioNuevo = computeClaudeCar({ ...car, precio_venta_estimado_espana: res.precio }, settings, now).beneficio
    const changed = before == null || Math.abs(res.precio - before) >= 100
    carPatch = { ...stats, precio_venta_propuesto: res.precio, beneficio_propuesto: beneficioNuevo, revisar_precio: changed }
    resumen = `${name}: solo ${res.n} comparable(s), no se cambia el precio (${eur(before)}); propuesta ${eur(res.precio)}${changed ? " · para revisar" : ""}`
  } else if (fuenteAntes === "manual") {
    beneficioNuevo = computeClaudeCar({ ...car, precio_venta_estimado_espana: res.precio }, settings, now).beneficio
    const changed = before == null || Math.abs(res.precio - before) >= 100
    carPatch = { ...stats, precio_venta_propuesto: res.precio, beneficio_propuesto: beneficioNuevo, revisar_precio: changed }
    resumen = `${name}: tu precio manual (${eur(before)}) se mantiene; propuesta ${eur(res.precio)} (${res.confianza}, ${res.n} comparables)${changed ? " · para revisar" : ""}`
  } else {
    const calc = computeClaudeCar({ ...car, precio_venta_estimado_espana: res.precio }, settings, now)
    beneficioNuevo = calc.beneficio
    aplicado = true
    carPatch = {
      ...stats, ...calc,
      precio_venta_estimado_espana: res.precio, precio_venta_fuente: "comparables",
      precio_venta_propuesto: null, beneficio_propuesto: null, revisar_precio: false,
    }
    resumen = `${name}: ${eur(before)} → ${eur(res.precio)} (${res.confianza}, ${res.n} comparables) · beneficio ${eur(car.beneficio)} → ${eur(beneficioNuevo)}`
  }

  const historial = {
    coche_id: car.id, origen,
    precio_anterior: before, fuente_anterior: fuenteAntes,
    precio_nuevo: res.precio, fuente_nueva: "comparables", aplicado,
    beneficio_anterior: car.beneficio ?? null, beneficio_nuevo: beneficioNuevo,
    confianza: res.precio != null ? res.confianza : null, n_comparables: res.n,
    p25: res.p25, mediana: res.mediana, p75: res.p75, resumen: res.resumen,
    precios_vendedor: res.vendedores ?? null,
  }

  // Comparables: todos los usados y, de los descartados, primero los de la misma carrocería
  const key = (c: { fuente: string; anuncio_id: string }) => `${c.fuente}:${c.anuncio_id}`
  const rows = r.comparables.map(c => {
    const d = res.decisiones.get(key(c))
    return {
      coche_id: car.id, fuente: c.fuente, anuncio_id: c.anuncio_id, url: c.url, titulo: c.titulo?.slice(0, 200) ?? null,
      version: c.version?.slice(0, 200) ?? null, precio: c.precio, anio: int(c.anio), km: int(c.km), cv: int(c.cv),
      carroceria: c.carroceria, acabado: c.acabado, combustible: c.combustible ?? null, dias_publicado: int(c.dias_publicado),
      clasificacion: c.clasificacion_fuente, usado: !!d?.usado, peso: d?.peso ?? null, motivo: d?.motivo ?? null,
      equipamiento: c.equipamiento ?? null, ajuste_equipamiento: d?.ajuste ?? null,
      profesional: c.profesional ?? null, vendedor: c.vendedor?.slice(0, 120) ?? null,
    }
  })
  const rank = (row: (typeof rows)[number]) => (row.usado ? 0 : row.carroceria === r.target.carroceria ? 1 : 2)
  const sorted = rows.sort((a, b) => rank(a) - rank(b) || a.precio - b.precio)
  // Un anuncio una sola vez (la clave del coche en comparables_espana es fuente + anuncio)
  const seen = new Set<string>()
  const unique = sorted.filter(row => { const k = key(row); if (seen.has(k)) return false; seen.add(k); return true })
  const comparables = [...unique.filter(c => c.usado), ...unique.filter(c => !c.usado).slice(0, MAX_DESCARTADOS)]

  return { carPatch, historial, comparables, resumen, aplicado }
}

/** Cambio de precio hecho a mano en la app (o aceptar / descartar la propuesta) */
export function manualPricePatch(
  car: RecalcCar & { precio_venta_propuesto?: number | null },
  accion: "manual" | "aplicar" | "mantener",
  settings: ImportCostSettings,
  precio?: number | null,
  now = new Date(),
): { carPatch: Record<string, unknown>; historial: Record<string, unknown> | null } {
  const nowIso = now.toISOString()
  if (accion === "mantener") return { carPatch: { revisar_precio: false, updated_at: nowIso }, historial: null }
  const nuevo = accion === "aplicar" ? car.precio_venta_propuesto ?? null : precio ?? null
  if (nuevo == null || !(nuevo > 0)) throw new Error(accion === "aplicar" ? "No hay ninguna propuesta que aplicar" : "Falta el precio")
  const fuente: SalePriceSource = accion === "aplicar" ? "comparables" : "manual"
  const calc = computeClaudeCar({ ...car, precio_venta_estimado_espana: nuevo }, settings, now)
  return {
    carPatch: {
      ...calc, precio_venta_estimado_espana: Math.round(nuevo), precio_venta_fuente: fuente,
      precio_venta_propuesto: null, beneficio_propuesto: null, revisar_precio: false, updated_at: nowIso,
    },
    historial: {
      coche_id: car.id, origen: "app",
      precio_anterior: car.precio_venta_estimado_espana ?? null, fuente_anterior: car.precio_venta_fuente ?? null,
      precio_nuevo: Math.round(nuevo), fuente_nueva: fuente, aplicado: true,
      beneficio_anterior: car.beneficio ?? null, beneficio_nuevo: calc.beneficio,
      resumen: accion === "aplicar" ? "Propuesta de los comparables aceptada" : "Precio puesto a mano",
    },
  }
}

/** Ajustes guardados en company_settings 'venta_espana' (con límites razonables) */
export const SALE_SETTINGS_KEY = "venta_espana"
export function normalizeSaleOptions(raw: unknown, base: EstimateOptions): EstimateOptions {
  const v = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  const num = (x: unknown, min: number, max: number, def: number) => (typeof x === "number" && Number.isFinite(x) && x >= min && x <= max ? x : def)
  return {
    negociacion: num(v.negociacion, 0, 0.3, base.negociacion),
    diasViejo: num(v.diasViejo, 1, 365, base.diasViejo),
    pesoViejo: num(v.pesoViejo, 0, 1, base.pesoViejo),
    equipo: normalizeEquipmentOptions(v.equipo, base.equipo ?? DEFAULT_EQUIPMENT_OPTIONS),
    wallapopAmbito: v.wallapopAmbito === "cataluna" ? "cataluna" : "espana",
  }
}

/** Ajustes del equipamiento (dentro de 'venta_espana'): factor de usados, límite del ajuste, peso de los desconocidos… */
export function normalizeEquipmentOptions(raw: unknown, base: EquipmentOptions = DEFAULT_EQUIPMENT_OPTIONS): EquipmentOptions {
  const v = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  const num = (x: unknown, min: number, max: number, def: number) => (typeof x === "number" && Number.isFinite(x) && x >= min && x <= max ? x : def)
  return {
    factorUsado: num(v.factorUsado, 0, 1.5, base.factorUsado),
    limiteAjuste: num(v.limiteAjuste, 0.01, 0.5, base.limiteAjuste),
    pesoDesconocidos: num(v.pesoDesconocidos, 0, 1, base.pesoDesconocidos),
    umbralCaro: num(v.umbralCaro, 0, 10000, base.umbralCaro),
    ajusteMedioConfianza: num(v.ajusteMedioConfianza, 0.005, 0.5, base.ajusteMedioConfianza),
    minNivelA: Math.round(num(v.minNivelA, 1, 20, base.minNivelA)),
    factorProbable: num(v.factorProbable, 0, 1, base.factorProbable ?? DEFAULT_EQUIPMENT_OPTIONS.factorProbable),
    minListaProbable: Math.round(num(v.minListaProbable, 0, 50, base.minListaProbable ?? DEFAULT_EQUIPMENT_OPTIONS.minListaProbable)),
  }
}

// --- Escribir lo justo tras un recálculo (menos disco en Supabase) ---------------------------------------------------------

export { stableJson }

/** Huella corta de un texto (cyrb53): para saber si un comparable ha cambiado sin volver a leerlo entero */
export function shortHash(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

export type ComparableRow = Record<string, unknown> & { coche_id: string; fuente: string; anuncio_id: string }
export const comparableKey = (c: { fuente: string; anuncio_id: string }) => `${c.fuente}:${c.anuncio_id}`
/** Huella de una fila de comparables (todo menos el coche y la propia huella) */
export const comparableHash = (row: Record<string, unknown>) => {
  const { coche_id: _c, id: _i, firma: _f, created_at: _t, ...rest } = row
  return shortHash(stableJson(rest))
}

/**
 * Qué hay que cambiar en comparables_espana: borrar los anuncios que ya no están y escribir solo los nuevos o cambiados
 * (con su huella). Si salen los mismos comparables que la vez anterior, no se escribe nada.
 */
export function diffComparables(existing: { id: number | string; fuente: string; anuncio_id: string; firma: string | null }[], nuevos: ComparableRow[]) {
  const before = new Map(existing.map(e => [comparableKey(e), e]))
  const keep = new Set<string>()
  const upsert: ComparableRow[] = []
  for (const row of nuevos) {
    const k = comparableKey(row)
    keep.add(k)
    const firma = comparableHash(row)
    if (before.get(k)?.firma !== firma) upsert.push({ ...row, firma })
  }
  const borrar = existing.filter(e => !keep.has(comparableKey(e))).map(e => e.id)
  return { borrar, upsert }
}

/** No cuentan como cambio (se ponen solas en cada recálculo) */
const IGNORE_ON_COMPARE = new Set(["fecha_recalculo", "updated_at"])
/** Si ninguno de estos cambia, el recálculo no ha cambiado nada que importe: no se escribe el coche ni el historial */
const MEANINGFUL = ["precio_venta_estimado_espana", "precio_venta_propuesto", "revisar_precio", "confianza_precio", "n_comparables", "facilidad_venta"]

/**
 * Qué escribir del coche tras un recálculo:
 *  · Si no cambia el precio de venta (ni la propuesta, la confianza, el nº de comparables o la facilidad): nada, ni historial.
 *  · Si cambia algo de eso: solo las columnas que cambian (más la fecha del recálculo). Historial solo si cambia el precio o la propuesta.
 */
export function recalcWrites(car: Record<string, unknown>, carPatch: Record<string, unknown>): { patch: Record<string, unknown> | null; historial: boolean } {
  const differs = (k: string) => k in carPatch && stableJson(carPatch[k]) !== stableJson(car[k] ?? null)
  // Primer recálculo: siempre se escribe
  if (car.fecha_recalculo && !MEANINGFUL.some(differs)) return { patch: null, historial: false }
  const patch: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(carPatch)) if (IGNORE_ON_COMPARE.has(k) || differs(k)) patch[k] = v
  const historial = !car.fecha_recalculo || differs("precio_venta_estimado_espana") || differs("precio_venta_propuesto")
  return { patch, historial }
}
