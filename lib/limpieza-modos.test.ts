import { describe, expect, it } from "vitest"
import { isPending } from "../workers/nordrive-mcp/src/limpieza"

const c = (fotos: number, compactado: boolean, movido = false) =>
  ({ fotos: Array.from({ length: fotos }, (_, i) => `f${i}`), compactado_en: compactado ? "2026-11-30T18:00:00Z" : null, movido_a: movido ? "x" : null })

describe("limpieza: qué coches le quedan a cada modo", () => {
  it("«solo la principal» coge también los ya compactados con varias fotos", () => {
    expect(isPending("primera", c(12, true))).toBe(true)
    expect(isPending("primera", c(1, true))).toBe(false)
    expect(isPending("primera", c(1, false))).toBe(true)
  })
  it("«borrar fotos» coge los compactados que aún tienen fotos", () => {
    expect(isPending("fotos", c(1, true))).toBe(true)
    expect(isPending("fotos", c(0, true))).toBe(false)
  })
  it("«comprimir» solo los no compactados; «eliminar» todos", () => {
    expect(isPending("comprimir", c(12, true))).toBe(false)
    expect(isPending("eliminar", c(0, true))).toBe(true)
  })
  it("los movidos a «mis coches» conservan sus fotos", () => {
    expect(isPending("primera", c(12, true, true))).toBe(false)
  })
})
