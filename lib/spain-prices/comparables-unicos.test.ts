// Comparables únicos: duplicados (mismo portal y entre portales), anuncios que no son esa versión, precio de relleno,
// particulares / profesionales, resumen, coches.net con 2.ª página y zona de Wallapop.
import { describe, expect, it } from "vitest"
import { distortionReason } from "./classify"
import { dedupe, estimate, motivoCategoria, sameCar, type Comparable, type Target } from "./estimate"
import { cochesNetUrl, parseAs24, parseCochesNet, parseWallapop, wallapopProfessional, wallapopUrl, type SpainListing } from "./sources"
import { normalizeSaleOptions, planSalePrice, type RecalcCar } from "./apply"
import { DEFAULT_OPTIONS } from "./estimate"
import { runPipeline } from "./pipeline"
import { DEFAULT_IMPORT_COST_SETTINGS } from "../import-costs"

let seq = 0
/** Anuncio ya clasificado; la distorsión sale del texto como en el pipeline */
function comp(p: Partial<Comparable>): Comparable {
  const c: Comparable = {
    fuente: "wallapop", anuncio_id: String(++seq), url: `https://es.wallapop.com/item/${seq}`, titulo: "Volkswagen Scirocco R", version: "2.0 TSI 265 R DSG",
    descripcion: null, precio: 16000, anio: 2013, km: 176000, cv: 265, carroceria_portal: null, dias_publicado: 30, fecha_fiable: true,
    carroceria: "coupe", acabado: "R", accidentado: false, renting: false, clasificacion_fuente: "reglas", combustible: "gasolina", cambio: "automatico", ...p,
  }
  return { ...c, distorsion: c.distorsion ?? distortionReason(c.titulo, c.descripcion, c.version) }
}

describe("duplicados", () => {
  const base: SpainListing = { fuente: "autoscout24", anuncio_id: "1", url: "u1", titulo: "Audi Q2 1.0 TFSI", version: null, descripcion: null, precio: 21102, anio: 2018, km: 45000, cv: 116, carroceria_portal: null, dias_publicado: null }

  it("mismo portal: mismo precio y año, km ±1.000 (cadenas con un anuncio por sucursal)", () => {
    expect(sameCar(base, { ...base, anuncio_id: "2", km: 45900 })).toBe(true)
    expect(sameCar(base, { ...base, anuncio_id: "2", km: 46100 })).toBe(false)
    expect(sameCar(base, { ...base, anuncio_id: "2", precio: 21100 })).toBe(false) // en el mismo portal, el precio tiene que ser igual
    expect(sameCar(base, { ...base, anuncio_id: "2", anio: 2017 })).toBe(false)
  })

  it("entre portales: mismo año, km ±1.000 y precio ±5 %", () => {
    expect(sameCar(base, { ...base, fuente: "wallapop", anuncio_id: "w", precio: 20200, km: 44100 })).toBe(true)
    expect(sameCar(base, { ...base, fuente: "wallapop", anuncio_id: "w", precio: 19900, km: 45500 })).toBe(false) // −5,7 %
    expect(sameCar(base, { ...base, fuente: "cochesnet", anuncio_id: "c", km: null })).toBe(false) // sin km no se junta
  })

  it("mismos km exactos y año: el mismo coche aunque el precio se separe hasta un 20 % (financiado / contado)", () => {
    const w = { ...base, fuente: "wallapop" as const, anuncio_id: "w", km: 108973, precio: 15490 }
    expect(sameCar(w, { ...base, fuente: "cochesnet", anuncio_id: "c", km: 108973, precio: 17990 })).toBe(true)
    expect(sameCar(w, { ...base, fuente: "cochesnet", anuncio_id: "c", km: 108973, precio: 19990 })).toBe(false) // +22 %
    expect(sameCar(w, { ...base, fuente: "cochesnet", anuncio_id: "c", km: 108974, precio: 17990 })).toBe(false)
  })

  it("de cada coche se queda el anuncio más reciente", () => {
    const a = { ...base }, b = { ...base, fuente: "wallapop" as const, anuncio_id: "w", precio: 20900, dias_publicado: 5 }, c = { ...base, fuente: "cochesnet" as const, anuncio_id: "c", dias_publicado: 40 }
    const dups = dedupe([a, b, c])
    expect([...dups.keys()]).toEqual([c, a])
    expect(dups.get(a)).toBe(b)
  })

  it("Audi Q2 1.0 TFSI 2018: los 3 anuncios de OcasionPlus a 21.102 € cuentan como 1", () => {
    const q2 = (p: Partial<Comparable>) => comp({ titulo: "Audi Q2 30 TFSI", version: "1.0 TFSI", carroceria: "suv", acabado: "base", cv: 116, anio: 2018, cambio: "manual", ...p })
    const ocasion = ["Las Rozas", "La Maquinista", "Paterna"].map((s, i) => q2({ fuente: "autoscout24", precio: 21102, km: 45000 + i * 300, dias_publicado: null, fecha_fiable: false, vendedor: `OCASIONPLUS ${s}`, profesional: true }))
    const otros = [17900, 18400, 18900, 19500].map((precio, i) => q2({ precio, km: 40000 + i * 6000 }))
    const target: Target = { carroceria: "suv", acabado: "base", cv: 116, anio: 2018, km: 45000, combustible: "gasolina", cambio: "manual" }
    const r = estimate(target, [...ocasion, ...otros])
    expect(r.n).toBe(5)
    expect(r.descartes?.duplicados).toBe(2)
    expect(r.decisiones.get(`autoscout24:${ocasion[1].anuncio_id}`)?.motivo).toMatch(/^duplicado de AutoScout24 21\.102 €/)
    expect(r.resumen).toMatch(/^5 comparables únicos \(Wallapop 4, AutoScout24 1; 2 duplicados quitados\)/)
  })
})

describe("anuncios que no son esa versión", () => {
  it("imitaciones y «mismo motor»", () => {
    expect(distortionReason("Volkswagen Scirocco 1.4 TSI look R")).toMatch(/^no es esa versión/)
    expect(distortionReason("Scirocco 2.0 TSI", "Equipa mismo motor R, muy bonito")).toBe("no es esa versión («equipa mismo motor»)")
    expect(distortionReason("Golf 1.6 TDI kit GTI")).toMatch(/^no es esa versión/)
    expect(distortionReason("Audi A3 réplica RS3")).toMatch(/^no es esa versión/)
    expect(distortionReason("Volkswagen Scirocco R", "No es una réplica, es un R de verdad")).toBeNull()
    expect(distortionReason("Volkswagen Scirocco R 2.0 TSI DSG")).toBeNull()
  })
  it("averiados con otras palabras", () => {
    const c = comp({ titulo: "Scirocco R para reparar" })
    expect(estimate({ carroceria: "coupe", acabado: "R", cv: 265, anio: 2013, km: 176000 }, [{ ...c, accidentado: /para reparar/.test(c.titulo) }]).decisiones.get(`wallapop:${c.anuncio_id}`)?.motivo).toMatch(/averiado/)
  })
  it("precio disparado: por encima del 160 % de la mediana (el Scirocco R a 31.000 €)", () => {
    const target: Target = { carroceria: "coupe", acabado: "R", cv: 265, anio: 2013, km: 176000 }
    const normales = [15500, 16000, 16800, 18500].map((precio, i) => comp({ precio, km: 150000 + i * 9000 }))
    const caro = comp({ fuente: "cochesnet", precio: 31000, km: 161000 })
    const r = estimate(target, [...normales, caro])
    expect(r.decisiones.get(`cochesnet:${caro.anuncio_id}`)?.motivo).toBe("precio por encima del 160 % de la mediana")
    expect(r.p75!).toBeLessThan(19000)
  })
  it("precio de relleno: menos de 3.000 €", () => {
    const c = comp({ precio: 2500 })
    const r = estimate({ carroceria: "coupe", acabado: "R", cv: 265, anio: 2013, km: 176000 }, [c])
    expect(r.decisiones.get(`wallapop:${c.anuncio_id}`)?.motivo).toBe("precio de relleno (menos de 3.000 €)")
  })
  it("categoría del motivo para el resumen", () => {
    expect(motivoCategoria("otro año (2015)")).toBe("otro año")
    expect(motivoCategoria("distorsiona el precio: volante a la derecha / importado de Reino Unido («rhd»)")).toBe("volante a la derecha")
    expect(motivoCategoria("distorsiona el precio: no es esa versión («look r»)")).toBe("no es esa versión")
    expect(motivoCategoria("profesional: con 5 particulares el precio sale solo de ellos")).toBe("profesional")
  })
})

describe("VW Scirocco R 2.0 TSI DSG, 11/2013, 176.000 km (datos del 11/12/2026)", () => {
  const target: Target = { carroceria: "coupe", acabado: "R", cv: 265, anio: 2013, km: 176000, combustible: "gasolina", cambio: "automatico" }
  // 13 R únicos entre 140.000 y 211.000 km
  const precios = [14200, 14500, 14800, 15000, 15200, 15500, 15900, 16100, 16400, 16800, 17200, 17600, 18500]
  const unicos = precios.map((precio, i) => comp({ precio, km: 146000 + i * 5000, anio: 2012 + (i % 3), fuente: i % 3 === 0 ? "autoscout24" : i % 3 === 1 ? "cochesnet" : "wallapop", fecha_fiable: i % 3 === 2 }))
  // El mismo coche publicado en otro portal (un poco más barato) y dos veces en la misma cadena
  const repetidos = [
    comp({ fuente: "wallapop", precio: Math.round(unicos[0].precio * 0.97), km: unicos[0].km! + 400, anio: unicos[0].anio, dias_publicado: 50 }),
    comp({ fuente: unicos[3].fuente, precio: unicos[3].precio, km: unicos[3].km! - 200, anio: unicos[3].anio, dias_publicado: 45 }),
  ]
  const rhd = comp({ titulo: "Volkswagen Scirocco R volante a la derecha", precio: 10990, km: 172000 })
  const mismoMotor = comp({ titulo: "Volkswagen Scirocco 2.0 TSI", descripcion: "Equipa mismo motor R, 265 cv", acabado: null, precio: 11990, km: 180000 })
  const fueraKm = [comp({ precio: 21000, km: 95000 }), comp({ precio: 12500, km: 250000 })]

  it("13 únicos, p25 ≈ 15.000 € y mediana ≈ 16.000 €; fuera el de volante a la derecha y el que «equipa mismo motor R»", () => {
    const r = estimate(target, [...unicos, ...repetidos, rhd, mismoMotor, ...fueraKm])
    expect(r.n).toBe(13)
    expect(r.p25!).toBeGreaterThanOrEqual(14800)
    expect(r.p25!).toBeLessThanOrEqual(15300)
    expect(r.mediana!).toBeGreaterThanOrEqual(15700)
    expect(r.mediana!).toBeLessThanOrEqual(16300)
    expect(r.decisiones.get(`wallapop:${rhd.anuncio_id}`)?.motivo).toMatch(/volante a la derecha/)
    expect(r.decisiones.get(`wallapop:${mismoMotor.anuncio_id}`)?.motivo).toMatch(/no es esa versión/)
    expect(r.descartes).toMatchObject({ duplicados: 2 })
    expect(r.descartes?.excluidos).toMatchObject({ "volante a la derecha": 1, "no es esa versión": 1, "km muy distintos": 2 })
    expect(r.confianza).toBe("alta")
    expect(r.resumen).toContain("13 comparables únicos (coches.net 4, Wallapop 4, AutoScout24 5; 2 duplicados quitados, 4 excluidos)")
    expect(r.resumen).toContain("coincidencia A (estricta)")
    expect(r.resumen).toMatch(/· p25 [\d.]+ € · mediana [\d.]+ € · p75 [\d.]+ €/)
    expect(r.resumen).toMatch(/días publicado \(mediana\) \d+/)
    expect(r.resumen).toContain("Excluidos: km muy distintos 2, volante a la derecha 1, no es esa versión 1")
  })
})

describe("particulares y profesionales", () => {
  const target: Target = { carroceria: "coupe", acabado: "R", cv: 265, anio: 2013, km: 176000 }
  const part = [14000, 14300, 14600, 14900, 15200].map((precio, i) => comp({ precio, km: 160000 + i * 7000, profesional: false }))
  const pro = [17000, 17400, 17800, 18200].map((precio, i) => comp({ fuente: "autoscout24", precio, km: 163000 + i * 7000, profesional: true, vendedor: "Concesionario X", fecha_fiable: false, dias_publicado: null }))

  it("con 4 o más particulares el precio sale de ellos; los profesionales se guardan para comparar", () => {
    const r = estimate(target, [...part, ...pro])
    expect(r.vendedores).toMatchObject({ base: "particulares", particulares: { n: 5 }, profesionales: { n: 4 }, sin_saber: 0 })
    expect(r.vendedores!.profesionales!.mediana!).toBeGreaterThan(r.vendedores!.particulares!.mediana!)
    expect(r.n).toBe(5)
    expect(r.mediana!).toBeLessThan(15000)
    expect(r.decisiones.get(`autoscout24:${pro[0].anuncio_id}`)?.motivo).toBe("profesional: con 5 particulares el precio sale solo de ellos")
    expect(r.resumen).toContain("Vendedor: el precio sale de los 5 particulares")
  })

  it("con menos de 4 particulares, de todos", () => {
    const r = estimate(target, [...part.slice(0, 3), ...pro])
    expect(r.vendedores?.base).toBe("todos")
    expect(r.n).toBe(7)
    expect(r.resumen).toContain("hacen falta 4 particulares")
  })

  it("se guarda en el coche, en el historial y en cada comparable", () => {
    const r = estimate(target, [...part, ...pro])
    const car: RecalcCar = { id: "s1", url: "https://x", marca: "Volkswagen", modelo: "Scirocco", version: "R", anio: 2013, km: 176000, potencia_cv: 265, precio_alemania: 9000, valor_hacienda: 30000 }
    const plan = planSalePrice(car, { target: { carroceria: "coupe", acabado: "R", cv: 265, anio: 2013, km: 176000, traccion: null, cambio: "automatico", clasificacion: "reglas" }, comparables: [...part, ...pro], peticiones: 1, avisos: [], portales_faltan: [], result: r }, DEFAULT_IMPORT_COST_SETTINGS, "boton")
    expect(plan.carPatch.precios_vendedor).toMatchObject({ base: "particulares" })
    expect(plan.historial.precios_vendedor).toMatchObject({ base: "particulares" })
    expect(plan.comparables.find(c => c.anuncio_id === pro[0].anuncio_id)).toMatchObject({ profesional: true, vendedor: "Concesionario X", usado: false })
  })

  it("cada portal: AutoScout24 y coches.net lo dicen; Wallapop se deduce", () => {
    const as24 = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { numberOfPages: 1, listings: [
      { id: "a", price: { priceRaw: 15000 }, tracking: { firstRegistration: "11-2013", mileage: "176000" }, vehicle: { make: "VW", model: "Scirocco" }, seller: { type: "Dealer", companyName: "OCASIONPLUS PATERNA" } },
      { id: "b", price: { priceRaw: 14000 }, tracking: { firstRegistration: "11-2013", mileage: "170000" }, vehicle: { make: "VW", model: "Scirocco" }, seller: { type: "PrivateSeller" } },
    ] } } })}</script>`
    expect(parseAs24(as24, null)!.listings.map(l => [l.profesional, l.vendedor])).toEqual([[true, "OCASIONPLUS PATERNA"], [false, null]])
    const data = { loaderData: { "0-100": { initialSearch: { model: { id: 8 } }, initialResults: { items: [{ id: "1", price: 15000, year: 2013, km: 176000, hp: 265, isProfessional: true }, { id: "2", price: 14000, isProfessional: false }, { id: "3", price: 14500 }] } } } }
    const cn = parseCochesNet(`<script>window.__staticRouterHydrationData = JSON.parse(${JSON.stringify(JSON.stringify(data))});</script>`)!
    expect(cn.listings.map(l => l.profesional)).toEqual([true, false, null])
    expect(wallapopProfessional({ title: "Scirocco R", description: "Vendo mi coche, siempre en garaje" })).toBe(false)
    expect(wallapopProfessional({ title: "Scirocco R", description: "Financiación a tu medida y 12 meses de garantía" })).toBe(true)
    expect(wallapopProfessional({ title: "Scirocco R", is_top_profile: { flag: true } })).toBe(true)
    expect(wallapopProfessional({ title: "Scirocco R", has_warranty: true })).toBe(true)
    const items = [1, 2].map(i => ({ id: `w${i}`, user_id: "u1", title: "Scirocco", price: { amount: 15000 }, type_attributes: {} }))
    expect(parseWallapop({ data: { section: { payload: { items } } } }).listings.every(l => l.profesional)).toBe(true)
  })
})

describe("Wallapop: zona de búsqueda", () => {
  it("toda España por defecto; Cataluña como ajuste", () => {
    expect(wallapopUrl("vw scirocco", 2013)).toContain("latitude=40.4168&longitude=-3.7038&distance=1000000")
    expect(wallapopUrl("vw scirocco", 2013, "most_relevance", undefined, "cataluna")).toContain("latitude=41.7900&longitude=1.5300&distance=170000")
    expect(normalizeSaleOptions({}, DEFAULT_OPTIONS).wallapopAmbito).toBe("espana")
    expect(normalizeSaleOptions({ wallapopAmbito: "cataluna" }, DEFAULT_OPTIONS).wallapopAmbito).toBe("cataluna")
    expect(normalizeSaleOptions({ wallapopAmbito: "marte" }, DEFAULT_OPTIONS).wallapopAmbito).toBe("espana")
  })
})

describe("coches.net: 2.ª página", () => {
  const car = { id: "s1", marca: "Volkswagen", modelo: "Scirocco", version: "R 2.0 TSI DSG", anio: 2013, km: 176000, potencia_cv: 265, combustible: "Gasolina", carroceria: "coupe" }
  const cnPage = (n: number, from: number) => {
    const items = Array.from({ length: n }, (_, i) => ({ id: String(from + i), title: "Volkswagen Scirocco R", price: 15000 + i * 50, year: 2013, km: 150000 + i * 1500, hp: 265, isProfessional: i % 2 === 0 }))
    const data = { loaderData: { "0-100": { initialSearch: { model: { id: 8 } }, initialResults: { items } } } }
    return `<script>window.__staticRouterHydrationData = JSON.parse(${JSON.stringify(JSON.stringify(data))});</script>`
  }
  const run = async (paginas: number, primera = 34) => {
    const urls: string[] = []
    const fetchText = async (url: string) => {
      urls.push(url)
      if (url.includes("coches.net")) return { status: 200, text: url.includes("pg=2") ? cnPage(10, 500) : cnPage(primera, 100) }
      return { status: 404, text: "" }
    }
    await runPipeline(car, { fetchText, cochesNet: { blocked: async () => false, markBlocked: async () => { }, paginas } })
    return urls.filter(u => u.includes("coches.net"))
  }

  it("con el botón de un coche (2 páginas) pide la 2.ª si la 1.ª sale llena", async () => {
    expect(cochesNetUrl("volkswagen/scirocco", { marca: "VW", modelo: "Scirocco", version: null, anio: 2013, carroceria: null }, 2)).toContain("?pg=2&MinYear=2011")
    const urls = await run(2)
    expect(urls.some(u => u.includes("pg=2"))).toBe(true)
  }, 30000)

  it("en «Recalcular todos» (1 página) o si la 1.ª no sale llena, no", async () => {
    expect((await run(1)).some(u => u.includes("pg=2"))).toBe(false)
    expect((await run(2, 12)).some(u => u.includes("pg=2"))).toBe(false)
  }, 30000)
})
