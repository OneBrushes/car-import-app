// Mercedes-AMG (A 35, A 45, C 63, GLC 63…): modelo en AutoScout24, búsquedas de Wallapop, acabado y modelo de los anuncios
import { describe, expect, it } from "vitest"
import { amgVariant, classifyTrim, modelMatcher } from "./classify"
import { as24ModelSlugs, wallapopKeywords, wallapopVariantKeywords } from "./sources"

const a35 = { marca: "Mercedes-Benz", modelo: "Clase A", version: "Mercedes-AMG A 35 4MATIC (306 CV) Pano", anio: 2019, carroceria: "compacto" as const }

describe("Mercedes-AMG", () => {
  it("reconoce la variante (y no confunde el AMG Line ni un A 200)", () => {
    expect(amgVariant(a35.marca, a35.modelo, a35.version)).toEqual({ clase: "a", num: "35" })
    expect(amgVariant("Mercedes-Benz", "Clase C", "Mercedes-AMG C 63 S Estate")).toEqual({ clase: "c", num: "63" })
    expect(amgVariant("Mercedes-Benz", "GLC Coupé", "Mercedes-AMG GLC 63 4MATIC+ Coupé")).toEqual({ clase: "glc", num: "63" })
    expect(amgVariant("Mercedes-Benz", "Clase A", "Mercedes-AMG 45 S 4MATIC+")).toEqual({ clase: "a", num: "45" })
    expect(amgVariant("Mercedes-Benz", "Clase A", "A 200 AMG Line")).toBeNull()
    expect(amgVariant("Volkswagen", "Golf", "R 2.0 TSI")).toBeNull()
  })

  it("AutoScout24: primero el modelo AMG (a-35-amg, c-63-amg, glc-63-amg)", () => {
    expect(as24ModelSlugs(a35)[0]).toBe("mercedes-benz/a-35-amg")
    expect(as24ModelSlugs({ ...a35, modelo: "Clase C", version: "Mercedes-AMG C 63 S" })[0]).toBe("mercedes-benz/c-63-amg")
    expect(as24ModelSlugs({ ...a35, modelo: "GLC Coupé", version: "Mercedes-AMG GLC 63 4MATIC+" })[0]).toBe("mercedes-benz/glc-63-amg")
    expect(as24ModelSlugs({ ...a35, version: "A 200 AMG Line" })[0]).toBe("mercedes-benz/a-200")
  })

  it("Wallapop: «a35 amg» y «a 35 amg» (la gente escribe las dos) y la búsqueda extra de la variante", () => {
    expect(wallapopKeywords(a35)).toEqual(["mercedes a35 amg", "mercedes a 35 amg"])
    expect(wallapopVariantKeywords(a35)).toBe("a35 amg")
  })

  it("los anuncios de A35 son del modelo (no un CLA 35 ni un A 200) y su acabado es AMG, no «base»", () => {
    const same = modelMatcher(a35.marca, a35.modelo, a35.version)
    for (const t of ["Mercedes-AMG A35 4MATIC 2019", "MB A35 AMG 306cv", "Mercedes-Benz Clase A Mercedes-AMG A 35 4MATIC+", "Mercedes-Benz Clase A Mercedes-AMG 35 4Matic+ 225 kW (306 CV)"]) expect(same(t)).toBe(true)
    for (const t of ["Mercedes-Benz CLA CLA Mercedes-AMG 35 4MATIC+", "Mercedes-Benz Clase A 200 AMG Line", "Mercedes-AMG A45 S 4MATIC+"]) expect(same(t)).toBe(false)
    expect(classifyTrim("Mercedes-Benz Clase A Mercedes-AMG A 35 4MATIC+")).toBe("AMG")
    expect(classifyTrim("Mercedes A35 AMG 4MATIC")).toBe("AMG")
    expect(classifyTrim("Mercedes-Benz Clase A 200 AMG Line")).toBe("AMG Line")
    expect(classifyTrim("Mercedes-Benz Clase A 2020 PACK AMG TECHO")).not.toBe("AMG")
  })
})
