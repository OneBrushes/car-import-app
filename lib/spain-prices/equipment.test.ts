import { describe, expect, it } from "vitest"
import {
  ausstattungSection, comparableAdjustment, DEFAULT_EQUIPMENT_OPTIONS, equipmentFromPasted, extraPrices, mergeEquipment, mostlyUnknown,
  readEquipment, sameExpensiveEquipment, sanitizeEquipment, wheelSize, type EquipmentTarget,
} from "./equipment"

const t = (texto: string) => readEquipment({ texto }).valores

describe("equipamiento: texto en alemán", () => {
  it("detecta los extras", () => {
    const v = t("Panoramadach, Head-Up-Display, Matrix-LED, Harman Kardon, DCC adaptives Fahrwerk, 360°-Kamera, ACC Abstandstempomat, AHK, Performance-Paket, 19 Zoll Alufelgen, Vollleder, CUPRA Schalensitze")
    expect(v).toMatchObject({
      techo_panoramico: true, head_up: true, matrix_led: true, sonido_premium: true, suspension_adaptativa: true, camara_360: true,
      acc: true, gancho: true, paquete_performance: true, llantas_19_mas: true, cuero: true, asientos_cubo: true,
    })
  })
  it("«ohne Panoramadach», «keine AHK» → no lo tiene", () => {
    const v = t("Fahrzeug ohne Panoramadach. Keine AHK. Sitzheizung")
    expect(v.techo_panoramico).toBe(false)
    expect(v.gancho).toBe(false)
  })
  it("lo que no se menciona queda desconocido (null)", () => {
    const v = t("Sitzheizung, Navi, Einparkhilfe")
    expect(v.techo_panoramico).toBeNull()
    expect(v.cuero).toBeNull()
  })
  it("Lederlenkrad no es tapicería de cuero; Teilleder = no", () => {
    expect(t("Lederlenkrad, Sportsitze").cuero).toBeNull()
    expect(t("Teilleder Schwarz").cuero).toBe(false)
  })
  it("la preinstalación no es el extra («Anhängerkupplung Vorbereitung», «preinstalación de enganche»)", () => {
    expect(t("Sonderausstattung: Anhängerkupplung Vorbereitung, Vorbereitung für Anhängevorrichtung").gancho).toBeNull()
    expect(t("Preinstalación de enganche").gancho).toBeNull()
    expect(t("Anhängerkupplung abnehmbar").gancho).toBe(true)
  })
  it("una cámara panorámica no es el techo", () => {
    expect(t("Panorama-Kamera, Rückfahrkamera").techo_panoramico).toBeNull()
  })
  it("un «kein Unfall» antes de la lista no niega el extra que va detrás", () => {
    expect(t("Unfallfrei, kein Raucherfahrzeug, Panoramadach").techo_panoramico).toBe(true)
  })
})

describe("equipamiento: texto en español", () => {
  it("detecta los extras", () => {
    const v = t("Techo panorámico practicable, asientos de piel, baquets CUPRA, faros matrix, sonido Beats, cámara 360, control de crucero adaptativo, enganche, frenos Brembo, llantas de 19\"")
    expect(v).toMatchObject({
      techo_panoramico: true, cuero: true, asientos_cubo: true, matrix_led: true, sonido_premium: true, camara_360: true,
      acc: true, gancho: true, paquete_performance: true, llantas_19_mas: true,
    })
  })
  it("«sin techo», «no tiene enganche» → no lo tiene", () => {
    const v = t("Cupra León VZ sin techo. No tiene enganche")
    expect(v.techo_panoramico).toBe(false)
    expect(v.gancho).toBe(false)
  })
  it("tapicería mixta cuero/tela = no es cuero; volante de cuero no cuenta", () => {
    expect(t("TAPICERIA MIXTA CUERO/TELA").cuero).toBe(false)
    expect(t("Volante deportivo de cuero perforado").cuero).toBeNull()
  })
  it("llantas: 18\" = no; 10 pulgadas de pantalla no es una llanta; neumático R19 = sí", () => {
    expect(wheelSize("llantas de 18 pulgadas")).toBe(false)
    expect(wheelSize("pantalla de 10 pulgadas")).toBeNull()
    expect(wheelSize("neumáticos 235/35 R19 nuevos")).toBe(true)
    expect(wheelSize("llantas cambiadas a los 19.000 km")).toBeNull()
  })
})

describe("equipamiento: lista completa del portal", () => {
  const lista = ["3-Zonen-Klimaautomatik", "Armlehne", "Sitzheizung", "Navigationssystem", "Abstandstempomat", "LED-Scheinwerfer", "Alufelgen", "Sportsitze", "Soundsystem", "Einparkhilfe Rückfahrkamera"]
  it("lo que tiene casilla y no sale = no lo tiene; lo que no tiene casilla sigue desconocido", () => {
    const r = readEquipment({ lista, listaCompleta: true, tapiceria: "Teilleder Schwarz", texto: "BeatsAudio Soundsystem" })
    expect(r.valores).toMatchObject({ acc: true, techo_panoramico: false, head_up: false, gancho: false, camara_360: false, cuero: false, sonido_premium: true })
    expect(r.valores.matrix_led).toBeNull()
    expect(r.valores.suspension_adaptativa).toBeNull()
    expect(r.fuente.techo_panoramico).toBe("ausencia")
  })
  it("una lista corta (<8) no se considera completa", () => {
    expect(readEquipment({ lista: ["Sitzheizung", "Navi"], listaCompleta: true }).valores.techo_panoramico).toBeNull()
  })
})

describe("botón «Copiar para NorDrive» (mobile.de)", () => {
  it("lee la lista que copia el botón", () => {
    const r = readEquipment(equipmentFromPasted({ h: "<main>x</main>", a: ["Panoramadach", "Head-up Display", "Abstandstempomat", "Sitzheizung", "Navigationssystem", "Einparkhilfe", "Tempomat", "Klimaautomatik"] })!)
    expect(r.valores).toMatchObject({ techo_panoramico: true, head_up: true, acc: true, gancho: false })
  })
  it("con un botón antiguo, saca la sección «Ausstattung» del texto de la página", () => {
    const h = "<main>Technische Daten\nKilometer 50.000\nAusstattung\nABS\nAnhängerkupplung\nSitzheizung\nFahrzeugbeschreibung\nSehr gepflegt, ohne Panoramadach</main>"
    expect(ausstattungSection(h.replace(/<\/?main>/g, ""))).toEqual(["ABS", "Anhängerkupplung", "Sitzheizung"])
    const r = readEquipment(equipmentFromPasted({ h })!)
    expect(r.valores.gancho).toBe(true)
    expect(r.valores.techo_panoramico).toBe(false)
  })
})

describe("corrección a mano y datos del MCP", () => {
  it("lo manual manda, también el «desconocido»", () => {
    const m = mergeEquipment({ techo_panoramico: true, cuero: true }, { techo_panoramico: false, cuero: null })
    expect(m.techo_panoramico).toBe(false)
    expect(m.cuero).toBeNull()
  })
  it("solo acepta ids del catálogo y sí / no / desconocido", () => {
    expect(sanitizeEquipment({ techo_panoramico: "no", cuero: true, inventado: true, acc: "?" })).toEqual({ techo_panoramico: false, cuero: true, acc: null })
  })
})

describe("ajuste por equipamiento", () => {
  const precios = extraPrices([], "Cupra", "León")
  const leon: EquipmentTarget = { valores: { ...mergeEquipment({ techo_panoramico: false, cuero: false, acc: true }, null) }, precios, coef: 0.56 }
  it("León VZ 2023 sin techo frente a uno con techo: 1.100 × 0,56 × 0,6 ≈ −370 €", () => {
    const a = comparableAdjustment(leon, { techo_panoramico: true }, DEFAULT_EQUIPMENT_OPTIONS)
    expect(a.porExtra.techo_panoramico).toBe(-370)
    expect(a.total).toBe(-370)
  })
  it("desconocido en cualquiera de los dos = sin ajuste", () => {
    expect(comparableAdjustment(leon, { techo_panoramico: null, matrix_led: true }, DEFAULT_EQUIPMENT_OPTIONS).total).toBe(0)
  })
  it("el coche lo tiene y el comparable no: se suma", () => {
    expect(comparableAdjustment(leon, { acc: false }, DEFAULT_EQUIPMENT_OPTIONS).total).toBe(202) // 600 × 0,56 × 0,6
  })
  it("nivel A: solo coinciden valores conocidos iguales en los extras caros", () => {
    expect(sameExpensiveEquipment(leon, { techo_panoramico: false, cuero: false }, 1000)).toBe(true)
    expect(sameExpensiveEquipment(leon, { techo_panoramico: false, cuero: null }, 1000)).toBe(false)
    expect(sameExpensiveEquipment(leon, { techo_panoramico: true, cuero: false }, 1000)).toBe(false)
  })
  it("más de la mitad de los extras caros desconocidos → pesa menos", () => {
    expect(mostlyUnknown(precios, { techo_panoramico: true }, 1000)).toBe(true)
    expect(mostlyUnknown(precios, { techo_panoramico: true, cuero: false, asientos_cubo: false }, 1000)).toBe(false)
    expect(mostlyUnknown(precios, { techo_panoramico: true, probable_no: ["cuero", "asientos_cubo", "matrix_led", "paquete_performance"] }, 1000)).toBe(true) // la suposición no cuenta como sabido
  })
  it("precios por marca / modelo: el techo de un Porsche no vale lo mismo", () => {
    const rows = [{ extra: "techo_panoramico", marca: "Porsche", modelo: null, precio_nuevo: 2500 }, { extra: "techo_panoramico", marca: "Porsche", modelo: "911", precio_nuevo: 3000 }]
    expect(extraPrices(rows, "Porsche", "Cayenne").techo_panoramico).toBe(2500)
    expect(extraPrices(rows, "Porsche", "911 Carrera").techo_panoramico).toBe(3000)
    expect(extraPrices(rows, "Cupra", "León").techo_panoramico).toBe(1100)
  })
})

describe("precio con equipamiento: niveles A / B / C", async () => {
  const { estimate, DEFAULT_OPTIONS } = await import("./estimate")
  const precios = extraPrices([], "Cupra", "León")
  const target = (valores: Parameters<typeof mergeEquipment>[0]) => ({
    carroceria: "compacto" as const, acabado: "VZ", cv: 300, anio: 2023, km: 57000,
    equipo: { valores: mergeEquipment(valores, null), precios, coef: 0.56 },
  })
  let n = 0
  const comp = (precio: number, equipamiento: Parameters<typeof mergeEquipment>[0]) => ({
    fuente: "wallapop" as const, anuncio_id: String(++n), url: `https://x/${n}`, titulo: "Cupra León VZ", version: null, descripcion: null,
    precio, anio: 2023, km: 55000 + n * 100, cv: 300, carroceria_portal: null, dias_publicado: 10,
    carroceria: "compacto" as const, acabado: "VZ", accidentado: false, renting: false, clasificacion_fuente: "reglas" as const,
    equipamiento: mergeEquipment(equipamiento, null),
  })
  const opts = { ...DEFAULT_OPTIONS, negociacion: 0 }

  it("León VZ sin techo con 12 comparables con techo: nivel B, −370 € a cada uno y la venta baja ~370 €", () => {
    const comps = Array.from({ length: 12 }, (_, i) => comp(32000 + i * 100, { techo_panoramico: true, cuero: false }))
    const sin = estimate({ ...target({}), equipo: null }, comps, opts)
    const con = estimate(target({ techo_panoramico: false, cuero: false }), comps, opts)
    expect(con.equipamiento?.nivel).toBe("B")
    expect([...con.decisiones.values()].filter(d => d.usado).every(d => d.ajuste === -370)).toBe(true)
    expect(sin.precio! - con.precio!).toBeGreaterThanOrEqual(300)
    expect(sin.precio! - con.precio!).toBeLessThanOrEqual(500)
    expect(con.resumen).toContain("12 con techo panorámico (−370 € cada uno)")
    expect(con.resumen).toContain("nivel B")
  })
  it("nivel A: con 3 o más del mismo equipamiento se usan solo esos, sin ajuste", () => {
    const comps = [
      ...Array.from({ length: 3 }, (_, i) => comp(31000 + i * 100, { techo_panoramico: false, cuero: false })),
      ...Array.from({ length: 6 }, (_, i) => comp(33000 + i * 100, { techo_panoramico: true, cuero: false })),
    ]
    const r = estimate(target({ techo_panoramico: false, cuero: false }), comps, opts)
    expect(r.equipamiento?.nivel).toBe("A")
    expect(r.n).toBe(3)
    expect(r.mediana).toBe(31100)
  })
  it("un extra desconocido nunca cuenta como coincidencia para el nivel A", () => {
    const comps = Array.from({ length: 6 }, (_, i) => comp(32000 + i * 100, { techo_panoramico: null }))
    const r = estimate(target({ techo_panoramico: false }), comps, opts)
    expect(r.equipamiento?.nivel).toBe("B")
    expect(r.equipamiento?.n_mismo_equipamiento).toBe(0)
  })
  it("si el ajuste pasa del 8 % del precio, ese comparable no se usa y se avisa", () => {
    const comps = [
      ...Array.from({ length: 5 }, (_, i) => comp(17500 + i * 100, { techo_panoramico: true })),
      comp(17000, { techo_panoramico: true, cuero: true, asientos_cubo: true }), // ajuste ≈ −1.480 € (8,7 %)
    ]
    const r = estimate(target({ techo_panoramico: false, cuero: false, asientos_cubo: false }), comps, opts)
    expect(r.equipamiento?.excluidos).toHaveLength(1)
    expect([...r.decisiones.values()].find(d => !d.usado)?.motivo).toMatch(/ajuste por equipamiento demasiado grande/)
  })
  it("sin saber nada del coche, el precio sale igual que antes y el resumen lo dice", () => {
    const comps = Array.from({ length: 6 }, (_, i) => comp(32000 + i * 100, { techo_panoramico: true }))
    const antes = estimate({ ...target({}), equipo: null }, comps, opts)
    const ahora = estimate(target({}), comps, opts)
    expect(ahora.precio).toBe(antes.precio)
    expect(ahora.equipamiento?.nivel).toBeNull()
    expect(ahora.resumen).toContain("no se sabe si el coche lleva los extras caros")
  })
  it("la confianza baja si el ajuste medio pasa del 4 % de la venta", () => {
    const comps = Array.from({ length: 10 }, (_, i) => comp(20000 + i * 100, { techo_panoramico: true, cuero: true })) // −874 € ≈ 4,3 %
    const r = estimate(target({ techo_panoramico: false, cuero: false }), comps, opts)
    expect(r.confianza).toBe("media")
  })
})

describe("cuero suelto", () => {
  it("«Cuero» como entrada de la lista del portal = sí; en mitad de un texto, no", () => {
    expect(readEquipment({ lista: ["Cuero", "Navegador"] }).valores.cuero).toBe(true)
    expect(readEquipment({ lista: ["Lederlenkrad"] }).valores.cuero).toBeNull()
    expect(readEquipment({ texto: "parte superior del portón\nCuero Gravity luces led" }).valores.cuero).toBeNull()
  })
})

describe("regla suave: «probablemente no» si la descripción enumera mucho equipamiento", async () => {
  const { enumeratedItems, comparableEquipment, isProbablyAbsent } = await import("./equipment")
  const { estimate, DEFAULT_OPTIONS } = await import("./estimate")
  const lista = "CUPRA LEON VZ 2.0 TSI<br>- Suspensión adaptativa DCC<br>- Faros Full LED<br>- Asientos deportivos<br>- Asientos calefactables<br>- Navegador<br>- Apple CarPlay y Android Auto<br>- Cuadro digital<br>- Sensores de aparcamiento delanteros y traseros<br>- Cámara de marcha atrás<br>- Control de crucero adaptativo"
  it("cuenta los elementos de una lista de verdad, no los de una frase", () => {
    expect(enumeratedItems(lista)).toBeGreaterThanOrEqual(8)
    expect(enumeratedItems("Coche impecable con techo panorámico y cuero, siempre en garaje, revisiones en la casa")).toBeLessThan(8)
  })
  it("con 8 o más elementos, lo que no nombra pasa a «probablemente no» (lo que nombra sigue seguro)", () => {
    const r = readEquipment({ texto: lista, inferirAusenciaDesde: 8 })
    const eq = comparableEquipment(r)
    expect(eq.suspension_adaptativa).toBe(true)
    expect(eq.acc).toBe(true)
    expect(isProbablyAbsent(eq, "techo_panoramico")).toBe(true)
    expect(isProbablyAbsent(eq, "llantas_19_mas")).toBe(false) // el tamaño de llanta no se supone
    expect(readEquipment({ texto: lista }).probable).toBeUndefined() // sin la regla, nada
  })
  it("una suposición nunca sube el precio: el coche tiene techo y el comparable «probablemente no» → sin ajuste", () => {
    const precios = extraPrices([], "Cupra", "León")
    let n = 0
    const comp = (precio: number, equipamiento: object) => ({
      fuente: "wallapop" as const, anuncio_id: String(++n), url: `https://x/${n}`, titulo: "Cupra León VZ", version: null, descripcion: null,
      precio, anio: 2023, km: 55000, cv: 300, carroceria_portal: null, dias_publicado: 10,
      carroceria: "compacto" as const, acabado: "VZ", accidentado: false, renting: false, clasificacion_fuente: "reglas" as const, equipamiento,
    })
    const comps = Array.from({ length: 6 }, (_, i) => comp(32000 + i * 100, { probable_no: ["techo_panoramico"] }))
    const target = (techo: boolean) => ({ carroceria: "compacto" as const, acabado: "VZ", cv: 300, anio: 2023, km: 55000, equipo: { valores: mergeEquipment({ techo_panoramico: techo }, null), precios, coef: 0.56 } })
    const opts = { ...DEFAULT_OPTIONS, negociacion: 0 }
    const con = estimate(target(true), comps, opts) // el coche lo tiene: subiría +185 € → no se aplica (solo con datos seguros)
    expect([...con.decisiones.values()].every(d => d.ajuste === 0)).toBe(true)
    expect(con.resumen).toContain("probablemente ausentes, sin ajuste (una suposición solo puede bajar el precio, y aquí lo subiría o el coche tampoco lo tiene): techo panorámico 6")
    // Con un dato seguro (el anuncio dice «sin techo») sí sube
    const seguro = estimate(target(true), comps.map(c => ({ ...c, anuncio_id: `s${c.anuncio_id}`, equipamiento: { techo_panoramico: false } })), opts)
    expect([...seguro.decisiones.values()].every(d => d.ajuste === 370)).toBe(true)
    const sin = estimate(target(false), comps, opts) // el coche tampoco lo tiene: sin ajuste
    expect(sin.resumen).toContain("probablemente ausentes, sin ajuste (una suposición solo puede bajar el precio, y aquí lo subiría o el coche tampoco lo tiene): techo panorámico 6")
    expect(sin.equipamiento?.nivel).toBe("B") // «probablemente» no cuenta para el nivel A
  })
})
