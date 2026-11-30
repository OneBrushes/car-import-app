import { describe, expect, it } from "vitest"
import { cochesNetPaths, cochesNetUrl, parseCochesNet } from "./sources"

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
