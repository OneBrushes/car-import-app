import { describe, expect, it } from "vitest"
import { beforeRecalc, filterRecalcChanges, keepSalePrice, recalcChangePct, shortCarLine, summaryLine, type HistoryRow } from "./claude-car-summary"

const car = (id: string, venta: number, extra: Record<string, unknown> = {}) => ({
  id, marca: "Mercedes-Benz", modelo: "Clase C", version: "C 220 d Estate", anio: 2019, km: 104100, precio_alemania: 16000,
  precio_venta_estimado_espana: venta, beneficio: 1000, n_comparables: 11, confianza_precio: "media", precio_venta_fuente: "comparables",
  estado: "nuevo", fecha_recalculo: "2026-11-30T16:40:00Z", coste_total_espana: 22388, ...extra,
}) as never

const h = (coche_id: string, created_at: string, precio_anterior: number, fuente_anterior: string, beneficio_anterior = 3000): HistoryRow =>
  ({ coche_id, created_at, precio_anterior, beneficio_anterior, fuente_anterior, fuente_nueva: "comparables", aplicado: true })

describe("resumen para Claude", () => {
  it("precio anterior = el de Claude antes del PRIMER recálculo (aunque luego se recalcule otra vez)", () => {
    const b = beforeRecalc([h("a", "2026-11-30T17:00:00Z", 20300, "comparables"), h("a", "2026-11-30T16:00:00Z", 25000, "claude", 2612)])
    expect(b.get("a")).toEqual({ precio: 25000, beneficio: 2612 })
  })
  it("una línea con todas las columnas y el % de cambio", () => {
    const line = summaryLine(car("a", 21400), { precio: 25000, beneficio: 2612 })
    expect(line.split(" | ")).toHaveLength(14)
    expect(line).toContain("21.400 (-14 %)")
    expect(line).toContain("25.000")
    expect(line).not.toMatch(/\n/)
  })
  it("cambios_recalculo: solo los que cambian ≥ X %, de mayor a menor", () => {
    const before = new Map([["a", { precio: 25000, beneficio: 0 }], ["b", { precio: 20000, beneficio: 0 }], ["c", { precio: 10000, beneficio: 0 }]])
    const cars = [car("a", 21400), car("b", 19500), car("c", 13000), car("d", 9000)]
    expect(filterRecalcChanges(cars, before, 10).map((c: { id: string }) => c.id)).toEqual(["c", "a"])
    expect(recalcChangePct(car("c", 13000), before.get("c"))).toBeCloseTo(30)
  })
  it("respuesta corta: una línea", () => {
    expect(shortCarLine("Guardado:", car("a", 21400), ["⚠️ Valor de Hacienda PENDIENTE"])).not.toMatch(/\n/)
  })
})

describe("no pisar el precio bueno de la app", () => {
  it("comparables con confianza media o alta: se respeta salvo forzar", () => {
    expect(keepSalePrice(car("a", 21400))).toMatch(/comparables/)
    expect(keepSalePrice(car("a", 21400, { confianza_precio: "alta" }))).toMatch(/comparables/)
    expect(keepSalePrice(car("a", 21400), true)).toBeNull()
  })
  it("confianza baja o precio de Claude: se puede cambiar", () => {
    expect(keepSalePrice(car("a", 21400, { confianza_precio: "baja" }))).toBeNull()
    expect(keepSalePrice(car("a", 21400, { precio_venta_fuente: "claude" }))).toBeNull()
  })
  it("precio puesto a mano por el usuario: también se respeta", () => {
    expect(keepSalePrice(car("a", 21400, { precio_venta_fuente: "manual" }))).toMatch(/a mano/)
  })
})

describe("duplicados", async () => {
  const { isLikelyDuplicate } = await import("./claude-car-summary")
  const a = { marca: "Mercedes-Benz", modelo: "Clase C", anio: 2019, km: 104100, precio_alemania: 16000 }
  it("mismo modelo, año, km ±1.000 y precio ±100 € → duplicado", () => {
    expect(isLikelyDuplicate(a, { ...a, marca: "MERCEDES-BENZ", km: 104900, precio_alemania: 15950 })).toBe(true)
  })
  it("si cambia algo de más, no", () => {
    expect(isLikelyDuplicate(a, { ...a, km: 106000 })).toBe(false)
    expect(isLikelyDuplicate(a, { ...a, precio_alemania: 16500 })).toBe(false)
    expect(isLikelyDuplicate(a, { ...a, anio: 2020 })).toBe(false)
    expect(isLikelyDuplicate(a, { ...a, modelo: "Clase E" })).toBe(false)
    expect(isLikelyDuplicate(a, { ...a, km: null })).toBe(false)
  })
})
