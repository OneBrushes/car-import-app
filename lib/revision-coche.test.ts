import { describe, expect, it } from "vitest"
import {
    cleanPointPatch, computeVerdict, kmAlerts, parseKm, parseXtoolLine, revisionIndicator, revisionStats, revisionSummaryText,
    thicknessAlerts, thicknessLevel, thicknessPairDiffs, totalCost,
    type Revision, type RevisionBundle, type RevisionPoint,
} from "./revision-coche"
import { PLANTILLA_INICIAL } from "./revision-plantilla"
import { bundleFromTemplate, type TemplateSection } from "./revision-api"

const base = { km_cuadro: 95000, xtool_km: [], espesor: {} } as Pick<Revision, "km_cuadro" | "xtool_km" | "espesor">
const p = (estado: RevisionPoint["estado"], clave = false, texto = "punto") => ({ estado, clave, texto })

describe("plantilla inicial", () => {
    it("tiene 17 secciones y 185 puntos, con claves y ayudas", () => {
        expect(PLANTILLA_INICIAL).toHaveLength(17)
        expect(PLANTILLA_INICIAL.reduce((n, s) => n + s.puntos.length, 0)).toBe(185)
        const first = PLANTILLA_INICIAL[0]
        expect(first.titulo).toBe("Qué llevar")
        expect(first.puntos[0]).toEqual({ texto: "XTOOL D8S cargada al 100 % y cable OBD", ayuda: null, clave: true })
        expect(first.puntos[2]).toEqual({ texto: "Linterna potente o frontal", ayuda: "Bajos, pasos de rueda, motor, bajo los asientos", clave: false })
        const claves = PLANTILLA_INICIAL.flatMap(s => s.puntos).filter(x => x.clave).length
        expect(claves).toBe(39)
        expect(PLANTILLA_INICIAL.flatMap(s => s.puntos).filter(x => x.ayuda).length).toBe(69)
    })

    it("al crear una revisión copia solo lo activo, en orden, todo sin revisar", () => {
        const template: TemplateSection[] = [
            { id: "s2", orden: 2, titulo: "B", activa: true, puntos: [{ id: "b1", seccion_id: "s2", orden: 1, texto: "b1", ayuda: null, clave: false, activo: true }] },
            { id: "s1", orden: 1, titulo: "A", activa: true, puntos: [
                { id: "a2", seccion_id: "s1", orden: 2, texto: "a2", ayuda: "ay", clave: true, activo: true },
                { id: "a1", seccion_id: "s1", orden: 1, texto: "a1", ayuda: null, clave: false, activo: false },
            ] },
            { id: "s3", orden: 3, titulo: "C", activa: false, puntos: [{ id: "c1", seccion_id: "s3", orden: 1, texto: "c1", ayuda: null, clave: false, activo: true }] },
        ]
        let n = 0
        const b = bundleFromTemplate(template, { userId: "u", car: { cocheClaudeId: "c", compradoId: null, titulo: "Golf" }, nombre: "Previa", fecha: "2026-12-02" }, () => `id${++n}`)
        expect(b.secciones.map(s => s.titulo)).toEqual(["A", "B"])
        expect(b.puntos.map(x => x.texto)).toEqual(["a2", "b1"])
        expect(b.puntos.every(x => x.estado === "pendiente" && x.revision_id === b.revision.id)).toBe(true)
        // Si luego cambia la plantilla, la revisión no cambia (es una copia)
        template[1].puntos[0].texto = "cambiado"
        expect(b.puntos[0].texto).toBe("a2")
    })
})

describe("veredicto", () => {
    it("OK si todo está bien (los no clave sin revisar no cuentan)", () => {
        expect(computeVerdict(base, [p("ok", true), p("na"), p("pendiente")]).veredicto).toBe("ok")
    })
    it("Revisar con fallos no clave o claves sin revisar", () => {
        expect(computeVerdict(base, [p("ok", true), p("fallo")]).veredicto).toBe("revisar")
        const v = computeVerdict(base, [p("pendiente", true), p("ok")])
        expect(v.veredicto).toBe("revisar")
        expect(v.motivos[0]).toMatch(/1 punto\(s\) clave sin revisar/)
    })
    it("No comprar con un punto clave en Fallo", () => {
        expect(computeVerdict(base, [p("fallo", true), p("ok")]).veredicto).toBe("no_comprar")
    })
    it("No comprar si una centralita marca más km que el cuadro", () => {
        const r = { ...base, xtool_km: [{ centralita: "17 Cuadro", km: 95000 }, { centralita: "01 Motor", km: 95200 }] }
        const v = computeVerdict(r, [p("ok", true)])
        expect(v.veredicto).toBe("no_comprar")
        expect(v.motivos[0]).toContain("01 Motor")
    })
    it("No comprar con el techo por encima de 250 µm", () => {
        expect(computeVerdict({ ...base, espesor: { techo: 251 } }, [p("ok", true)]).veredicto).toBe("no_comprar")
        expect(computeVerdict({ ...base, espesor: { techo: 250 } }, [p("ok", true)]).veredicto).toBe("ok")
        // Otra pieza a 600 µm avisa en rojo pero no cambia el veredicto por sí sola
        expect(computeVerdict({ ...base, espesor: { capo: 600 } }, [p("ok", true)]).veredicto).toBe("ok")
    })
})

describe("km de la XTOOL", () => {
    it("avisa solo de las centralitas con más km que el cuadro", () => {
        const lecturas = [{ centralita: "17 Cuadro", km: 95000 }, { centralita: "01 Motor", km: 95200 }, { centralita: "02 DSG", km: 94000 }, { centralita: "03 ABS", km: null }]
        expect(kmAlerts(95000, lecturas).map(l => l.centralita)).toEqual(["01 Motor"])
        expect(kmAlerts(null, lecturas)).toEqual([])
    })
    it("lee los km escritos de cualquier forma", () => {
        expect(parseKm("95.000")).toBe(95000)
        expect(parseKm("95 000 km")).toBe(95000)
        expect(parseKm("")).toBeNull()
        expect(parseKm("abc")).toBeNull()
        expect(parseXtoolLine("17 Cuadro 95.000")).toEqual({ centralita: "17 Cuadro", km: 95000 })
        expect(parseXtoolLine("01 Motor: 95200 km")).toEqual({ centralita: "01 Motor", km: 95200 })
        expect(parseXtoolLine("solo texto")).toBeNull()
    })
})

describe("espesómetro", () => {
    it("naranja por encima de 250 µm, rojo por encima de 500 µm o techo > 250 µm", () => {
        expect(thicknessLevel("capo", 180)).toBe("ok")
        expect(thicknessLevel("capo", 250)).toBe("ok")
        expect(thicknessLevel("capo", 251)).toBe("naranja")
        expect(thicknessLevel("capo", 500)).toBe("naranja")
        expect(thicknessLevel("capo", 501)).toBe("rojo")
        expect(thicknessLevel("techo", 251)).toBe("rojo")
        expect(thicknessLevel("techo", null)).toBe("ok")
        expect(thicknessAlerts({ capo: 300, techo: 120, puerta_izq: 700 })).toEqual([
            { part: "capo", um: 300, level: "naranja" },
            { part: "puerta_izq", um: 700, level: "rojo" },
        ])
    })
    it("diferencia izquierda − derecha por pareja", () => {
        const d = thicknessPairDiffs({ aleta_del_izq: 120, aleta_del_der: 130, puerta_izq: 320, puerta_der: 110, aleta_tras_izq: 100 })
        expect(d.map(x => [x.label, x.diff, x.alerta])).toEqual([
            ["Aletas delanteras", -10, false],
            ["Puertas", 210, true],
            ["Aletas traseras", null, false],
        ])
    })
})

describe("progreso, costes, indicador y resumen", () => {
    const bundle: RevisionBundle = {
        revision: {
            id: "r", coche_claude_id: "c", comprado_id: null, nombre: "Previa", fecha: "2026-12-02", titulo_coche: "VW Golf R",
            km_cuadro: 95000, xtool_km: [{ centralita: "01 Motor", km: 95200 }], espesor: { techo: 110, puerta_izq: 320, puerta_der: 110 },
            veredicto: null, porcentaje: null, finalizada_en: null, pdf_ruta: null, pdf_documento_id: null,
        },
        secciones: [{ id: "s", revision_id: "r", orden: 1, titulo: "Frenos", notas: "Pastillas al 30 %" }],
        puntos: [
            { id: "1", revision_id: "r", seccion_id: "s", orden: 1, texto: "Pastillas", ayuda: null, clave: false, estado: "fallo", nota: "Delanteras gastadas", coste_estimado: 180, fotos: [] },
            { id: "2", revision_id: "r", seccion_id: "s", orden: 2, texto: "Discos", ayuda: null, clave: false, estado: "fallo", nota: null, coste_estimado: 320, fotos: [] },
            { id: "3", revision_id: "r", seccion_id: "s", orden: 3, texto: "Pinzas", ayuda: null, clave: true, estado: "ok", nota: null, coste_estimado: 999, fotos: [] },
            { id: "4", revision_id: "r", seccion_id: "s", orden: 4, texto: "Freno de mano", ayuda: null, clave: false, estado: "pendiente", nota: null, coste_estimado: null, fotos: [] },
        ],
    }
    it("cuenta lo revisado y suma solo el coste de los fallos", () => {
        expect(revisionStats(bundle.puntos)).toMatchObject({ total: 4, revisados: 3, porcentaje: 75, fallos: 2, clavesPendientes: 0, clavesFallo: 0 })
        expect(totalCost(bundle.puntos)).toBe(500)
    })
    it("resumen en texto con veredicto, km, espesor, fallos y total", () => {
        const t = revisionSummaryText(bundle)
        expect(t).toContain("Veredicto: NO COMPRAR")
        expect(t).toContain("01 Motor: 95.200 km  ⚠️ MÁS QUE EL CUADRO")
        expect(t).toContain("Puertas izq.−der.: +210  🟠")
        expect(t).toContain("- Pastillas · 180 €\n    Delanteras gastadas")
        expect(t).toContain("Coste estimado de los fallos: 500 €")
        expect(t).toContain("Frenos: Pastillas al 30 %")
    })
    it("indicador: sin revisión / en curso / veredicto de la última", () => {
        expect(revisionIndicator([])).toBe("sin_revision")
        expect(revisionIndicator([{ fecha: "2026-12-01", veredicto: "ok", finalizada_en: null }])).toBe("en_curso")
        expect(revisionIndicator([{ fecha: "2026-12-01", veredicto: "no_comprar", finalizada_en: null }])).toBe("no_comprar")
        expect(revisionIndicator([
            { fecha: "2026-12-01", veredicto: "no_comprar", finalizada_en: "x" },
            { fecha: "2026-12-05", veredicto: "revisar", finalizada_en: "x" },
        ])).toBe("revisar")
    })
    it("limpia lo que se guarda", () => {
        expect(cleanPointPatch({ coste_estimado: -5, nota: "" })).toEqual({ coste_estimado: 0, nota: null })
        expect(() => cleanPointPatch({ estado: "roto" as any })).toThrow()
    })
})
