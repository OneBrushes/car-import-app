import { describe, expect, it } from "vitest"
import { displayName, documentPath, formatBytes, safeFileName, sniffMime, validateDocument, MAX_DOCUMENT_BYTES } from "./car-documents"

const bytes = (...parts: (string | number[])[]) => new Uint8Array(parts.flatMap(p => (typeof p === "string" ? [...p].map(c => c.charCodeAt(0)) : p)))

describe("documentos de Comprados", () => {
    it("detecta el tipo real por los primeros bytes", () => {
        expect(sniffMime(bytes("%PDF-1.7\n"))).toBe("application/pdf")
        expect(sniffMime(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg")
        expect(sniffMime(bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png")
        expect(sniffMime(bytes("RIFF", [0, 0, 0, 0], "WEBP"))).toBe("image/webp")
        expect(sniffMime(bytes([0, 0, 0, 0x18], "ftypheic"))).toBe("image/heic")
        expect(sniffMime(bytes("<html>hola</html>"))).toBeNull()
    })

    it("ruta de Storage: empieza por el id del coche y el nombre va limpio", () => {
        const id = "a339abee-5172-43ea-bc0d-f83b33106f69"
        expect(documentPath(id, "Trámites España Scirocco.pdf", "application/pdf", 1700000000000))
            .toBe(`${id}/1700000000000-Tramites_Espana_Scirocco.pdf`)
        expect(documentPath(id, "¿¿??", "image/jpeg", 1).endsWith("/1-documento.jpg")).toBe(true)
        expect(safeFileName("Factura nº 12 / 2026")).toBe("Factura_n_12_2026")
    })

    it("nombre para mostrar sin extensión y tamaños legibles", () => {
        expect(displayName("Viaje_Scirocco_Alemania.pdf")).toBe("Viaje_Scirocco_Alemania")
        expect(formatBytes(512)).toBe("512 B")
        expect(formatBytes(2048)).toBe("2 KB")
        expect(formatBytes(3.5 * 1024 * 1024)).toBe("3,5 MB")
    })

    it("solo PDF o imagen y como mucho 20 MB", () => {
        expect(validateDocument("application/pdf", 1000)).toBeNull()
        expect(validateDocument("application/zip", 1000)).toMatch(/Solo se pueden/)
        expect(validateDocument("image/png", MAX_DOCUMENT_BYTES + 1)).toMatch(/máximo son 20 MB/)
        expect(validateDocument("image/png", 0)).toMatch(/vacío/)
    })
})

describe("documentsText", () => {
    it("lista con tipo, fecha, tamaño y enlace", async () => {
        const { documentsText } = await import("./car-documents")
        const doc = { id: "d1", comprado_id: "c", nombre: "Viaje Scirocco", tipo: "viaje" as const, ruta_storage: "c/1-x.pdf", tamano_bytes: 2048, creado_en: "2026-11-29T10:00:00Z" }
        expect(documentsText([doc], { d1: "https://x/firmado" })).toBe("✈️ Viaje Scirocco · Viaje · 29/11/2026 · 2 KB · id d1\n  https://x/firmado")
        expect(documentsText([])).toBe("Este coche no tiene documentos.")
    })
})
