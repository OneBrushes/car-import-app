// Limpieza de coches descartados y vendidos / retirados (para que la base de datos y el almacenamiento ocupen menos):
//  · Automática: a los 2 días de descartar un coche (descartado_en) o de pasar a «Vendido / retirado» (retirado_en) se borran
//    sus fotos del bucket «coches-claude», menos la principal. Cada noche de 03:00 a 03:59 de Madrid, por tandas.
//  · Automática: a los 30 días de descartar un coche se compacta su información (JSON del recálculo y del equipamiento,
//    comparables): si vuelve a activo, se recalcula. Tras la limpieza de fotos, cada noche, por tandas.
//  · Botones «Eliminar descartados» / «Eliminar vendidos» de la app, con tres modos (por tandas; la app repite hasta acabar):
//      fotos     → borra TODAS las fotos y compacta la información (deja solo los datos básicos del coche)
//      primera   → deja solo la foto principal (la app la reduce) y compacta la información
//      comprimir → compacta la información y devuelve las fotos para que la app las reduzca (el Worker no puede recomprimir
//                  imágenes) y las vuelva a subir con /api/coches/foto
//      eliminar  → borra el coche por completo (fila, fotos, comparables, historial, mensajes…)
//    Cada tanda mide la base de datos (espacio_coches, supabase/2026-12_espacio.sql) y las fotos antes y después.
// Nunca se tocan las fotos de un coche que se movió a «mis coches» (imported_cars las sigue usando) ni los que estén en Comprados.
import type { SupabaseClient } from "@supabase/supabase-js"
import { CARS_TABLE } from "./db"
import type { Env } from "./env"
import { PHOTOS_BUCKET, publicPrefix } from "./photos"
import { withMinis } from "../../../lib/image-size"

export const DISCARD_PHOTO_DAYS = 2
/** Coches por ejecución: ~3 peticiones cada uno (listar, borrar, guardar) */
const CLEAN_BATCH = 10
const BATCH = 8

const missingColumn = (msg: string) => /descartado_en|fotos_limpiadas_en|compactado_en|does not exist|schema cache/i.test(msg)

/** Estados que se limpian y la columna con la fecha en que el coche entró en ese estado */
export const CLEANABLE = { descartado: "descartado_en", retirado: "retirado_en" } as const
export type CleanableState = keyof typeof CLEANABLE
import { isPending, type CleanupMode } from "../../../lib/limpieza"
export type { CleanupMode }

/** Tablas con filas de cada coche que no hacen falta en un coche descartado o vendido (se borran al compactar) */
const HEAVY_TABLES = ["comparables_espana", "precio_venta_historial", "revisiones_anuncios", "recalculos_cola"]

/** Columnas que se vacían al compactar: cálculos, textos largos y datos del recálculo (quedan marca, modelo, precios, km, notas…) */
const COMPACT_PATCH = {
  desglose: {}, resumen_comparables: null, avisos_recalculo: null, aviso_impuesto: null, viaje_detalle: null,
  facilidad_venta_motivo: null, comparables_p25: null, comparables_mediana: null, comparables_p75: null,
  precio_venta_propuesto: null, beneficio_propuesto: null, revisar_precio: false,
  ajuste_equipamiento: null, equipamiento_fotos: null,
}

export const COMPACT_DISCARDED_DAYS = 30
const COMPACT_BATCH = 25

/** Descartados hace más de 30 días sin compactar: se vacían los JSON grandes y se borran sus comparables (null = falta SQL) */
export async function compactOldDiscarded(client: SupabaseClient, now = new Date()): Promise<number | null> {
  const limite = new Date(now.getTime() - COMPACT_DISCARDED_DAYS * 86400_000).toISOString()
  const { data, error } = await client.from(CARS_TABLE).select("id")
    .eq("estado", "descartado").lt("descartado_en", limite).is("compactado_en", null).is("movido_a", null).limit(COMPACT_BATCH)
  if (error) {
    if (missingColumn(error.message)) return null
    throw new Error(error.message)
  }
  const ids = (data ?? []).map(r => r.id as string)
  if (!ids.length) return 0
  const del = await client.from("comparables_espana").delete().in("coche_id", ids)
  if (del.error && !/does not exist|schema cache/i.test(del.error.message)) throw new Error(del.error.message)
  const upd = await client.from(CARS_TABLE).update({ ...COMPACT_PATCH, compactado_en: now.toISOString() }).in("id", ids).eq("estado", "descartado")
  if (upd.error) throw new Error(upd.error.message)
  return ids.length
}

/** Archivos de la carpeta de un coche con su tamaño */
async function folder(client: SupabaseClient, carId: string): Promise<{ name: string; size: number }[]> {
  const { data } = await client.storage.from(PHOTOS_BUCKET).list(carId, { limit: 1000 })
  return (data ?? []).filter(f => f.id).map(f => ({ name: `${carId}/${f.name}`, size: Number(f.metadata?.size ?? 0) }))
}

/** Borra de la carpeta todo lo que no esté en keep. Devuelve los bytes antes y después */
async function pruneFolder(client: SupabaseClient, supabaseUrl: string, carId: string, keep: string[]): Promise<{ antes: number; despues: number; quedan: { name: string; size: number }[] }> {
  const prefix = publicPrefix(supabaseUrl)
  // La miniatura de la principal se queda con ella
  keep = withMinis(keep)
  const keepPaths = new Set(keep.filter(u => u.startsWith(prefix)).map(u => u.slice(prefix.length)))
  const files = await folder(client, carId)
  const remove = files.filter(f => !keepPaths.has(f.name))
  if (remove.length) await client.storage.from(PHOTOS_BUCKET).remove(remove.map(f => f.name))
  const antes = files.reduce((n, f) => n + f.size, 0)
  return { antes, despues: antes - remove.reduce((n, f) => n + f.size, 0), quedan: files.filter(f => keepPaths.has(f.name)) }
}

/** Bytes en la base de datos de estos coches y lo que cuelga de ellos (null = falta supabase/2026-12_espacio.sql) */
async function dbBytes(client: SupabaseClient, ids: string[]): Promise<number | null> {
  if (!ids.length) return 0
  const { data, error } = await client.rpc("espacio_coches", { ids })
  return error ? null : Number(data ?? 0)
}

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
    const all = car.fotos ?? []
    const main = car.foto_url ?? all[0] ?? null
    const keep = main ? [main] : []
    // Primero la fila y luego los archivos: si la fila no se guarda, no se borra nada (no quedan enlaces rotos)
    const upd = await client.from(CARS_TABLE).update({ fotos: keep, foto_url: main, fotos_limpiadas_en: now.toISOString() }).eq("id", car.id)
    if (upd.error) { console.error("cleanDiscardedPhotos:", car.id, upd.error.message); continue }
    await pruneFolder(client, env.SUPABASE_URL, car.id, keep)
    fotos += Math.max(0, all.length - keep.length)
  }
  return { limpiados: cars.length, fotos }
}

export interface CleanupResult {
  procesados: number
  quedan: number
  /** Bytes en la base de datos antes y después (null si falta el SQL para medirlo) */
  db_antes: number | null
  db_despues: number | null
  /** Bytes de fotos antes y después (en «comprimir», después = antes: la app sube las reducidas y suma la diferencia) */
  fotos_antes: number
  fotos_despues: number
  /** Solo «comprimir»: fotos que la app tiene que reducir y volver a subir */
  para_comprimir?: { id: string; path: string; url: string; size: number }[]
}

/** Una tanda de «Eliminar descartados / vendidos» en el modo elegido */
export async function cleanupBatch(client: SupabaseClient, env: Env, estado: CleanableState, modo: CleanupMode): Promise<CleanupResult> {
  // Pendientes según el modo (aunque ya se compactaran antes con otro modo):
  //   eliminar → todos · primera → sin compactar o con más de una foto · fotos → sin compactar o con alguna foto · comprimir → sin compactar
  const { data, error } = await client.from(CARS_TABLE).select("id, movido_a, fotos, foto_url, compactado_en").eq("estado", estado).limit(2000)
  if (error) throw new Error(missingColumn(error.message) ? "Falta ejecutar supabase/2026-12_espacio.sql en Supabase" : error.message)
  const pending = (data ?? []).filter(c => isPending(modo, c))
  // Los enlazados en Comprados no se tocan
  const all = pending.slice(0, BATCH + 20)
  const { data: linked } = all.length
    ? await client.from("inventory_cars").select("coche_claude_id").in("coche_claude_id", all.map(c => c.id))
    : { data: [] as { coche_claude_id: string }[] }
  const skip = new Set((linked ?? []).map(l => l.coche_claude_id as string))
  const cars = all.filter(c => !skip.has(c.id)).slice(0, BATCH)
  const ids = cars.map(c => c.id)
  const db_antes = await dbBytes(client, ids)

  let fotos_antes = 0, fotos_despues = 0
  const para_comprimir: CleanupResult["para_comprimir"] = []
  const mains = new Map<string, string | null>()
  const prefix = publicPrefix(env.SUPABASE_URL)
  for (const car of cars) {
    if (car.movido_a) continue // sus fotos las usa «mis coches»
    if (modo === "comprimir") {
      const files = await folder(client, car.id)
      fotos_antes += files.reduce((n, f) => n + f.size, 0)
      fotos_despues += files.reduce((n, f) => n + f.size, 0)
      for (const f of files) para_comprimir.push({ id: car.id, path: f.name, url: prefix + f.name, size: f.size })
    } else if (modo === "primera") {
      // Se queda solo la principal; la app la reduce y la vuelve a subir
      const main = (car.foto_url as string | null) ?? (car.fotos as string[] | null)?.[0] ?? null
      const r = await pruneFolder(client, env.SUPABASE_URL, car.id, main ? [main] : [])
      fotos_antes += r.antes
      fotos_despues += r.despues
      for (const f of r.quedan.filter(f => !f.name.endsWith("-mini.webp"))) para_comprimir.push({ id: car.id, path: f.name, url: prefix + f.name, size: f.size })
      mains.set(car.id, main)
    } else {
      const r = await pruneFolder(client, env.SUPABASE_URL, car.id, [])
      fotos_antes += r.antes
      fotos_despues += r.despues
    }
  }

  if (ids.length) {
    if (modo === "eliminar") {
      const del = await client.from(CARS_TABLE).delete().in("id", ids)
      if (del.error) throw new Error(del.error.message)
    } else {
      for (const t of HEAVY_TABLES) {
        const { error: e } = await client.from(t).delete().in("coche_id", ids)
        if (e && !/does not exist|schema cache/i.test(e.message)) throw new Error(`${t}: ${e.message}`)
      }
      const patch: Record<string, unknown> = { ...COMPACT_PATCH, compactado_en: new Date().toISOString(), fotos_limpiadas_en: new Date().toISOString() }
      if (modo === "fotos") Object.assign(patch, { fotos: [], foto_url: null })
      if (modo !== "primera") {
        const upd = await client.from(CARS_TABLE).update(patch).in("id", ids)
        if (upd.error) throw new Error(upd.error.message)
      } else {
        // Cada coche con su foto principal (los movidos a «mis coches» conservan las suyas)
        const sinFotos = ids.filter(id => !mains.has(id))
        if (sinFotos.length) {
          const upd = await client.from(CARS_TABLE).update(patch).in("id", sinFotos)
          if (upd.error) throw new Error(upd.error.message)
        }
        for (const [id, main] of mains) {
          const upd = await client.from(CARS_TABLE).update({ ...patch, fotos: main ? [main] : [], foto_url: main }).eq("id", id)
          if (upd.error) throw new Error(upd.error.message)
        }
      }
    }
  }
  const db_despues = modo === "eliminar" ? (db_antes == null ? null : 0) : await dbBytes(client, ids)

  // Quedan: los pendientes que no se han tocado en esta tanda (sin contar los enlazados en Comprados)
  const done = new Set(ids)
  const count = pending.filter(c => !done.has(c.id) && !skip.has(c.id)).length
  return {
    procesados: ids.length, quedan: count,
    db_antes, db_despues, fotos_antes, fotos_despues,
    ...(modo === "comprimir" || modo === "primera" ? { para_comprimir } : {}),
  }
}

/** «comprimir»: la app sube una foto ya reducida en la misma ruta (solo coches descartados o vendidos) */
export async function replacePhoto(client: SupabaseClient, carId: string, path: string, body: ArrayBuffer, contentType = "image/webp"): Promise<number> {
  const type = contentType === "image/jpeg" ? "image/jpeg" : "image/webp"
  if (!new RegExp(`^${carId}/[A-Za-z0-9._-]+$`).test(path)) throw new Error("Ruta de foto no válida")
  if (body.byteLength < 500 || body.byteLength > 3 * 1024 * 1024) throw new Error("Tamaño de foto no válido")
  const { data: car } = await client.from(CARS_TABLE).select("estado, movido_a").eq("id", carId).maybeSingle()
  if (!car || !(car.estado in CLEANABLE) || car.movido_a) throw new Error("Solo se pueden comprimir fotos de coches descartados o vendidos")
  const { error } = await client.storage.from(PHOTOS_BUCKET).upload(path, body, { upsert: true, contentType: type, cacheControl: "31536000" })
  if (error) throw new Error(error.message)
  return body.byteLength
}
