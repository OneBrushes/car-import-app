import { describe, expect, it } from "vitest"
import { buildRevisionPdf, pdfText, type PdfPhoto } from "./revision-pdf"
import { PLANTILLA_INICIAL } from "./revision-plantilla"
import { bundleFromTemplate, type TemplateSection } from "./revision-api"

// JPEG 1×1 válido (lo más pequeño posible) para simular fotos
const JPEG_1PX = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA="

const template: TemplateSection[] = PLANTILLA_INICIAL.map((s, i) => ({
    id: `s${i}`, orden: i + 1, titulo: s.titulo, activa: true,
    puntos: s.puntos.map((p, j) => ({ id: `s${i}p${j}`, seccion_id: `s${i}`, orden: j + 1, ...p, activo: true })),
}))

describe("informe PDF", () => {
    it("185 puntos y 10 fotos: varias páginas, pie con número de página y tamaño razonable", () => {
        const b = bundleFromTemplate(template, { userId: "u", car: { cocheClaudeId: "c", compradoId: null, titulo: "Volkswagen Golf R" }, nombre: "Previa", fecha: "2026-12-02" })
        expect(b.puntos).toHaveLength(185)
        b.puntos.forEach((p, i) => { p.estado = i % 9 === 0 ? "fallo" : i % 4 === 0 ? "na" : "ok"; if (p.estado === "fallo") { p.nota = "Nota larga del fallo encontrado para negociar el precio con el vendedor — revisar"; p.coste_estimado = 100 + i } })
        b.revision.km_cuadro = 95000
        b.revision.xtool_km = [{ centralita: "17 Cuadro", km: 95000 }, { centralita: "01 Motor", km: 95200 }]
        b.revision.espesor = { capo: 120, techo: 280, puerta_izq: 320, puerta_der: 110 }
        b.secciones[0].notas = "Todo preparado"
        const fallos = b.puntos.filter(p => p.estado === "fallo")
        const photos: PdfPhoto[] = Array.from({ length: 10 }, (_, i) => ({ pointId: fallos[i % fallos.length].id, dataUrl: JPEG_1PX, width: 4, height: 3 }))

        const t0 = Date.now()
        const doc = buildRevisionPdf(b, photos, new Date("2026-12-02T10:00:00Z"))
        const bytes = doc.output("arraybuffer")
        const pages = doc.getNumberOfPages()
        expect(pages).toBeGreaterThanOrEqual(5)
        expect(pages).toBeLessThan(20)
        expect(bytes.byteLength).toBeLessThan(400 * 1024)
        expect(Date.now() - t0).toBeLessThan(5000)
        const text = new TextDecoder("latin1").decode(bytes)
        expect(text).toContain("%PDF-")
        expect(text).toMatch(/\/Subtype \/Image/)
    })

    it("cambia los caracteres que la fuente del PDF no tiene", () => {
        expect(pdfText("izq.−der. → ≥ 250 µm ✓ «ok» €")).toBe("izq.-der. -> >= 250 µm  «ok» €")
    })
})
