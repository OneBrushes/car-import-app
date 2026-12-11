// Cambio de marchas normalizado, días publicados fiables (Wallapop), anuncios que distorsionan el precio, ampliación de km,
// facilidad de venta que no se arrastra y portales que faltan.
import { describe, expect, it } from "vitest"
import { classifyTrim, distortionReason, modelMatcher, normalizeGearbox } from "./classify"
import { estimate, facilidadVenta, HIGH_KM_TOLERANCE, kmTolerance, type Comparable, type EstimateResult, type Target } from "./estimate"
import { parseAs24, parseCochesNet, parseWallapop, wallapopDays, wallapopVariantKeywords } from "./sources"
import { planSalePrice, type RecalcCar } from "./apply"
import { runPipeline } from "./pipeline"
import type { PipelineResult } from "./pipeline"
import { DEFAULT_IMPORT_COST_SETTINGS } from "../import-costs"

const DAY = 86400000
const NOW = Date.parse("2026-12-10T12:00:00Z")

describe("cambio de marchas", () => {
  it.each([
    ["Automático", "automatico"], ["Semiautomático", "automatico"], ["Semi-automatic", "automatico"], ["Automatic", "automatico"],
    ["semi automático", "automatico"], ["DSG", "automatico"], ["S tronic", "automatico"], ["PDK", "automatico"], ["tiptronic", "automatico"],
    ["Automatik", "automatico"], ["automatic", "automatico"], ["Manual", "manual"], ["manual", "manual"], ["Schaltgetriebe", "manual"],
    ["", null], [null, null], ["otro", null],
  ])("«%s» → %s", (v, out) => expect(normalizeGearbox(v as string | null)).toBe(out))

  it("Wallapop: lee type_attributes.gearbox (también «Semiautomático»)", () => {
    const { listings } = parseWallapop({ data: { section: { payload: { items: [
      { id: "a", price: { amount: 18500 }, type_attributes: { year: 2012, km: 176000, horsepower: 265, gearbox: "Semiautomático" }, created_at: NOW - 10 * DAY },
      { id: "b", price: { amount: 13800 }, type_attributes: { year: 2012, km: 173000, horsepower: 265, gearbox: "Manual" }, created_at: NOW - 3 * DAY },
    ] } } } }, NOW)
    expect(listings.map(l => normalizeGearbox(l.cambio_portal))).toEqual(["automatico", "manual"])
  })

  it("AutoScout24: lee vehicle.transmission", () => {
    const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { numberOfPages: 1, listings: [
      { id: "x", price: { priceRaw: 16000 }, tracking: { firstRegistration: "03-2011", mileage: "210000" }, vehicle: { make: "Volkswagen", model: "Scirocco", modelVersionInput: "2.0 TSI R", transmission: "automatic", fuel: "Gasolina" }, vehicleDetails: [{ data: "195 kW (265 CV)" }] },
    ] } } })}</script>`
    const l = parseAs24(html, "coupe")!.listings[0]
    expect(normalizeGearbox(l.cambio_portal)).toBe("automatico")
    expect(l.fecha_fiable).toBe(false)
    expect(l.dias_publicado).toBeNull()
  })
})

describe("días publicados", () => {
  it("Wallapop: created_at en milisegundos → días desde la creación real (fiable)", () => {
    expect(wallapopDays(NOW - 10 * DAY - 3600_000, NOW)).toEqual({ dias_publicado: 10, fecha_fiable: true })
    expect(wallapopDays(NOW + DAY, NOW)).toEqual({ dias_publicado: 0, fecha_fiable: true })
    expect(wallapopDays(null, NOW)).toEqual({ dias_publicado: null, fecha_fiable: false })
    expect(wallapopDays("no", NOW)).toEqual({ dias_publicado: null, fecha_fiable: false })
    const { listings } = parseWallapop({ data: { section: { payload: { items: [{ id: "a", price: { amount: 1000 }, type_attributes: {}, created_at: NOW - 258 * DAY }] } } } }, NOW)
    expect(listings[0]).toMatchObject({ dias_publicado: 258, fecha_fiable: true })
  })

  it("coches.net: la fecha se reinicia al renovar el anuncio → poco fiable", () => {
    const data = { loaderData: { x: { initialSearch: { model: { id: 8 } }, initialResults: { items: [{ id: "1", title: "VW Scirocco", price: 15000, year: 2012, km: 180000, hp: 265, creationDate: "2026-12-06T12:00:00Z" }] } } } }
    const html = `<script>window.__staticRouterHydrationData = JSON.parse(${JSON.stringify(JSON.stringify(data))});</script>`
    const l = parseCochesNet(html, NOW)!.listings[0]
    expect(l.dias_publicado).toBe(4)
    expect(l.fecha_fiable).toBe(false)
  })
})

describe("anuncios que distorsionan el precio", () => {
  it.each([
    ["Golf R volante a la derecha", "volante a la derecha"],
    ["Importado de UK, RHD", "volante a la derecha"],
    ["Coche del Reino Unido con papeles", "volante a la derecha"],
    ["Scirocco R stage 2 400cv", "modificado"],
    ["Reprogramado a 320 cv", "modificado"],
    ["Lleva roscadas KW y llantas", "modificado"],
    ["coilovers + downpipe", "modificado"],
    ["Escape Milltek completo", "modificado"],
    ["con chip de potencia", "modificado"],
    ["Escape Remus", "modificado"],
  ])("«%s» → %s", (text, kind) => expect(distortionReason("VW Scirocco", null, text)).toContain(kind))

  it.each([
    "Scirocco R 2.0 TSI DSG, libro de revisiones",
    "Dos llaves con chip, ITV pasada",
    "Golf R Performance con escape Akrapovic de serie",
    "Akrapovic original de fábrica (Performance Pack)",
  ])("«%s» → sirve", text => expect(distortionReason("VW Golf R", null, text)).toBeNull())

  it.each([
    ["Volkswagen Scirocco R 2.0 TSI DSG", "R"], ["2.0 TSi 265 R 3p DSG6", "R"], ["VW SCIROCCO R 2.0 265CV DSG", "R"],
    ["Scirocco R-Line 1.4 TSI", "R-Line"], ["2.0 TSI 220 BMT R-Line 3p", "R-Line"], ["Volkswagen Scirocco 2012", null],
  ])("acabado de la versión R: «%s» → %s", (t, out) => expect(classifyTrim(t)).toBe(out))

  it("«SciroccoR» todo junto es el mismo modelo", () => {
    const same = modelMatcher("Volkswagen", "Scirocco", "R 2.0 TSI DSG")
    expect(same("Volkswagen SciroccoR 2.0TSI 280cv DSG")).toBe(true)
    expect(same("Volkswagen Golf R")).toBe(false)
  })
})

// --- estimate ---------------------------------------------------------------------------------------------------------------

const target: Target = { carroceria: "coupe", acabado: "base", cv: 265, anio: 2013, km: 176000, combustible: "gasolina", cambio: "automatico" }
let seq = 0
const comp = (p: Partial<Comparable>): Comparable => ({
  fuente: "wallapop", anuncio_id: String(++seq), url: `https://es.wallapop.com/item/${seq}`, titulo: "Volkswagen Scirocco R", version: "2.0 TSi 265 R 3p DSG6",
  descripcion: null, precio: 16000 + seq * 37, anio: 2013, km: 176000, cv: 265, carroceria_portal: null, dias_publicado: 30, fecha_fiable: true,
  carroceria: "coupe", acabado: null, accidentado: false, renting: false, clasificacion_fuente: "reglas", combustible: "gasolina", cambio: "automatico", ...p,
})

describe("filtro de comparables", () => {
  it("cambio: descarta solo si se saben los dos y no coinciden", () => {
    const manual = comp({ cambio: "manual", precio: 13800 })
    const unknown = comp({ cambio: null, precio: 16500 })
    const r = estimate(target, [manual, unknown, comp({ precio: 18500 }), comp({ precio: 17000 }), comp({ precio: 16000 })])
    expect(r.decisiones.get(`wallapop:${manual.anuncio_id}`)).toMatchObject({ usado: false, motivo: "otro cambio (manual)" })
    expect(r.decisiones.get(`wallapop:${unknown.anuncio_id}`)?.usado).toBe(true)
    // Un coche sin cambio conocido no filtra por cambio
    const r2 = estimate({ ...target, cambio: null }, [manual, comp({}), comp({}), comp({})])
    expect(r2.decisiones.get(`wallapop:${manual.anuncio_id}`)?.usado).toBe(true)
  })

  it("los que distorsionan el precio quedan fuera con el motivo", () => {
    const rhd = comp({ distorsion: "volante a la derecha / importado de Reino Unido («rhd»)" })
    const r = estimate(target, [rhd, comp({}), comp({}), comp({}), comp({})])
    expect(r.decisiones.get(`wallapop:${rhd.anuncio_id}`)).toMatchObject({ usado: false, motivo: "distorsiona el precio: volante a la derecha / importado de Reino Unido («rhd»)" })
  })

  it("con menos de 5 comparables a ±20 % de km, amplía a ±25 % y lo dice en el resumen", () => {
    expect(kmTolerance(176000, 35000)).toBe(Math.round(176000 * HIGH_KM_TOLERANCE))
    const cerca = [comp({ km: 176000 }), comp({ km: 190000 }), comp({ km: 160000 })]
    const lejos = [comp({ km: 139000 }), comp({ km: 138000 }), comp({ km: 216000 })] // fuera a ±20 % (35.200), dentro a ±25 % (44.000)
    const r = estimate(target, [...cerca, ...lejos])
    expect(r.km_ampliado).toBe(true)
    expect(r.n).toBe(6)
    expect(r.resumen).toContain("ampliado a ±25 % km por falta de anuncios")
    // Caso del Scirocco: 4 a ±20 % (se paraba ahí) y 2 más a ±25 % → se amplía a 6
    const r4 = estimate(target, [...cerca, comp({ km: 200000 }), comp({ km: 139990 }), comp({ km: 140000 })])
    expect(r4.km_ampliado).toBe(true)
    expect(r4.n).toBe(6)
    // Con bastantes a ±20 %, no se amplía
    const r2 = estimate(target, [...cerca, comp({ km: 170000 }), comp({ km: 185000 }), ...lejos])
    expect(r2.km_ampliado).toBe(false)
    expect(r2.n).toBe(5)
  })
})

describe("días publicado y facilidad de venta", () => {
  it("la mediana de días solo cuenta anuncios con fecha fiable (Wallapop) y guarda cuántos", () => {
    const r = estimate(target, [
      comp({ dias_publicado: 10, precio: 16000 }), comp({ dias_publicado: 20, precio: 16500 }), comp({ dias_publicado: 30, precio: 17000 }),
      comp({ fuente: "cochesnet", dias_publicado: 1, fecha_fiable: false, precio: 17500, km: 168000 }), comp({ fuente: "cochesnet", dias_publicado: 2, fecha_fiable: false, precio: 18000, km: 184000 }),
      comp({ fuente: "autoscout24", dias_publicado: null, fecha_fiable: false, precio: 18500, km: 190000 }),
    ])
    expect(r.dias_mediana).toBe(20)
    expect(r.dias_n).toBe(3)
  })

  it("con pocos datos también da una facilidad, estimada", () => {
    // 1 o 2 anuncios con fecha: su mediana, pero entre 2 y 4
    expect(facilidadVenta(4, 2)).toMatchObject({ facilidad: 2, estimada: true, motivo: expect.stringMatching(/^Estimada con pocos datos: 4 días/) })
    expect(facilidadVenta(200, 1)).toMatchObject({ facilidad: 4, estimada: true })
    expect(facilidadVenta(40, 2)).toMatchObject({ facilidad: 3, estimada: true })
    // Ninguno con fecha: por cuántos parecidos hay a la venta
    expect(facilidadVenta(null, 0, 12)).toMatchObject({ facilidad: 3, estimada: true, motivo: expect.stringContaining("12 anuncio(s) parecido(s) a la venta en España (hay mercado)") })
    expect(facilidadVenta(null, 0, 1)).toMatchObject({ facilidad: 4, estimada: true, motivo: expect.stringContaining("mercado pequeño") })
    expect(facilidadVenta(null, 0)).toMatchObject({ facilidad: 4, estimada: true })
  })

  it("estimate da siempre facilidad aunque no haya fechas (sin fecha fiable = estimada)", () => {
    const r = estimate(target, [comp({ precio: 16000 }), comp({ precio: 16500 }), comp({ precio: 17000 })].map(c => ({ ...c, fecha_fiable: false, dias_publicado: null })))
    expect(r.facilidad_venta).not.toBeNull()
    expect(r.facilidad_estimada).toBe(true)
  })

  it("nunca «fácil» (1) con menos de 5 anuncios con fecha fiable", () => {
    expect(facilidadVenta(4, 4)).toMatchObject({ facilidad: 2, estimada: false })
    expect(facilidadVenta(4, 5).facilidad).toBe(1)
    expect(facilidadVenta(90, 6)).toMatchObject({ facilidad: 4, motivo: "Días publicado (mediana): 90 días en 6 anuncios activos de Wallapop parecidos" })
  })
})

// --- planSalePrice ----------------------------------------------------------------------------------------------------------

const car: RecalcCar = {
  id: "s1", url: "https://example.com/s", marca: "Volkswagen", modelo: "Scirocco", version: "R 2.0 TSI DSG", anio: 2013, km: 176000,
  potencia_cv: 265, precio_alemania: 12000, valor_hacienda: 30000, precio_venta_estimado_espana: 17000, precio_venta_fuente: "manual", beneficio: 1000,
  facilidad_venta: 1, facilidad_venta_motivo: "Los comparables llevan 4 días publicados (mediana de 4 anuncios en España)",
}
function pipeline(extra: Partial<EstimateResult> = {}, portales_faltan: string[] = []): PipelineResult {
  return {
    target: { carroceria: "coupe", acabado: "base", cv: 265, anio: 2013, km: 176000, traccion: null, cambio: "automatico", clasificacion: "reglas" },
    comparables: [], peticiones: 3, avisos: [], portales_faltan,
    result: {
      precio: 16400, precio_pedido: 17263, confianza: "media", n: 5, p25: 15900, mediana: 16980, p75: 18500, dias_mediana: null, dias_n: 0,
      km_ampliado: false, euros_km: null, nivel: 3, facilidad_venta: null, facilidad_motivo: "Sin datos suficientes: 0 anuncio(s) de Wallapop con fecha (hacen falta 3)",
      resumen: "5 comparables", decisiones: new Map(), equipamiento: null, ...extra,
    },
  }
}

describe("facilidad de venta en el recálculo", () => {
  const conDatos = { dias_mediana: 90, dias_n: 7, facilidad_venta: 4, facilidad_motivo: "Días publicado (mediana): 90 días en 7 anuncios activos de Wallapop parecidos" }

  it("sin datos: deja la que había (de un recálculo anterior) y el resumen lo dice", () => {
    const plan = planSalePrice(car, pipeline(), DEFAULT_IMPORT_COST_SETTINGS, "boton")
    expect(plan.carPatch.facilidad_venta).toBeUndefined()
    expect(plan.carPatch.facilidad_venta_motivo).toBeUndefined()
    expect(plan.carPatch.resumen_comparables).toBe("5 comparables\nDías publicado: pocos datos (0 anuncio(s) de Wallapop con fecha); se queda la facilidad anterior")
    expect(plan.carPatch).toMatchObject({ dias_publicado_mediana: null, dias_publicado_n: 0 })
  })

  it("sin datos: deja la de Claude (caso del A35: tenía 3 y quedaba vacía)", () => {
    const claude = { ...car, facilidad_venta: 3, facilidad_venta_motivo: "A35 con techo panorámico pero 142.000 km", facilidad_venta_fuente: "claude" as const }
    const plan = planSalePrice(claude, pipeline(), DEFAULT_IMPORT_COST_SETTINGS, "boton")
    expect(plan.carPatch.facilidad_venta).toBeUndefined()
    expect(plan.carPatch.facilidad_venta_fuente).toBeUndefined()
    expect(plan.carPatch.resumen_comparables).toContain("se queda la facilidad anterior")
  })

  const estimada = { dias_mediana: 200, dias_n: 1, facilidad_venta: 4, facilidad_estimada: true, facilidad_motivo: "Estimada con pocos datos: 200 días publicado (mediana) en 1 anuncio(s) de Wallapop parecidos (con 3 o más sería fiable)" }

  it("pocos datos: la estimada no pisa la de Claude ni la manual (con o sin columna de fuente)", () => {
    const casos = [
      { facilidad_venta_fuente: "claude" as const, facilidad_venta_motivo: "Modelo muy buscado" },
      { facilidad_venta_fuente: "manual" as const, facilidad_venta_motivo: "Los comparables llevan 4 días" },
      { facilidad_venta_motivo: "A35 con techo panorámico pero 142.000 km" }, // sin el SQL de la fuente: se mira el motivo
    ]
    for (const c of casos) {
      const plan = planSalePrice({ ...car, facilidad_venta: 2, ...c }, pipeline(estimada), DEFAULT_IMPORT_COST_SETTINGS, "boton")
      expect(plan.carPatch.facilidad_venta).toBeUndefined()
      expect(plan.carPatch.resumen_comparables).toContain("pocos datos (1 anuncio(s) de Wallapop con fecha); se queda la facilidad anterior")
    }
  })

  it("pocos datos: la estimada sustituye a la de otro recálculo y rellena la que falta", () => {
    for (const c of [{ facilidad_venta: 1 }, { facilidad_venta: 1, facilidad_venta_fuente: "recalculo" as const }, { facilidad_venta: null, facilidad_venta_motivo: "Modelo muy buscado" }]) {
      const plan = planSalePrice({ ...car, ...c }, pipeline(estimada), DEFAULT_IMPORT_COST_SETTINGS, "boton")
      expect(plan.carPatch).toMatchObject({ facilidad_venta: 4, facilidad_venta_fuente: "recalculo", facilidad_venta_motivo: expect.stringMatching(/^Estimada con pocos datos/) })
    }
  })

  it("sin datos y sin facilidad anterior: vacía con «sin datos suficientes»", () => {
    const plan = planSalePrice({ ...car, facilidad_venta: null, facilidad_venta_motivo: null }, pipeline(), DEFAULT_IMPORT_COST_SETTINGS, "boton")
    expect(plan.carPatch.facilidad_venta).toBeNull()
    expect(plan.carPatch.facilidad_venta_motivo).toMatch(/^Sin datos suficientes/)
    expect(plan.carPatch.facilidad_venta_fuente).toBeNull()
  })

  it("con datos: la del recálculo, aunque la anterior fuera de Claude o manual", () => {
    for (const fuente of ["claude", "manual", "recalculo"] as const) {
      const plan = planSalePrice({ ...car, facilidad_venta: 2, facilidad_venta_motivo: "Modelo muy buscado", facilidad_venta_fuente: fuente }, pipeline(conDatos), DEFAULT_IMPORT_COST_SETTINGS, "boton")
      expect(plan.carPatch).toMatchObject({ facilidad_venta: 4, facilidad_venta_fuente: "recalculo", dias_publicado_mediana: 90, dias_publicado_n: 7 })
      expect(plan.carPatch.resumen_comparables).toBe("5 comparables")
    }
  })

  it("precio manual: solo se actualiza la propuesta", () => {
    const plan = planSalePrice(car, pipeline(), DEFAULT_IMPORT_COST_SETTINGS, "boton")
    expect(plan.carPatch.precio_venta_estimado_espana).toBeUndefined()
    expect(plan.carPatch.precio_venta_propuesto).toBe(16400)
  })

  it("guarda los portales que faltaron", () => {
    expect(planSalePrice(car, pipeline({}, ["coches.net"]), DEFAULT_IMPORT_COST_SETTINGS, "boton").carPatch.portales_faltan).toEqual(["coches.net"])
    expect(planSalePrice(car, pipeline(), DEFAULT_IMPORT_COST_SETTINGS, "boton").carPatch.portales_faltan).toBeNull()
  })
})

// --- pipeline: portal bloqueado y búsqueda extra en Wallapop ---------------------------------------------------------------

function wallapopJson(items: { id: string; cv: number; km?: number; precio?: number; gearbox?: string }[], next?: string) {
  return JSON.stringify({
    data: { section: { payload: { items: items.map(i => ({
      id: i.id, title: "Volkswagen Scirocco", price: { amount: i.precio ?? 17000 }, created_at: NOW - 20 * DAY,
      type_attributes: { year: 2013, km: i.km ?? 176000, horsepower: i.cv, gearbox: i.gearbox ?? "Semiautomático", engine: "gasoline", version: i.cv > 250 ? "2.0 TSi 265 R 3p DSG6" : "1.4 TSi 122 3p" },
    })) } } },
    meta: next ? { next_page: next } : {},
  })
}

describe("pipeline", () => {
  const car = { id: "s1", marca: "Volkswagen", modelo: "Scirocco", version: "R 2.0 TSI DSG", anio: 2013, km: 176000, potencia_cv: 265, combustible: "Gasolina", carroceria: "coupe" }

  it("un portal bloqueado deja la confianza en «baja» y dice qué faltó", async () => {
    const urls: string[] = []
    const fetchText = async (url: string) => {
      urls.push(url)
      if (url.includes("wallapop")) return { status: 200, text: wallapopJson(Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, cv: 265, km: 170000 + i * 2000, precio: 16000 + i * 300 }))) }
      if (url.includes("coches.net")) return { status: 403, text: "" }
      return { status: 404, text: "" }
    }
    const blocked: string[] = []
    const r = await runPipeline(car, { fetchText, cochesNet: { blocked: async () => false, markBlocked: async () => { blocked.push("x") } } })
    // AutoScout24 da 404 (no encuentra el modelo): también cuenta como portal que falta
    expect(r.portales_faltan).toEqual(["AutoScout24", "coches.net"])
    expect(r.result.n).toBeGreaterThanOrEqual(8)
    expect(r.result.confianza).toBe("baja")
    expect(r.result.resumen).toContain("Resultado incompleto: faltó AutoScout24 y coches.net")
    expect(blocked).toHaveLength(1)
  }, 30000)

  it("pocos anuncios con la potencia del coche: búsqueda extra de la variante, de más caro a más barato, sin repetir anuncios", async () => {
    const urls: string[] = []
    const fetchText = async (url: string) => {
      urls.push(url)
      if (url.includes("wallapop")) {
        const u = new URL(url)
        if (u.searchParams.get("order_by") === "price_high_to_low") {
          return { status: 200, text: wallapopJson([{ id: "b1", cv: 122 }, ...Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, cv: 265 }))]) }
        }
        return { status: 200, text: wallapopJson([{ id: "b1", cv: 122 }, { id: "b2", cv: 122 }, { id: "b3", cv: 160 }, { id: "r0", cv: 265 }]) }
      }
      return { status: 404, text: "" }
    }
    const r = await runPipeline(car, { fetchText })
    const extra = urls.filter(u => u.includes("price_high_to_low"))
    expect(extra.length).toBeGreaterThan(0)
    expect(new URL(extra[0]).searchParams.get("keywords")).toBe("scirocco r")
    const ids = r.comparables.filter(c => c.fuente === "wallapop").map(c => c.anuncio_id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.filter(id => id.startsWith("r"))).toHaveLength(6)
    expect(wallapopVariantKeywords({ modelo: "Scirocco", version: "R 2.0 TSI DSG" })).toBe("scirocco r")
    expect(wallapopVariantKeywords({ modelo: "Golf", version: "2.0 TDI Highline" })).toBeNull()
  }, 30000)
})
