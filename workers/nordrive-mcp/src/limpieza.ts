// Limpieza de coches descartados y vendidos / retirados (para que la base de datos y el almacenamiento ocupen menos):
//  · A los 2 días de descartar un coche (descartado_en) o de pasar a «Vendido / retirado» (retirado_en) se borran sus fotos
//    del bucket «coches-claude», menos la principal (para que la tarjeta siga mostrando el coche). Cada noche a las 03:00
//    de Madrid, por tandas (límite de 50 peticiones por ejecución).
//  · Botones «Eliminar descartados» y «Eliminar vendidos» de la app: los borran por completo (fila, fotos, contactos…).
// Nunca se tocan las fotos de un coche que se movió a «mis coches» (imported_cars las sigue usando) ni los que estén en Comprados.
import type { SupabaseClient } from "@supabase/supabase-js"
import { CARS_TABLE } from "./db"
import type { Env } from "./env"
import { pruneCarFolder } from "./photos"

export const DISCARD_PHOTO_DAYS = 2
/** Coches por ejecución: ~3 peticiones cada uno (listar, borrar, guardar) */
const CLEAN_BATCH = 10
const DELETE_BATCH = 12

const missingColumn = (msg: string) => /descartado_en|fotos_limpiadas_en|does not exist|schema cache/i.test(msg)

/** Estados que se limpian y la columna con la fecha en que el coche entró en ese estado */
export const CLEANABLE = { descartado: "descartado_en", retirado: "retirado_en" } as const
export type CleanableState = keyof typeof CLEANABLE

/** Fotos de los descartados y vendidos / retirados hace más de 2 días: se deja solo la principal */
export async function cleanDiscardedPhotos(client: SupabaseClient, env: Env, now = new Date()): Promise<{ limpiados: number; fotos: number } | null> {
  const limite = new Date(now.getTime() - DISCARD_PHOTO_DAYS * 86400_000).toISOString()
  const cars: { id: string; fotos: string[] | null; foto_url: string | null }[] = []
  for (const [estado, columna] of Object.entries(CLEANABLE)) {
    if (cars.length >= CLEAN_BATCH) break
    const { data, error } = await client.from(CARS_TABLE).select("id, fotos, foto_url")
      .eq("estado", estado).lt(columna, limite).is("fotos_limpiadas_en", null).is("movido_a", null)
      .limit(CLEAN_BATCH - cars.length)
    if (error) {
      if (missingColumn(error.message)) return null // falta supabase/2026-12_descartados.sql
      throw new Error(error.message)
    }
    cars.push(...(data ?? []))
  }
  let fotos = 0
  for (const car of cars) {
    const all = (car.fotos as string[] | null) ?? []
    const main = (car.foto_url as string | null) ?? all[0] ?? null
    const keep = main ? [main] : []
    await pruneCarFolder(client, env.SUPABASE_URL, car.id, keep)
    fotos += Math.max(0, all.length - keep.length)
    await client.from(CARS_TABLE).update({ fotos: keep, foto_url: main, fotos_limpiadas_en: now.toISOString() }).eq("id", car.id)
  }
  return { limpiados: cars.length, fotos }
}

/** Borra por completo una tanda de descartados o de vendidos / retirados (fotos incluidas). Devuelve borrados y los que quedan */
export async function deleteDiscarded(client: SupabaseClient, env: Env, estado: CleanableState = "descartado"): Promise<{ borrados: number; quedan: number; omitidos: number }> {
  const { data, error } = await client.from(CARS_TABLE).select("id, movido_a").eq("estado", estado).limit(DELETE_BATCH + 20)
  if (error) throw new Error(error.message)
  const cars = data ?? []
  // Los que estén enlazados en Comprados no se borran (no debería haber ninguno descartado, pero por si acaso)
  const { data: linked } = cars.length
    ? await client.from("inventory_cars").select("coche_claude_id").in("coche_claude_id", cars.map(c => c.id))
    : { data: [] as { coche_claude_id: string }[] }
  const skip = new Set((linked ?? []).map(l => l.coche_claude_id as string))
  const batch = cars.filter(c => !skip.has(c.id)).slice(0, DELETE_BATCH)
  for (const car of batch) {
    // Si se movió a «mis coches», sus fotos siguen en uso allí
    if (!car.movido_a) await pruneCarFolder(client, env.SUPABASE_URL, car.id, []).catch(e => console.error("fotos:", e))
  }
  if (batch.length) {
    const del = await client.from(CARS_TABLE).delete().in("id", batch.map(c => c.id))
    if (del.error) throw new Error(del.error.message)
  }
  const { count } = await client.from(CARS_TABLE).select("id", { count: "exact", head: true }).eq("estado", estado)
  return { borrados: batch.length, quedan: Math.max(0, (count ?? 0) - skip.size), omitidos: skip.size }
}
