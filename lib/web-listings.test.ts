import { describe, expect, it } from "vitest"
import { ipHash, leadNotice, toWebCar, validateLead, webCarUrl, whatsappLink } from "./web-listings"

const ID = "a339abee-5172-43ea-bc0d-f83b33106f69"

describe("coches en la web", () => {
    it("ficha pública: solo datos públicos, fotos https del coche de origen y precio de venta", () => {
        const car = toWebCar(
            { id: ID, brand: "Volkswagen", model: "Scirocco R", year: 2014, mileage: "98000", precio_web: "18990", descripcion_web: "  Muy cuidado ", publicado_web_en: "2026-11-29T10:00:00Z" },
            { foto_url: "https://x/1.jpg", fotos: ["https://x/1.jpg", "https://x/2.jpg", "http://inseguro/3.jpg"], potencia_cv: 265, combustible: "Gasolina" },
        )
        expect(car).toEqual({
            id: ID, titulo: "Volkswagen Scirocco R", marca: "Volkswagen", modelo: "Scirocco R", anio: 2014, km: 98000, potencia_cv: 265,
            combustible: "Gasolina", precio: 18990, descripcion: "Muy cuidado", fotos: ["https://x/1.jpg", "https://x/2.jpg"], publicado_en: "2026-11-29T10:00:00Z",
        })
        expect(Object.keys(car)).not.toContain("initial_price")
    })

    it("sin precio de venta → precio null (en la web sale «Consultar precio»)", () => {
        expect(toWebCar({ id: ID, brand: "BMW", model: "X3", precio_web: null }, null, { images: ["https://i/1.jpg"] }).precio).toBeNull()
        expect(toWebCar({ id: ID, brand: "BMW", model: "X3", precio_web: 0 }).precio).toBeNull()
    })
})

describe("solicitudes de información", () => {
    const base = { coche_id: ID, nombre: "Ana López", email: "Ana@Correo.es", telefono: "", mensaje: "¿Sigue disponible?", acepta: true }

    it("válida con email o teléfono", () => {
        expect(validateLead(base)).toEqual({ ok: true, lead: { coche_id: ID, nombre: "Ana López", email: "ana@correo.es", telefono: null, mensaje: "¿Sigue disponible?" } })
        const r = validateLead({ ...base, email: "", telefono: "612 34 56 78" })
        expect(r.ok && r.lead.telefono).toBe("612 34 56 78")
    })

    it("rechaza lo que falta o está mal", () => {
        expect(validateLead({ ...base, email: "", telefono: "" })).toMatchObject({ ok: false, error: expect.stringMatching(/email o un teléfono/) })
        expect(validateLead({ ...base, email: "no-es-email" })).toMatchObject({ ok: false, error: expect.stringMatching(/email/) })
        expect(validateLead({ ...base, telefono: "123", email: "" })).toMatchObject({ ok: false, error: expect.stringMatching(/teléfono/) })
        expect(validateLead({ ...base, nombre: "A" })).toMatchObject({ ok: false })
        expect(validateLead({ ...base, coche_id: "x" })).toMatchObject({ ok: false, error: "Coche no válido" })
        expect(validateLead({ ...base, acepta: false })).toMatchObject({ ok: false, error: expect.stringMatching(/aceptar/) })
    })

    it("el campo trampa marca robot", () => {
        expect(validateLead({ ...base, empresa: "Spam SL" })).toMatchObject({ ok: false, robot: true })
    })

    it("notificación, WhatsApp, enlace y huella de IP", async () => {
        const r = validateLead({ ...base, telefono: "612345678" })
        if (!r.ok) throw new Error()
        expect(leadNotice({ brand: "Volkswagen", model: "Scirocco R" }, r.lead)).toEqual({
            title: "📩 Solicitud: Volkswagen Scirocco R",
            body: "Ana López · 612345678 · ana@correo.es\n¿Sigue disponible?",
            url: "/?tab=requests", tag: `solicitud-${ID}`,
        })
        expect(whatsappLink("612 345 678", "Hola")).toBe("https://wa.me/34612345678?text=Hola")
        expect(whatsappLink("+49 151 2345678", "Hi")).toBe("https://wa.me/491512345678?text=Hi")
        expect(webCarUrl(ID)).toBe(`https://www.nordrivecars.com/coches/?coche=${ID}`)
        const h = await ipHash("1.2.3.4", "sal")
        expect(h).toMatch(/^[0-9a-f]{32}$/)
        expect(await ipHash("1.2.3.4", "sal")).toBe(h)
    })
})

describe("formulario «Pide tu coche»", () => {
    const ok = {
        nombre: "Juan López", email: "Juan@Gmail.com", telefono: "+34 612 345 678", region: "Península", uso: "Uso Personal",
        presupuesto: "Entre 10.000€ y 20.000€", coche_buscado: "BMW Serie 1 118d 2017", plazo: "En 1-2 Meses",
        objetivo: "Ahorrar dinero en la compra de mi próximo coche", freno: "Nada", como_nos_conocio: "Instagram", acepta: true,
    }

    it("válido con todas las respuestas", async () => {
        const { validateCarRequest } = await import("./web-listings")
        const r = validateCarRequest(ok)
        expect(r.ok && r.request.email).toBe("juan@gmail.com")
        expect(r.ok && r.request.telefono).toBe("+34 612 345 678")
    })

    it("obligatorias, email, teléfono, consentimiento y robots", async () => {
        const { validateCarRequest } = await import("./web-listings")
        expect(validateCarRequest({ ...ok, plazo: "" })).toMatchObject({ ok: false, error: "Falta responder: Cuándo lo quiere" })
        expect(validateCarRequest({ ...ok, email: "x" })).toMatchObject({ ok: false, error: expect.stringMatching(/correo/) })
        expect(validateCarRequest({ ...ok, telefono: "+34 " })).toMatchObject({ ok: false, error: expect.stringMatching(/teléfono/) })
        expect(validateCarRequest({ ...ok, acepta: false })).toMatchObject({ ok: false, error: expect.stringMatching(/aceptar/) })
        expect(validateCarRequest({ ...ok, empresa: "bot" })).toMatchObject({ ok: false, robot: true })
    })

    it("notificación", async () => {
        const { carRequestNotice } = await import("./web-listings")
        expect(carRequestNotice({ nombre: "Juan", coche_buscado: "BMW Serie 1", presupuesto: "10-20k", plazo: "1-2 meses", telefono: "612" }))
            .toEqual({ title: "🚗 Pide tu coche: Juan", body: "BMW Serie 1\n10-20k · 1-2 meses · 612", url: "/?tab=requests", tag: "pide-tu-coche" })
    })
})
