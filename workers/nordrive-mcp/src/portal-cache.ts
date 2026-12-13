// Caché de 24 h de las páginas de resultados de los portales (Wallapop, AutoScout24, coches.net) para el recálculo del precio
// de venta en España. Antes iba en Postgres (busquedas_cache): ~1.000 páginas de ~43 KB al día escritas y leídas en el disco
// de Supabase. Ahora va en Cloudflare KV, que borra solo cada página a las 24 h.
//  · La clave es la URL de la búsqueda: dos coches del mismo modelo con la misma búsqueda usan la misma página (se guarda una vez).
//  · Memoria del Worker: la misma página no se pide dos veces a KV mientras el Worker siga vivo (varios coches seguidos).
//  · El plan gratis de KV deja 1.000 escrituras al día: si se pasa, ese día se guarda en Postgres como antes (y se lee de ahí).
import type { SupabaseClient } from "@supabase/supabase-js"
import type { CachedPage } from "../../../lib/spain-prices/pipeline"

/** Lo que se usa de Cloudflare KV (sin depender de los tipos del Worker: también lo usan los tests de la app) */
export interface KvLike {
  get(key: string, type: "json"): Promise<unknown>
  get(key: string): Promise<string | null>
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
}

export const PORTAL_CACHE_HOURS = 24
const PG_TABLE = "busquedas_cache"
const MEM_MAX = 300

type Entry = { page: CachedPage; until: number }
/** Memoria del Worker (dura lo que viva la instancia; varias llamadas seguidas la comparten) */
const mem = new Map<string, Entry>()
/** Día (Madrid) en que KV dijo que se había llegado al límite de escrituras: ese día se escribe en Postgres */
let kvLlenoDia: string | null = null

const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" })
const remember = (url: string, page: CachedPage, until: number) => {
  if (mem.size >= MEM_MAX) mem.delete(mem.keys().next().value!)
  mem.set(url, { page, until })
}
// Claves de KV: máx. 512 bytes; las URLs largas van con su hash
async function kvKey(url: string): Promise<string> {
  if (url.length <= 400) return `p:${url}`
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url))
  return `h:${[...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, "0")).join("")}`
}

export interface PortalCache {
  get: (url: string) => Promise<CachedPage | null>
  set: (url: string, page: CachedPage) => void
  /** Guarda las páginas nuevas (una vez al final del recálculo) */
  flush: () => Promise<void>
  /** Marcas de un día (p. ej. «coches.net bloquea hoy») */
  flag: (key: string) => Promise<boolean>
  setFlag: (key: string) => Promise<void>
}

export function portalCache(client: SupabaseClient, env: { PORTAL_CACHE?: KvLike }, log: (m: string) => void = console.log): PortalCache {
  const kv = env.PORTAL_CACHE
  const ttlMs = PORTAL_CACHE_HOURS * 3600_000
  const pending = new Map<string, CachedPage>()
  const kvUsable = () => !!kv && kvLlenoDia !== today()

  const fromPg = async (url: string): Promise<CachedPage | null> => {
    const since = new Date(Date.now() - ttlMs).toISOString()
    const { data } = await client.from(PG_TABLE).select("status, pagina, created_at").eq("url", url).gte("created_at", since).maybeSingle()
    if (!data) return null
    remember(url, { ...(data.pagina as Omit<CachedPage, "status">), status: data.status }, Date.parse(data.created_at) + ttlMs)
    return mem.get(url)!.page
  }

  return {
    async get(url) {
      const m = mem.get(url)
      if (m && m.until > Date.now()) return m.page
      if (pending.has(url)) return pending.get(url)!
      if (kv) {
        const hit = (await kv.get(await kvKey(url), "json").catch(() => null)) as { page?: CachedPage; until: number } | null
        if (hit?.page) { remember(url, hit.page, hit.until); return hit.page }
      }
      // Postgres solo sin KV o el día en que KV se llenó (si no, ni se le pregunta: menos lecturas en Supabase)
      return kvUsable() ? null : fromPg(url)
    },
    set(url, page) {
      pending.set(url, page)
      remember(url, page, Date.now() + ttlMs)
    },
    async flush() {
      if (!pending.size) return
      const pages = [...pending.entries()]
      pending.clear()
      const toPg: [string, CachedPage][] = []
      for (const [url, page] of pages) {
        if (!kvUsable()) { toPg.push([url, page]); continue }
        try {
          await kv!.put(await kvKey(url), JSON.stringify({ page, until: Date.now() + ttlMs }), { expirationTtl: PORTAL_CACHE_HOURS * 3600 })
        } catch (e) {
          // Límite diario de escrituras (u otro fallo de KV): el resto del día, a Postgres
          kvLlenoDia = today()
          log(`KV no admite más escrituras hoy (${e instanceof Error ? e.message : e}): la caché de portales va a Postgres`)
          toPg.push([url, page])
        }
      }
      if (toPg.length) {
        const now = new Date().toISOString()
        const { error } = await client.from(PG_TABLE).upsert(toPg.map(([url, p]) => ({ url, status: p.status, pagina: { listings: p.listings, next: p.next, pages: p.pages }, created_at: now })))
        if (error) console.error(`${PG_TABLE}:`, error.message)
        // Lo de Postgres de más de 2 días no sirve: se borra aquí (solo los días que se usa)
        await client.from(PG_TABLE).delete().lt("created_at", new Date(Date.now() - 2 * 86400_000).toISOString())
      }
    },
    async flag(key) {
      if (kv && (await kv.get(`f:${key}`).catch(() => null)) != null) return true
      // Sin KV, o si hoy se llenó (la marca pudo ir a Postgres)
      if (kv && kvLlenoDia !== today()) return false
      return !!(await client.from(PG_TABLE).select("url").eq("url", key).maybeSingle()).data
    },
    async setFlag(key) {
      if (kvUsable()) {
        try { await kv!.put(`f:${key}`, "1", { expirationTtl: 36 * 3600 }); return } catch { kvLlenoDia = today() }
      }
      await client.from(PG_TABLE).upsert({ url: key, status: 403, pagina: {}, created_at: new Date().toISOString() })
    },
  }
}

/** Solo para los tests: vacía la memoria y el aviso de KV lleno */
export function _resetPortalCacheMemory() { mem.clear(); kvLlenoDia = null }
