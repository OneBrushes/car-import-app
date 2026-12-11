import { describe, expect, it } from "vitest"
import { CAR_WORK_SELECT, CLAUDE_CAR_DETAIL_COLUMNS, LIST_COLUMNS, SHORT_LINE_SELECT } from "./claude-car-fields"

describe("columnas de coches_claude", () => {
  it("la lista no pide los JSON de la ficha", () => {
    for (const c of CLAUDE_CAR_DETAIL_COLUMNS) expect(LIST_COLUMNS).not.toContain(c)
    expect(new Set(LIST_COLUMNS).size).toBe(LIST_COLUMNS.length)
  })
  it("para calcular hacen falta las fotos y lo de la tarjeta, sin el resumen de comparables", () => {
    const cols = CAR_WORK_SELECT.split(", ")
    expect(cols).toContain("fotos")
    expect(cols).toContain("equipamiento_manual")
    expect(cols).not.toContain("resumen_comparables")
  })
  it("la respuesta corta lleva lo que enseña su línea", () => {
    for (const c of ["id", "marca", "coste_total_espana", "beneficio", "estado", "precio_venta_fuente"]) expect(SHORT_LINE_SELECT).toContain(c)
  })
})
