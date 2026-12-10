import { describe, expect, it } from "vitest"
import { DEFAULT_EQUIPMENT_OPTIONS } from "./equipment"
import { DEFAULT_IMPORT_COST_SETTINGS } from "../import-costs"
import { computeClaudeCar } from "../claude-cars"
import { manualPricePatch, normalizeSaleOptions, planSalePrice, type RecalcCar } from "./apply"
import { DEFAULT_OPTIONS, type EstimateResult } from "./estimate"
import type { PipelineResult } from "./pipeline"

const car: RecalcCar = {
  id: "c1", url: "https://example.com/1", marca: "Mercedes-Benz", modelo: "C 220", version: "C 220 d Estate AMG Line",
  anio: 2019, mes_matriculacion: 6, km: 104100, potencia_cv: 194, precio_alemania: 16000, valor_hacienda: 45000,
  precio_venta_estimado_espana: 25000, precio_venta_fuente: "claude", beneficio: 3000,
}

function pipeline(precio: number | null, extra: Partial<EstimateResult> = {}): PipelineResult {
  const result: EstimateResult = {
    precio, precio_pedido: precio ? precio / 0.95 : null, confianza: "media", n: precio ? 11 : 2,
    p25: 19500, mediana: 22100, p75: 26000, dias_mediana: 25, dias_n: 6, km_ampliado: false, euros_km: -0.05, nivel: 2, facilidad_venta: 2,
    facilidad_motivo: "Días publicado (mediana): 25 días en 6 anuncios activos de Wallapop parecidos",
    resumen: "11 comparables", equipamiento: null, decisiones: new Map([["wallapop:1", { usado: true, motivo: null, peso: 1 }], ["wallapop:2", { usado: false, motivo: "otro acabado", peso: 0 }]]),
    ...extra,
  }
  const listing = (id: string, p: number) => ({
    fuente: "wallapop" as const, anuncio_id: id, url: `https://es.wallapop.com/item/${id}`, titulo: "C 220 d Estate", version: null, descripcion: null,
    precio: p, anio: 2019, km: 100000, cv: 194, carroceria_portal: null, dias_publicado: 20,
    carroceria: "familiar" as const, acabado: id === "1" ? "AMG Line" : "Avantgarde", accidentado: false, renting: false, clasificacion_fuente: "reglas" as const,
  })
  return {
    target: { carroceria: "familiar", acabado: "AMG Line", cv: 194, anio: 2019, km: 104100, traccion: null, cambio: null, clasificacion: "reglas" },
    comparables: [listing("2", 18000), listing("1", 21000)], result, peticiones: 5, avisos: [], portales_faltan: [],
  }
}

describe("planSalePrice", () => {
  it("aplica el precio de los comparables y recalcula el beneficio con la fórmula de la app", () => {
    const plan = planSalePrice(car, pipeline(20300), DEFAULT_IMPORT_COST_SETTINGS, "boton")
    const expected = computeClaudeCar({ ...car, precio_venta_estimado_espana: 20300 }, DEFAULT_IMPORT_COST_SETTINGS)
    expect(plan.aplicado).toBe(true)
    expect(plan.carPatch).toMatchObject({ precio_venta_estimado_espana: 20300, precio_venta_fuente: "comparables", beneficio: expected.beneficio, confianza_precio: "media", revisar_precio: false })
    expect(plan.historial).toMatchObject({ precio_anterior: 25000, precio_nuevo: 20300, aplicado: true, fuente_anterior: "claude" })
    // Los usados primero
    expect(plan.comparables.map(c => c.usado)).toEqual([true, false])
    expect(plan.comparables[1].motivo).toBe("otro acabado")
  })

  it("con precio manual no lo toca: guarda la propuesta y la marca para revisar", () => {
    const plan = planSalePrice({ ...car, precio_venta_fuente: "manual" }, pipeline(20300), DEFAULT_IMPORT_COST_SETTINGS, "noche")
    expect(plan.aplicado).toBe(false)
    expect(plan.carPatch.precio_venta_estimado_espana).toBeUndefined()
    expect(plan.carPatch.beneficio).toBeUndefined()
    expect(plan.carPatch).toMatchObject({ precio_venta_propuesto: 20300, revisar_precio: true })
    expect(plan.carPatch.beneficio_propuesto).toBe(computeClaudeCar({ ...car, precio_venta_estimado_espana: 20300 }, DEFAULT_IMPORT_COST_SETTINGS).beneficio)
    expect(plan.historial).toMatchObject({ aplicado: false, precio_nuevo: 20300 })
  })

  it("precio manual casi igual a la propuesta: no hace falta revisarlo", () => {
    const plan = planSalePrice({ ...car, precio_venta_fuente: "manual", precio_venta_estimado_espana: 20350 }, pipeline(20300), DEFAULT_IMPORT_COST_SETTINGS, "noche")
    expect(plan.carPatch.revisar_precio).toBe(false)
  })

  it("sin comparables suficientes no cambia el precio", () => {
    const plan = planSalePrice(car, pipeline(null, { confianza: "baja" }), DEFAULT_IMPORT_COST_SETTINGS, "todos")
    expect(plan.aplicado).toBe(false)
    expect(plan.carPatch.precio_venta_estimado_espana).toBeUndefined()
    expect(plan.carPatch.confianza_precio).toBeNull()
    expect(plan.resumen).toMatch(/sin comparables suficientes/)
  })

  it("facilidad de venta por los días publicados", () => {
    const plan = planSalePrice(car, pipeline(20300), DEFAULT_IMPORT_COST_SETTINGS, "boton")
    expect(plan.carPatch.facilidad_venta).toBe(2)
    expect(String(plan.carPatch.facilidad_venta_motivo)).toMatch(/25 días/)
  })
})

describe("manualPricePatch", () => {
  it("precio a mano: fuente manual y beneficio recalculado", () => {
    const { carPatch, historial } = manualPricePatch(car, "manual", DEFAULT_IMPORT_COST_SETTINGS, 23000)
    expect(carPatch).toMatchObject({ precio_venta_estimado_espana: 23000, precio_venta_fuente: "manual", revisar_precio: false })
    expect(historial).toMatchObject({ origen: "app", precio_nuevo: 23000, fuente_nueva: "manual" })
  })
  it("aceptar la propuesta: pasa a comparables", () => {
    const { carPatch } = manualPricePatch({ ...car, precio_venta_fuente: "manual", precio_venta_propuesto: 20300 }, "aplicar", DEFAULT_IMPORT_COST_SETTINGS)
    expect(carPatch).toMatchObject({ precio_venta_estimado_espana: 20300, precio_venta_fuente: "comparables", precio_venta_propuesto: null })
  })
  it("mantener el mío: solo quita la marca de revisar", () => {
    expect(manualPricePatch(car, "mantener", DEFAULT_IMPORT_COST_SETTINGS)).toMatchObject({ carPatch: { revisar_precio: false }, historial: null })
  })
  it("sin propuesta no se puede aplicar", () => {
    expect(() => manualPricePatch(car, "aplicar", DEFAULT_IMPORT_COST_SETTINGS)).toThrow(/propuesta/)
  })
})

describe("normalizeSaleOptions", () => {
  it("usa los ajustes guardados dentro de límites razonables", () => {
    expect(normalizeSaleOptions({ negociacion: 0.08 }, DEFAULT_OPTIONS)).toEqual({ ...DEFAULT_OPTIONS, negociacion: 0.08, equipo: DEFAULT_EQUIPMENT_OPTIONS })
    expect(normalizeSaleOptions({ equipo: { factorUsado: 0.5, limiteAjuste: 9 } }, DEFAULT_OPTIONS).equipo).toMatchObject({ factorUsado: 0.5, limiteAjuste: 0.08 })
    expect(normalizeSaleOptions({ negociacion: 2 }, DEFAULT_OPTIONS).negociacion).toBe(0.05)
    expect(normalizeSaleOptions(null, DEFAULT_OPTIONS)).toEqual(DEFAULT_OPTIONS)
  })
})

describe("pocos comparables y muchos km", () => {
  it("con menos de 3 comparables no cambia el precio: queda como propuesta para revisar", () => {
    const plan = planSalePrice(car, pipeline(27700, { n: 2, confianza: "baja" }), DEFAULT_IMPORT_COST_SETTINGS, "boton")
    expect(plan.aplicado).toBe(false)
    expect(plan.carPatch.precio_venta_estimado_espana).toBeUndefined()
    expect(plan.carPatch).toMatchObject({ precio_venta_propuesto: 27700, revisar_precio: true })
    expect(plan.resumen).toMatch(/solo 2 comparable/)
  })
  it("con 3 o más sí lo aplica", () => {
    expect(planSalePrice(car, pipeline(20300, { n: 3 }), DEFAULT_IMPORT_COST_SETTINGS, "boton").aplicado).toBe(true)
  })
  it("con más de 150.000 km la tolerancia es ±20 % de los km", async () => {
    const { kmTolerance } = await import("./estimate")
    expect(kmTolerance(228000, 50000)).toBe(45600)
    expect(kmTolerance(104000, 35000)).toBe(35000)
  })
})
