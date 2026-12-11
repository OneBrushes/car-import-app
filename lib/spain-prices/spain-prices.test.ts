import { describe, expect, it } from "vitest"
import { classifyBody, classifyText, classifyTrim, mergeClassification, modelMatcher, normalizeAiTrim } from "./classify"
import { estimate, facilidadPorDias, kmSlope, weightedPercentile, type Comparable } from "./estimate"
import { as24ModelSlugs, engineToken, parseWallapop, wallapopKeywords } from "./sources"
import { costUsd, parseAnswer } from "./ai"

describe("carrocería", () => {
  it.each([
    ["Mercedes Clase C C 220 d Estate AMG Line 9G-Tronic", "familiar"],
    ["Mercedes-Benz Clase C C 220 d 4MATIC Estate", "familiar"],
    ["Mercedes Clase C C 220 d AMG Line Night Edition 9G-Tronic", "berlina"],
    ["Audi Q3 Sportback 40 TDI quattro S line Black", "suv_coupe"],
    ["Audi Q3 35 TDI Advanced S tronic", "suv"],
    ["Audi A3 Sportback 35 TFSI S line", "compacto"],
    ["Audi A5 Sportback 40 TDI", "berlina"],
    ["Audi A4 Avant 40 TDI S line", "familiar"],
    ["BMW Serie 3 320d Touring M Sport", "familiar"],
    ["BMW Serie 3 320d M Sport", "berlina"],
    ["BMW X4 xDrive20d M Sport", "suv_coupe"],
    ["Seat León ST 2.0 TDI FR", "familiar"],
    ["Volkswagen Golf GTI Clubsport", "compacto"],
    ["Mercedes C 220 d Coupé AMG Line", "coupe"],
    ["BMW Serie 4 Cabrio 420i", "cabrio"],
  ])("%s → %s", (text, body) => expect(classifyBody(text)).toBe(body))
})

describe("acabado", () => {
  it.each([
    ["C 220 d Estate AMG Line 9G-Tronic", "AMG Line"],
    ["Q3 Sportback 40 TDI quattro S line Black", "S line"],
    ["Q3 35 TDI Black line S tronic", "S line"],
    ["320d M Sportpaket", "M Sport"],
    ["Golf 2.0 TSI R-Line", "R-Line"],
    ["León 1.5 TSI FR", "FR"],
    ["C 220 d Estate Avantgarde", "Avantgarde"],
    ["C 220 d Estate 9G-Tronic", null],
  ])("%s → %s", (text, trim) => expect(classifyTrim(text)).toBe(trim))

  it("la IA devuelve el acabado con sus palabras y se normaliza", () => {
    expect(normalizeAiTrim("ninguno")).toBe("base")
    expect(normalizeAiTrim("desconocido")).toBeNull()
    expect(normalizeAiTrim("Paquete AMG Line exterior")).toBe("AMG Line")
  })

  it("accidentados, piezas y renting", () => {
    expect(classifyText("Vendo para piezas, motor roto").accidentado).toBe(true)
    expect(classifyText("Renting 399 €/mes sin entrada").renting).toBe(true)
    expect(classifyText("Impecable, libro de revisiones").accidentado).toBe(false)
  })

  it("la IA rellena lo que faltaba, nunca contradice una regla clara", () => {
    const rules = classifyText("Mercedes C 220 d Estate")
    const merged = mergeClassification(rules, { carroceria: "berlina", acabado: "AMG Line", seguridad: "media" }, "haiku")
    expect(merged.carroceria).toBe("familiar")
    expect(merged.acabado).toBe("AMG Line")
    expect(merged.fuente).toBe("haiku")
  })
})

describe("mismo modelo", () => {
  it("un Clase C no se mezcla con un CLA ni con un Clase E", () => {
    const m = modelMatcher("Mercedes-Benz", "Clase C", "C 220 d Estate AMG Line")
    expect(m("Mercedes-Benz Clase C C 220 d Estate")).toBe(true)
    expect(m("Mercedes-Benz Clase C Estate 220 d 143 kW (194 CV)")).toBe(true)
    expect(m("Mercedes-Benz C 220 Estate 220d 9G-Tronic")).toBe(true)
    expect(m("Mercedes-Benz CLA CLA 220 D DCT Shooting Brake")).toBe(false)
    expect(m("Mercedes-Benz Clase E E 220 d Estate")).toBe(false)
  })
  it("resto de marcas: las palabras del modelo", () => {
    const q3 = modelMatcher("Audi", "Q3 Sportback", "Q3 Sportback 40 TDI")
    expect(q3("Audi Q3 Sportback 40 TDI S line")).toBe(true)
    expect(q3("Audi Q5 Sportback 40 TDI")).toBe(false)
    const s3 = modelMatcher("BMW", "Serie 3", "320d Touring")
    expect(s3("BMW Serie 3 320d Touring")).toBe(true)
    expect(s3("BMW 320d Touring M Sport")).toBe(true)
    expect(s3("BMW 520d Touring")).toBe(false)
  })
})

describe("fuentes", () => {
  it("motor corto y palabras de búsqueda", () => {
    expect(engineToken("C 220 d Estate AMG Line 9G-Tronic (194 CV)")).toBe("C 220 d")
    expect(engineToken("Q3 Sportback 40 TDI quattro S line (200 CV)")).toBe("40 TDI")
    expect(engineToken("320d Touring M Sport")).toBe("320 d")
    expect(wallapopKeywords({ marca: "Mercedes-Benz", modelo: "Clase C", version: "C 220 d Estate AMG Line", anio: 2019, carroceria: "familiar" }))
      .toEqual(["mercedes c 220 d estate", "mercedes c 220 d familiar"])
    expect(wallapopKeywords({ marca: "Audi", modelo: "Q3 Sportback", version: "Q3 Sportback 40 TDI quattro", anio: 2023, carroceria: "suv_coupe" }))
      .toEqual(["audi q3 40 tdi sportback"])
  })

  it("rutas de AutoScout24", () => {
    expect(as24ModelSlugs({ marca: "Mercedes-Benz", modelo: "Clase C", version: "C 220 d Estate", anio: 2019, carroceria: "familiar" })[0]).toBe("mercedes-benz/c-220")
    expect(as24ModelSlugs({ marca: "Audi", modelo: "Q3 Sportback", version: "Q3 Sportback 40 TDI", anio: 2023, carroceria: "suv_coupe" })).toContain("audi/q3")
  })

  it("lee Wallapop (precio, año, km, CV, días publicado)", () => {
    const now = Date.UTC(2026, 10, 30)
    const r = parseWallapop({
      data: { section: { payload: { items: [{
        id: "abc", title: "Mercedes-Benz Clase C C 220 d 4MATIC Estate", description: "Muy cuidado", price: { amount: 27990 },
        web_slug: "mercedes-c-220-d-123", created_at: now - 20 * 86400000,
        type_attributes: { year: 2019, km: 41437, horsepower: 194, version: "C 220 d 4MATIC Estate" },
      }, { id: "x", price: { amount: 0 } }] } } }, meta: { next_page: "tok" },
    }, now)
    expect(r.nextPage).toBe("tok")
    expect(r.listings).toHaveLength(1)
    expect(r.listings[0]).toMatchObject({ precio: 27990, anio: 2019, km: 41437, cv: 194, dias_publicado: 20, url: "https://es.wallapop.com/item/mercedes-c-220-d-123" })
  })
})

const comp = (o: Partial<Comparable>, i: number): Comparable => ({
  fuente: "wallapop", anuncio_id: String(i), url: `https://x/${i}`, titulo: "t", version: null, descripcion: null,
  precio: 25000, anio: 2019, km: 100000, cv: 194, carroceria_portal: null, dias_publicado: 20,
  carroceria: "familiar", acabado: "AMG Line", accidentado: false, renting: false, clasificacion_fuente: "reglas", ...o,
})

describe("cálculo", () => {
  it("percentiles ponderados y recta de km", () => {
    expect(weightedPercentile([1, 2, 3, 4].map(v => ({ v, w: 1 })), 0.5)).toBe(2.5)
    expect(weightedPercentile([{ v: 10, w: 1 }, { v: 20, w: 3 }], 0.5)).toBe(20)
    const slope = kmSlope([60000, 80000, 100000, 120000].map(km => ({ km, precio: 30000 - km * 0.1, w: 1 })))
    expect(slope).toBeCloseTo(-0.1, 5)
    expect(kmSlope([{ km: 1, precio: 1, w: 1 }])).toBeNull()
  })

  it("solo misma carrocería y acabado; quita duplicados, accidentados y precios absurdos", () => {
    const target = { carroceria: "familiar" as const, acabado: "AMG Line", cv: 194, anio: 2019, km: 100000 }
    const list = [
      ...[24000, 25000, 26000, 27000, 25500].map((precio, i) => comp({ precio, km: 90000 + i * 5000 }, i)),
      comp({ precio: 25000, km: 90000 }, 10), // duplicado del primero (mismo precio no, pero mismo año y km → no; este es distinto precio)
      comp({ carroceria: "berlina", precio: 30000 }, 20),
      comp({ acabado: "Avantgarde", precio: 23000 }, 21),
      comp({ accidentado: true, precio: 12000 }, 22),
      comp({ precio: 9000 }, 23),
      comp({ precio: 24000, km: 90000 }, 24), // duplicado exacto del primero
    ]
    const r = estimate(target, list)
    expect(r.decisiones.get("wallapop:20")).toMatchObject({ usado: false, motivo: expect.stringMatching(/carrocería/) })
    expect(r.decisiones.get("wallapop:21")).toMatchObject({ usado: false, motivo: expect.stringMatching(/acabado/) })
    expect(r.decisiones.get("wallapop:22")?.motivo).toMatch(/accidentado/)
    expect(r.decisiones.get("wallapop:23")?.motivo).toMatch(/60 %/)
    expect(r.decisiones.get("wallapop:24")?.motivo).toMatch(/duplicado/)
    expect(r.n).toBe(6)
    expect(r.confianza).toBe("media")
    expect(r.nivel).toBe(1)
    // entre p25 y mediana, menos el 5 % de negociación
    expect(r.precio).toBeGreaterThan(r.p25! * 0.9)
    expect(r.precio).toBeLessThan(r.mediana!)
  })

  it("amplía si hay pocos y marca confianza baja sin acabado", () => {
    const target = { carroceria: "familiar" as const, acabado: "AMG Line", cv: 194, anio: 2019, km: 100000 }
    const list = [0, 1, 2, 3, 4].map(i => comp({ acabado: "Avantgarde", precio: 22000 + i * 500 }, i))
    const r = estimate(target, list)
    expect(r.nivel).toBe(4)
    expect(r.confianza).toBe("baja")
  })

  it("acepta los de acabado sin indicar antes que los de otro acabado (confianza como mucho media)", () => {
    const target = { carroceria: "familiar" as const, acabado: "AMG Line", cv: 194, anio: 2019, km: 100000 }
    const list = [
      ...Array.from({ length: 9 }, (_, i) => comp({ acabado: null, precio: 24000 + i * 300, km: 90000 + i * 2000 }, i)),
      comp({ acabado: "Avantgarde", precio: 20000 }, 50),
    ]
    const r = estimate(target, list)
    expect(r.nivel).toBe(2)
    expect(r.n).toBe(9)
    expect(r.confianza).toBe("media")
    expect(r.decisiones.get("wallapop:50")?.motivo).toMatch(/otro acabado/)
  })

  it("descarta otro modelo y no deja que el ajuste por km saque el precio por encima del p75", () => {
    const target = { carroceria: "familiar" as const, acabado: "AMG Line", cv: 194, anio: 2019, km: 70000 }
    const list = [...[0, 1, 2, 3, 4].map(i => comp({ precio: 26000 - i * 1000, km: 80000 + i * 10000 }, i)), comp({ otro_modelo: true }, 9)]
    const r = estimate(target, list)
    expect(r.decisiones.get("wallapop:9")?.motivo).toBe("otro modelo")
    expect(r.precio_pedido).not.toBeNull()
    expect(r.precio_pedido).toBeLessThanOrEqual(r.p75!)
  })

  it("los anuncios de más de 60 días pesan la mitad", () => {
    const target = { carroceria: "familiar" as const, acabado: "AMG Line", cv: 194, anio: 2019, km: 100000 }
    const r = estimate(target, [comp({ dias_publicado: 90, km: 100500 }, 1), ...[2, 3, 4, 5].map(i => comp({ km: 90000 + i * 3000 }, i))])
    expect(r.decisiones.get("wallapop:1")?.peso).toBe(0.5)
    expect(r.decisiones.get("wallapop:2")?.peso).toBe(1)
  })

  it("facilidad de venta por días y coste de la IA", () => {
    expect([10, 25, 50, 100, 200, null].map(facilidadPorDias)).toEqual([1, 2, 3, 4, 5, null])
    expect(costUsd("claude-haiku-5-5", 1_000_000, 0)).toBeCloseTo(0.1)
    expect(costUsd("claude-sonnet-5-5", 0, 1_000_000, true)).toBeCloseTo(5)
  })

  it("lee la respuesta JSON de la IA", () => {
    const ok = parseAnswer({ stop_reason: "end_turn", content: [{ type: "text", text: '{"carroceria":"familiar","acabado":"AMG Line","traccion":"2wd","cambio":"automatico","accidentado":false,"seguridad":"alta"}', citations: null }] } as any)
    expect(ok).toMatchObject({ carroceria: "familiar", acabado: "AMG Line", traccion: null, cambio: "automatico", seguridad: "alta" })
    expect(parseAnswer({ stop_reason: "refusal", content: [] } as any)).toBeNull()
  })
})

describe("combustible", () => {
  it("del portal o de la versión", async () => {
    const { classifyFuel } = await import("./classify")
    expect(classifyFuel("Diesel")).toBe("diesel")
    expect(classifyFuel("Diésel")).toBe("diesel")
    expect(classifyFuel("Q3 Sportback 40 TDI quattro")).toBe("diesel")
    expect(classifyFuel("C 220 d Estate")).toBe("diesel")
    expect(classifyFuel("Q3 Sportback 40 TFSI quattro")).toBe("gasolina")
    expect(classifyFuel("Q3 Sportback 45 TFSI e")).toBe("hibrido")
    expect(classifyFuel("C 220 d Mild-Hybrid")).toBe("diesel")
    expect(classifyFuel("320d Touring")).toBe("diesel")
  })
  it("descarta otro combustible", () => {
    const target = { carroceria: "familiar" as const, acabado: "AMG Line", cv: 194, anio: 2019, km: 100000, combustible: "diesel" as const }
    const r = estimate(target, [comp({ combustible: "gasolina" }, 1)])
    expect(r.decisiones.get("wallapop:1")?.motivo).toMatch(/combustible/)
  })
})

describe("microhíbridos", () => {
  it("Wallapop llama Hybrid a un C 220 d de 48 V: es diésel, pero mild hybrid", async () => {
    const { listingFuel } = await import("./classify")
    expect(listingFuel("Hybrid", "Mercedes-Benz Clase C C 220 d")).toEqual({ combustible: "diesel", mhev: true })
    expect(listingFuel("Hybrid", "Mercedes-Benz Clase C C 300 e")).toEqual({ combustible: "hibrido", mhev: false })
    expect(listingFuel("Diesel", "Mercedes-Benz Clase C C 220 d")).toEqual({ combustible: "diesel", mhev: false })
  })
  it("un coche que no es mild hybrid no se compara con los que sí (otra generación) salvo en el último nivel", () => {
    const target = { carroceria: "familiar" as const, acabado: "AMG Line", cv: 194, anio: 2019, km: 100000, combustible: "diesel" as const, mhev: false }
    const r = estimate(target, [comp({ mhev: true, km: 100500 }, 1), ...[2, 3, 4, 5].map(i => comp({ km: 90000 + i * 3000 }, i))])
    expect(r.decisiones.get("wallapop:1")?.motivo).toMatch(/mild hybrid/)
  })
})

describe("IA: solo Haiku", () => {
  it("aunque Haiku dude (seguridad baja) no se llama a Sonnet", async () => {
    const { classifyWithAI, HAIKU } = await import("./ai")
    const calls: string[] = []
    const answer = { carroceria: "familiar", acabado: "AMG Line", traccion: null, cambio: null, accidentado: false, seguridad: "baja" }
    const fake = {
      messages: { create: async (p: { model: string }) => { calls.push(p.model); return { content: [{ type: "text", text: JSON.stringify(answer) }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 } } } },
      beta: { messages: { create: async (p: { model: string }) => { calls.push(p.model); throw new Error("no debería llamarse") } } },
    }
    const r = await classifyWithAI(fake as never, "prompt")
    expect(calls).toEqual([HAIKU])
    expect(r.model).toBe("haiku")
    expect(r.usage.every(u => u.model === HAIKU)).toBe(true)
  })
})

describe("modelos de una sola carrocería", () => {
  it("Scirocco, Cayman, TT… son coupé y Boxster, MX-5, Z4… descapotables aunque el anuncio no lo diga", async () => {
    const { classifyBody } = await import("./classify")
    expect(classifyBody("VOLKSWAGEN Scirocco 2.0 TSI DSG R")).toBe("coupe")
    expect(classifyBody("Porsche 718 Cayman PDK")).toBe("coupe")
    expect(classifyBody("Audi TT RS")).toBe("coupe")
    expect(classifyBody("Audi TT Roadster")).toBe("cabrio")
    expect(classifyBody("Mazda MX-5 1.5 Skyactiv-G")).toBe("cabrio")
    expect(classifyBody("BMW Z4 sDrive30i")).toBe("cabrio")
    expect(classifyBody("Volkswagen Golf GTI")).toBe("compacto")
    expect(classifyBody("Mercedes C 220 d Estate")).toBe("familiar")
  })
})
