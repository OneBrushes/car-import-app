// Respuestas cortas del MCP para que Claude pueda revisar muchos coches de una vez (listar_coches formato «resumen»,
// guardar_coche / actualizar_coche respuesta «corta») y protección del precio de venta calculado con comparables.
// Sin acceso a la base de datos: lo usa el Worker (workers/nordrive-mcp/src/mcp.ts) y los tests.
import type { ClaudeCar } from "./claude-cars"

type SummaryCar = Pick<ClaudeCar, "id" | "marca" | "modelo" | "version" | "anio" | "km" | "precio_alemania" | "precio_venta_estimado_espana"
  | "beneficio" | "n_comparables" | "confianza_precio" | "precio_venta_fuente" | "estado" | "fecha_recalculo" | "coste_total_espana">

/** Fila de precio_venta_historial (solo lo que hace falta) */
export interface HistoryRow {
  coche_id: string
  created_at: string
  precio_anterior: number | null
  beneficio_anterior: number | null
  fuente_anterior: string | null
  fuente_nueva: string | null
  aplicado: boolean
}

/** Precio y beneficio de antes del recálculo con comparables (los del primer recálculo aplicado: el precio que puso Claude) */
export interface Before { precio: number | null; beneficio: number | null }

export function beforeRecalc(rows: HistoryRow[]): Map<string, Before> {
  const out = new Map<string, Before>()
  const sorted = [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at))
  for (const r of sorted) {
    if (out.has(r.coche_id) || !r.aplicado || r.fuente_nueva !== "comparables" || r.fuente_anterior === "comparables") continue
    out.set(r.coche_id, { precio: r.precio_anterior, beneficio: r.beneficio_anterior })
  }
  return out
}

/** % que ha cambiado el precio de venta con el recálculo (con signo; null si no hay antes o después) */
export function recalcChangePct(car: Pick<SummaryCar, "precio_venta_estimado_espana">, before?: Before | null): number | null {
  const now = car.precio_venta_estimado_espana, prev = before?.precio
  if (now == null || prev == null || prev <= 0) return null
  return ((now - prev) / prev) * 100
}

const n = (v: number | null | undefined) => (v == null ? "—" : Math.round(v).toLocaleString("es-ES"))
const day = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—"

export const SUMMARY_HEADER =
  "id | coche | año | km | precio DE | venta ES | venta antes | beneficio | beneficio antes | comparables | confianza | fuente | estado | recálculo"

/** Una línea por coche (sin fotos, desglose ni notas) */
export function summaryLine(c: SummaryCar, before?: Before | null): string {
  const pct = recalcChangePct(c, before)
  return [
    c.id,
    [c.marca, c.modelo, c.version].filter(Boolean).join(" ") || "—",
    c.anio ?? "—",
    n(c.km),
    n(c.precio_alemania),
    n(c.precio_venta_estimado_espana) + (pct != null && Math.abs(pct) >= 0.5 ? ` (${pct > 0 ? "+" : ""}${pct.toFixed(0)} %)` : ""),
    n(before?.precio),
    n(c.beneficio),
    n(before?.beneficio),
    c.n_comparables ?? "—",
    c.confianza_precio ?? "—",
    c.precio_venta_fuente ?? "—",
    c.estado,
    day(c.fecha_recalculo),
  ].join(" | ")
}

/** Filtra y ordena para «cambios_recalculo»: solo los que cambiaron al menos minPct %, de mayor a menor cambio */
export function filterRecalcChanges<T extends SummaryCar>(cars: T[], before: Map<string, Before>, minPct: number): T[] {
  return cars
    .map(c => ({ c, pct: recalcChangePct(c, before.get(c.id)) }))
    .filter(x => x.pct != null && Math.abs(x.pct) >= minPct)
    .sort((a, b) => Math.abs(b.pct!) - Math.abs(a.pct!))
    .map(x => x.c)
}

/** Respuesta corta de guardar_coche / actualizar_coche: una línea */
export function shortCarLine(prefix: string, c: SummaryCar, avisos: string[] = []): string {
  const venta = c.precio_venta_estimado_espana != null
    ? `venta ${n(c.precio_venta_estimado_espana)} € (${c.precio_venta_fuente ?? "?"}${c.confianza_precio && c.precio_venta_fuente === "comparables" ? `, ${c.confianza_precio}` : ""})`
    : "venta —"
  return `${prefix} ${c.id} | ${[c.marca, c.modelo, c.version].filter(Boolean).join(" ")}${c.anio ? ` (${c.anio})` : ""} | coste ${n(c.coste_total_espana)} € | ${venta} | beneficio ${n(c.beneficio)} € | ${c.estado}`
    + (avisos.length ? ` | ⚠️ ${avisos.map(a => a.replace(/^⚠️\s*/, "").replace(/\s+/g, " ")).join(" · ")}` : "")
}

/**
 * ¿Se respeta el precio de venta que ya tiene el coche aunque Claude mande otro?
 * Sí si sale del recálculo con comparables con confianza media o alta, o si lo puso el usuario a mano. forzar = true lo pisa.
 */
export function keepSalePrice(existing: Pick<SummaryCar, "precio_venta_fuente" | "confianza_precio" | "precio_venta_estimado_espana"> | null | undefined, forzar?: boolean): string | null {
  if (forzar || !existing || existing.precio_venta_estimado_espana == null) return null
  if (existing.precio_venta_fuente === "comparables" && (existing.confianza_precio === "media" || existing.confianza_precio === "alta")) {
    return `No se ha cambiado el precio de venta: ${n(existing.precio_venta_estimado_espana)} € viene del recálculo con comparables (confianza ${existing.confianza_precio}). Para cambiarlo igualmente, pasa forzar: true.`
  }
  if (existing.precio_venta_fuente === "manual") {
    return `No se ha cambiado el precio de venta: ${n(existing.precio_venta_estimado_espana)} € lo puso el usuario a mano. Para cambiarlo igualmente, pasa forzar: true.`
  }
  return null
}

// --- Duplicados ------------------------------------------------------------------------------------------------------------

type DupCar = Pick<ClaudeCar, "marca" | "modelo" | "anio" | "km" | "precio_alemania">
const normName = (s: string | null | undefined) => (s ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "")

/** Mismo coche guardado dos veces (p. ej. en mobile.de y en AutoScout24): misma marca y modelo, mismo año, km ±1.000 y precio ±100 € */
export function isLikelyDuplicate(a: DupCar, b: DupCar): boolean {
  if (!a.anio || a.anio !== b.anio || a.km == null || b.km == null || a.precio_alemania == null || b.precio_alemania == null) return false
  if (normName(a.marca) !== normName(b.marca) || normName(a.modelo) !== normName(b.modelo)) return false
  return Math.abs(a.km - b.km) <= 1000 && Math.abs(a.precio_alemania - b.precio_alemania) <= 100
}
