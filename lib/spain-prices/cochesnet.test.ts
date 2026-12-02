import { describe, expect, it } from "vitest"
import { bestCochesNetSlug, cochesNetModelSlugs, cochesNetPaths, cochesNetUrl, parseCochesNet } from "./sources"

describe("coches.net: nombre del modelo desde la página de la marca", () => {
  const html = ["cooper", "cooper_se", "countryman", "color_azul", "berlina", "q3", "q3_sportback", "rs3", "tt", "tt_rs"]
    .map(s => `<a href="https://www.coches.net/x/${s}/segunda-mano/">`).join("")
  it("lee los modelos (sin colores ni carrocerías)", () => {
    expect(cochesNetModelSlugs(html, "x")).toEqual(["cooper", "cooper_se", "countryman", "q3", "q3_sportback", "rs3", "tt", "tt_rs"])
  })
  it("elige el que encaja: Cooper S → cooper, RS Q3 → q3, Q3 Sportback → q3_sportback, TT RS → tt_rs", () => {
    const slugs = cochesNetModelSlugs(html, "x")
    expect(bestCochesNetSlug(slugs, { modelo: "Cooper S", version: "Cooper S 3p 2.0 manual (192 CV)", carroceria: "compacto" })).toBe("cooper")
    expect(bestCochesNetSlug(slugs, { modelo: "RS Q3", version: "RS Q3 F3 2.5 TFSI quattro (400 CV)", carroceria: "suv" })).toBe("q3")
    expect(bestCochesNetSlug(slugs, { modelo: "Q3 Sportback", version: "40 TDI S line", carroceria: "suv_coupe" })).toBe("q3_sportback")
    expect(bestCochesNetSlug(slugs, { modelo: "TT", version: "TT RS 2.5 TFSI", carroceria: "coupe" })).toBe("tt_rs")
    expect(bestCochesNetSlug(slugs, { modelo: "Clase C", version: "C 220 d", carroceria: "berlina" })).toBeNull()
  })
  it("MINI de 3/5 puertas → «mini»; Countryman → «countryman»", () => {
    const slugs = ["cooper", "countryman", "clubman", "mini"]
    expect(bestCochesNetSlug(slugs, { marca: "MINI", modelo: "Cooper S", version: "Cooper S 3p 2.0 manual (192 CV)", carroceria: "compacto" })).toBe("mini")
    expect(bestCochesNetSlug(slugs, { marca: "Mini", modelo: "John Cooper Works", version: "JCW 231 CV", carroceria: "compacto" })).toBe("mini")
    expect(bestCochesNetSlug(slugs, { marca: "MINI", modelo: "Countryman", version: "Cooper S E ALL4", carroceria: "suv" })).toBe("countryman")
    expect(cochesNetPaths({ marca: "MINI", modelo: "Cooper S", version: "Cooper S 3p", anio: 2018, carroceria: "compacto" })[0]).toBe("mini/mini")
  })
})

/** Página como la de coches.net: el JSON va dentro de JSON.parse("…") con las comillas escapadas */
function page(items: unknown[], modelId = 8) {
  const data = {
    loaderData: {
      "0-99": {
        initialSearch: { vehicles: [{ make: "MERCEDES-BENZ", makeId: 28, model: { id: modelId, name: "Clase C" } }] },
        initialResults: { items },
      },
    },
  }
  const inner = JSON.stringify(JSON.stringify(data)).slice(1, -1)
  return `<html><script>window.__staticRouterHydrationData = JSON.parse("${inner}");</script></html>`
}

const item = {
  id: "72086918", title: "MERCEDES-BENZ Clase C C 220 d Estate", price: 21900, year: 2019, km: 104000, hp: 194,
  fuelType: "Diésel", bodyTypeId: 4, creationDate: "2026-11-20T10:00:00Z", url: "/mercedes-benz-clase-c-220-d-estate-72086918-covo.aspx",
}

describe("coches.net", () => {
  it("lee los anuncios de la página", () => {
    const r = parseCochesNet(page([item]), Date.parse("2026-11-30T10:00:00Z"))!
    expect(r.modeloReconocido).toBe(true)
    expect(r.listings[0]).toMatchObject({
      fuente: "cochesnet", anuncio_id: "72086918", precio: 21900, anio: 2019, km: 104000, cv: 194, combustible_portal: "Diésel", dias_publicado: 10,
      url: "https://www.coches.net/mercedes-benz-clase-c-220-d-estate-72086918-covo.aspx",
      carroceria_portal: "familiar",
    })
  })
  it("si no ha reconocido el modelo (enseña toda la marca), lo dice para probar otra ruta", () => {
    expect(parseCochesNet(page([item], 0))!.modeloReconocido).toBe(false)
  })
  it("página de bloqueo (sin datos) → null", () => {
    expect(parseCochesNet("<html><title>Access denied</title></html>")).toBeNull()
  })
  it("rutas de búsqueda: marca con guion y modelo con guion bajo; filtro de año ±2", () => {
    const q = { marca: "Mercedes-Benz", modelo: "Clase C", version: "C 220 d Estate", anio: 2019, carroceria: "familiar" as const }
    expect(cochesNetPaths(q)).toEqual(["mercedes-benz/clase_c"])
    expect(cochesNetUrl("mercedes-benz/clase_c", q)).toBe("https://www.coches.net/mercedes-benz/clase_c/segunda-mano/?MinYear=2017&MaxYear=2021")
    expect(cochesNetUrl("mercedes-benz/clase_c", { ...q, km: 104100 })).toBe("https://www.coches.net/mercedes-benz/clase_c/segunda-mano/?MinYear=2017&MaxYear=2021&MinKms=54000&MaxKms=154000")
    expect(cochesNetPaths({ marca: "Audi", modelo: "Q3 Sportback", version: null, anio: 2022, carroceria: "suv_coupe" })).toEqual(["audi/q3_sportback"])
    expect(cochesNetPaths({ marca: "Alfa Romeo", modelo: "Giulia", version: null, anio: 2020, carroceria: "berlina" })).toEqual(["alfa_romeo/giulia"])
  })
})

describe("Wallapop: palabras de búsqueda", async () => {
  const { wallapopKeywords, wallapopBroadKeywords } = await import("./sources")
  it("familiares con la palabra de cada marca", () => {
    expect(wallapopKeywords({ marca: "Audi", modelo: "RS6", version: "4.0 TFSI quattro", anio: 2020, carroceria: "familiar" })[0]).toBe("audi rs6 4.0 tfsi avant")
    expect(wallapopKeywords({ marca: "BMW", modelo: "Serie 3", version: "320d Touring", anio: 2019, carroceria: "familiar" })[0]).toMatch(/touring$/)
    expect(wallapopKeywords({ marca: "Mercedes-Benz", modelo: "Clase C", version: "C 220 d Estate", anio: 2019, carroceria: "familiar" })[0]).toBe("mercedes c 220 d estate")
  })
  it("búsqueda amplia: solo marca y modelo", () => {
    expect(wallapopBroadKeywords({ marca: "Audi", modelo: "RS6 Avant", version: null, anio: 2020, carroceria: "familiar" })).toBe("audi rs6")
    expect(wallapopBroadKeywords({ marca: "Mercedes-Benz", modelo: "Clase C", version: null, anio: 2019, carroceria: "berlina" })).toBe("mercedes c")
  })
})
