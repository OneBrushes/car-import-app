import { describe, expect, it } from "vitest"
import { discardCandidates } from "./claude-cars"

const car = (estado: string, beneficio: number | null, coste_total_espana: number) => ({ estado, beneficio, coste_total_espana }) as never

describe("descartar coches en bloque", () => {
  const cars = [
    car("nuevo", -500, 20000), car("nuevo", 0, 15000), car("interesante", 800, 40000), car("contactado", 3000, 60000),
    car("reservado", -1000, 20000), car("descartado", -100, 9000), car("nuevo", null, 70000),
  ]
  it("beneficio ≤ 0: solo los activos, nunca reservados ni ya descartados", () => {
    expect(discardCandidates(cars, { maxBeneficio: 0 })).toHaveLength(2)
  })
  it("beneficio < 1.000", () => {
    expect(discardCandidates(cars, { maxBeneficio: 1000 })).toHaveLength(3)
  })
  it("rentabilidad: 1.000 € con 5.000 € puestos (20 %) se queda; 1.000 € con 30.000 € (3,3 %) fuera", () => {
    const pair = [car("nuevo", 1000, 5000), car("nuevo", 1000, 30000)]
    expect(discardCandidates(pair, { minRentabilidad: 10 })).toEqual([pair[1]])
  })
  it("rentabilidad < 5 %: los activos con beneficio calculado (sin beneficio no cuenta)", () => {
    // -500/20000, 0/15000, 800/40000 = 2 %, 3000/60000 = 5 % (no es menor)
    expect(discardCandidates(cars, { minRentabilidad: 5 })).toHaveLength(3)
  })
  it("los dos criterios a la vez: los que cumplen alguno", () => {
    expect(discardCandidates(cars, { maxBeneficio: 0, minRentabilidad: 3 })).toHaveLength(3)
  })
  it("sin criterios no descarta nada", () => {
    expect(discardCandidates(cars, {})).toHaveLength(0)
  })
})
