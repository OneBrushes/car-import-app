// Menos escrituras en Supabase: revisión cada 3 días de los antiguos, comparables solo lo que cambia, coche solo si cambia el
// precio, actualizar_coche solo las columnas cambiadas y caché de portales en KV (Postgres solo si KV se llena)
import { beforeEach, describe, expect, it } from "vitest"
import { reviewDue } from "./listing-check"
import { comparableHash, diffComparables, MAX_DESCARTADOS, recalcWrites, type ComparableRow } from "./spain-prices/apply"
import { changedColumns } from "./claude-car-fields"
import { _resetPortalCacheMemory, portalCache } from "../workers/nordrive-mcp/src/portal-cache"

const NOW = new Date("2026-12-13T09:00:00Z")
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86400_000).toISOString()

describe("revisión de anuncios: diaria los recientes, cada 3 días los antiguos", () => {
  it("guardado hace menos de 15 días: cada día", () => {
    expect(reviewDue({ estado: "nuevo", created_at: daysAgo(5), anuncio_ultima_comprobacion: daysAgo(1) }, NOW)).toBe(true)
  })
  it("ya revisado hoy: no", () => {
    expect(reviewDue({ estado: "nuevo", created_at: daysAgo(5), anuncio_ultima_comprobacion: NOW.toISOString() }, NOW)).toBe(false)
  })
  it("antiguo: solo si hace 3 días o más de la última comprobación", () => {
    const viejo = { estado: "nuevo", created_at: daysAgo(40) }
    expect(reviewDue({ ...viejo, anuncio_ultima_comprobacion: daysAgo(1) }, NOW)).toBe(false)
    expect(reviewDue({ ...viejo, anuncio_ultima_comprobacion: daysAgo(2) }, NOW)).toBe(false)
    expect(reviewDue({ ...viejo, anuncio_ultima_comprobacion: daysAgo(3) }, NOW)).toBe(true)
  })
  it("nunca comprobado o en contacto / negociación: cada día aunque sea antiguo", () => {
    expect(reviewDue({ estado: "nuevo", created_at: daysAgo(40), anuncio_ultima_comprobacion: null }, NOW)).toBe(true)
    expect(reviewDue({ estado: "negociacion", created_at: daysAgo(40), anuncio_ultima_comprobacion: daysAgo(1) }, NOW)).toBe(true)
  })
  it("antiguo con la última comprobación fallida o no concluyente: al día siguiente", () => {
    const viejo = { estado: "nuevo", created_at: daysAgo(40), anuncio_ultima_comprobacion: daysAgo(1) }
    expect(reviewDue({ ...viejo, anuncio_fallos_seguidos: 1 }, NOW)).toBe(true)
    expect(reviewDue({ ...viejo, anuncio_estado: "no_comprobado" }, NOW)).toBe(true)
    expect(reviewDue({ ...viejo, anuncio_estado: "activo", anuncio_fallos_seguidos: 0 }, NOW)).toBe(false)
  })
})

const row = (anuncio_id: string, precio: number, usado = true): ComparableRow => ({ coche_id: "c1", fuente: "wallapop", anuncio_id, url: `u/${anuncio_id}`, precio, usado, motivo: null })

describe("comparables: solo lo que cambia", () => {
  it("los mismos que la vez anterior: no se escribe nada", () => {
    const nuevos = [row("a", 10000), row("b", 12000)]
    const existing = nuevos.map((r, i) => ({ id: i + 1, fuente: r.fuente, anuncio_id: r.anuncio_id, firma: comparableHash(r) }))
    expect(diffComparables(existing, nuevos)).toEqual({ borrar: [], upsert: [] })
  })
  it("borra los que ya no salen y escribe solo el nuevo y el cambiado", () => {
    const antes = [row("a", 10000), row("b", 12000), row("c", 9000)]
    const existing = antes.map((r, i) => ({ id: i + 1, fuente: r.fuente, anuncio_id: r.anuncio_id, firma: comparableHash(r) }))
    const d = diffComparables(existing, [row("a", 10000), row("b", 12500), row("d", 11000)])
    expect(d.borrar).toEqual([3])
    expect(d.upsert.map(r => r.anuncio_id)).toEqual(["b", "d"])
    expect(d.upsert.every(r => typeof r.firma === "string")).toBe(true)
  })
  it("las filas antiguas sin huella se reescriben una vez", () => {
    expect(diffComparables([{ id: 1, fuente: "wallapop", anuncio_id: "a", firma: null }], [row("a", 10000)]).upsert).toHaveLength(1)
  })
  it("como mucho 30 descartados", () => expect(MAX_DESCARTADOS).toBe(30))
})

describe("coche e historial tras un recálculo", () => {
  const car = { id: "c1", fecha_recalculo: "2026-12-11T10:00:00Z", precio_venta_estimado_espana: 16000, precio_venta_propuesto: null, revisar_precio: false, confianza_precio: "media", n_comparables: 8, facilidad_venta: 3, resumen_comparables: "viejo" }
  const base = { precio_venta_estimado_espana: 16000, precio_venta_propuesto: null, revisar_precio: false, confianza_precio: "media", n_comparables: 8, facilidad_venta: 3, fecha_recalculo: "2026-12-13T10:00:00Z", updated_at: "2026-12-13T10:00:00Z" }
  it("nada cambia: no se escribe nada", () => {
    expect(recalcWrites(car, { ...base, resumen_comparables: "viejo" })).toEqual({ patch: null, historial: false })
  })
  it("mismo precio pero cambia el resumen (o el equipamiento): se escribe solo eso, sin historial", () => {
    const w = recalcWrites(car, { ...base, resumen_comparables: "nuevo" })
    expect(w.historial).toBe(false)
    expect(Object.keys(w.patch!).sort()).toEqual(["fecha_recalculo", "resumen_comparables", "updated_at"])
  })
  it("cambia el precio: solo las columnas cambiadas y el historial", () => {
    const w = recalcWrites(car, { ...base, precio_venta_estimado_espana: 16500 })
    expect(w.historial).toBe(true)
    expect(Object.keys(w.patch!).sort()).toEqual(["fecha_recalculo", "precio_venta_estimado_espana", "updated_at"])
  })
  it("cambia la facilidad pero no el precio: el coche sí, el historial no", () => {
    const w = recalcWrites(car, { ...base, facilidad_venta: 2 })
    expect(w.historial).toBe(false)
    expect(w.patch).toMatchObject({ facilidad_venta: 2 })
  })
  it("primer recálculo: todo", () => {
    expect(recalcWrites({ ...car, fecha_recalculo: null }, base).historial).toBe(true)
  })
})

describe("actualizar_coche / guardar_coche: solo las columnas que cambian", () => {
  const current = { id: "c1", km: 50000, desglose: { lines: [{ label: "x", amount: 1 }], region: "cataluna" }, notas: "hola" }
  it("igual (aunque el JSON venga con otro orden de claves): nada", () => {
    expect(changedColumns({ km: 50000, desglose: { region: "cataluna", lines: [{ amount: 1, label: "x" }] }, updated_at: "t" }, current)).toEqual({ patch: {}, changed: false })
  })
  it("cambia una: esa y updated_at", () => {
    expect(changedColumns({ km: 51000, notas: "hola", updated_at: "t" }, current)).toEqual({ patch: { km: 51000, updated_at: "t" }, changed: true })
  })
})

describe("caché de páginas de los portales", () => {
  const page = { status: 200, listings: [], next: null, pages: 1 }
  // KV de mentira: putsLeft = escrituras que quedan hoy
  const fakeKv = (putsLeft: number) => {
    const store = new Map<string, string>()
    return {
      store,
      kv: {
        get: async (k: string, type?: string) => { const v = store.get(k); return v == null ? null : type === "json" ? JSON.parse(v) : v },
        put: async (k: string, v: string) => { if (putsLeft-- <= 0) throw new Error("KV put() limit exceeded for the day."); store.set(k, v) },
      },
    }
  }
  // Supabase de mentira: apunta las filas que se escriben en busquedas_cache
  const fakeClient = () => {
    const rows: unknown[] = []
    const q: any = { select: () => q, eq: () => q, gte: () => q, lt: () => q, maybeSingle: async () => ({ data: null }), delete: () => q, then: (r: any) => r({ error: null }) }
    return { rows, client: { from: () => ({ ...q, upsert: async (r: unknown[]) => { rows.push(...(Array.isArray(r) ? r : [r])); return { error: null } } }) } as any }
  }
  beforeEach(() => _resetPortalCacheMemory())

  it("guarda en KV y otro coche con la misma búsqueda la reutiliza (sin volver a guardarla)", async () => {
    const { kv, store } = fakeKv(10)
    const { client, rows } = fakeClient()
    const c1 = portalCache(client, { PORTAL_CACHE: kv as any }, () => {})
    expect(await c1.get("https://x/1")).toBeNull()
    c1.set("https://x/1", page)
    await c1.flush()
    expect(store.size).toBe(1)
    _resetPortalCacheMemory() // otra instancia del Worker: solo KV
    const c2 = portalCache(client, { PORTAL_CACHE: kv as any }, () => {})
    expect(await c2.get("https://x/1")).toEqual(page)
    await c2.flush()
    expect(store.size).toBe(1)
    expect(rows).toHaveLength(0)
  })
  it("si KV se llena, ese día va a Postgres", async () => {
    const { kv } = fakeKv(1)
    const { client, rows } = fakeClient()
    const c = portalCache(client, { PORTAL_CACHE: kv as any }, () => {})
    c.set("https://x/a", page); c.set("https://x/b", page); c.set("https://x/c", page)
    await c.flush()
    expect(rows.map((r: any) => r.url)).toEqual(["https://x/b", "https://x/c"])
  })
})
