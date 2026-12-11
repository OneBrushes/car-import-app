import { describe, expect, it } from "vitest"
import { applyRealtimeBatch, mergeResync, toRealtimeEvent, type RealtimeEvent } from "./claude-cars-realtime"
import type { ClaudeCar, ClaudeContact } from "./claude-cars"

const car = (id: string, p: Partial<ClaudeCar> = {}) => ({
  id, url: `https://x/${id}`, marca: "VW", modelo: "Golf", estado: "nuevo", created_at: `2026-12-0${id}T10:00:00Z`, updated_at: "2026-12-10T10:00:00Z",
  fotos: [`https://f/${id}.jpg`], contactos: [], ultimo_contacto: null, ...p,
}) as unknown as ClaudeCar
const contacto = (id: string, coche_id: string, fecha: string) => ({ id, coche_id, fecha, canal: "email", direccion: "enviado", mensaje: "hola" }) as unknown as ClaudeContact

describe("tiempo real: solo la fila que cambia", () => {
  const lista = [car("3"), car("2"), car("1")]

  it("UPDATE: cambia esa fila y conserva lo que no viene en el aviso (fotos sin cambios) y sus contactos", () => {
    const conContacto = [car("3"), car("2", { contactos: [contacto("c1", "2", "2026-12-09T10:00:00Z")] }), car("1")]
    const ev = toRealtimeEvent("coches_claude", { eventType: "UPDATE", new: { id: "2", estado: "interesante", beneficio: 4000 } })!
    const out = applyRealtimeBatch(conContacto, [ev])
    expect(out.map(c => c.id)).toEqual(["3", "2", "1"])
    expect(out[1]).toMatchObject({ estado: "interesante", beneficio: 4000, fotos: ["https://f/2.jpg"] })
    expect(out[1].contactos).toHaveLength(1)
    expect(out[0]).toBe(conContacto[0]) // las demás filas ni se tocan
  })

  it("DELETE: el aviso solo trae el id y se quita esa fila sin recargar", () => {
    const ev = toRealtimeEvent("coches_claude", { eventType: "DELETE", old: { id: "2" } })!
    expect(ev).toEqual({ table: "coches_claude", type: "DELETE", id: "2" })
    expect(applyRealtimeBatch(lista, [ev]).map(c => c.id)).toEqual(["3", "1"])
  })

  it("INSERT: el coche nuevo arriba (por fecha de creación)", () => {
    const ev = toRealtimeEvent("coches_claude", { eventType: "INSERT", new: car("4") as unknown as Record<string, unknown> })!
    expect(applyRealtimeBatch(lista, [ev]).map(c => c.id)).toEqual(["4", "3", "2", "1"])
  })

  it("contactos: se añaden, cambian y borran en su coche (y el último contacto se actualiza)", () => {
    const add = toRealtimeEvent("contactos_claude", { eventType: "INSERT", new: contacto("c9", "1", "2026-12-11T09:00:00Z") as unknown as Record<string, unknown> })!
    let out = applyRealtimeBatch(lista, [add])
    expect(out[2].contactos?.map(c => c.id)).toEqual(["c9"])
    expect(out[2].ultimo_contacto).toBe("2026-12-11T09:00:00Z")
    out = applyRealtimeBatch(out, [toRealtimeEvent("contactos_claude", { eventType: "DELETE", old: { id: "c9" } })!])
    expect(out[2].contactos).toEqual([])
  })

  it("150 cambios seguidos se aplican de una vez, y el último de cada coche manda", () => {
    const evs: RealtimeEvent[] = Array.from({ length: 150 }, (_, i) => ({ table: "coches_claude", type: "UPDATE", row: { id: String((i % 3) + 1), beneficio: i } }))
    const out = applyRealtimeBatch(lista, evs)
    expect(out.map(c => [c.id, c.beneficio])).toEqual([["3", 149], ["2", 148], ["1", 147]])
  })

  it("avisos sin lo necesario o de otras tablas se ignoran", () => {
    expect(toRealtimeEvent("coches_claude", { eventType: "DELETE", old: {} })).toBeNull()
    expect(toRealtimeEvent("otra", { eventType: "INSERT", new: { id: "1" } })).toBeNull()
    expect(applyRealtimeBatch(lista, [])).toBe(lista)
  })
})

describe("tras un corte: solo lo cambiado", () => {
  it("aplica los cambiados, añade los contactos nuevos y quita los borrados mientras tanto", () => {
    const lista = [car("3"), car("2"), car("1")]
    const out = mergeResync(lista, [car("1", { estado: "descartado", contactos: [] })], ["1", "3"], [contacto("c5", "3", "2026-12-11T10:00:00Z")])
    expect(out.map(c => c.id)).toEqual(["3", "1"])
    expect(out[1].estado).toBe("descartado")
    expect(out[0].contactos?.map(c => c.id)).toEqual(["c5"])
  })
})
