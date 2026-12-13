// Precio de venta en España con comparables (Wallapop + AutoScout24.es), en el Worker.
//  · Cola (recalculos_cola): el botón de la app y el MCP procesan su coche al momento; «Recalcular todos», los coches nuevos
//    y el recálculo de cada noche esperan a que el cron (cada minuto) los vaya cogiendo de uno en uno.
//  · Plan gratuito: 50 peticiones por ejecución → un coche por ejecución (~7 al portal, ~10 a la IA, ~15 a Supabase).
//  · Portales: ~1 petición por segundo y caché de 24 h por URL (Cloudflare KV, src/portal-cache.ts). IA: caché por anuncio (clasificaciones_cache).
//  · Noche: la IA va por lotes (Message Batches, mitad de precio). 1.ª pasada: se buscan los anuncios y se apuntan los que
//    necesitan IA (ia_pendientes); se manda un lote; al terminar (y la 2.ª ronda con Sonnet si Haiku dudó) se recalcula cada
//    coche otra vez, ya todo desde la caché.
//  · Sin ANTHROPIC_API_KEY: solo reglas de texto (la confianza no pasa de media).
import type { SupabaseClient } from "@supabase/supabase-js"
import { classifyParams, costUsd, classifyWithAI, HAIKU, makeAnthropic, parseAnswer, SONNET, type AiUsage } from "../../../lib/spain-prices/ai"
import type { Classification } from "../../../lib/spain-prices/classify"
import { DEFAULT_OPTIONS, type EstimateOptions } from "../../../lib/spain-prices/estimate"
import { runPipeline, type CarInput } from "../../../lib/spain-prices/pipeline"
import {
  diffComparables, manualPricePatch, normalizeEquipmentOptions, normalizeSaleOptions, planSalePrice, recalcWrites, RECALC_PRIORITY, RECALC_STATES, SALE_SETTINGS_KEY, type ComparableRow, type RecalcCar, type RecalcOrigin,
} from "../../../lib/spain-prices/apply"
import { ageInYears, depreciationPercent, type ImportCostSettings } from "../../../lib/import-costs"
import {
  combineReadings, comparableEquipment, equipmentFromListingHtml, equipmentFromPasted, equipmentTarget, extraPrices, mergeEquipment, photoRule, readEquipment, sanitizeEquipment, withPhotos,
  type ComparableEquipment, type EquipmentReading, type ExtraId, type ExtraPriceRow, type StoredEquipment,
} from "../../../lib/spain-prices/equipment"
import {
  analyzeCarPhotos, analyzeComparablePhotos, applyPhotosToCar, DEFAULT_PHOTO_OPTIONS, normalizePhotoOptions, photoCacheKey, pickPhotos, USD_TO_EUR,
  type CarPhotoAnalysis, type PhotoExtras, type PhotoOptions,
} from "../../../lib/spain-prices/photos-ai"
type Anthropic = ReturnType<typeof makeAnthropic>
import { notifyOwner } from "./push"
import { CARS_TABLE, costSettings } from "./db"
import { portalCache } from "./portal-cache"
import type { Env } from "./env"

export const QUEUE_TABLE = "recalculos_cola"
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"
/** Consultas a la IA por coche y ejecución (cada una puede gastar 2 de las 50 peticiones si reintenta) */
const MAX_AI_CALLS = 10
/** Un recálculo dura menos de 1 min: si lleva más de 3 «procesando», es que Cloudflare cortó la ejecución */
const STALE_MINUTES = 3
const MAX_INTENTOS = 4
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

type AiAnswer = { answer: Partial<Classification> | null; model: "haiku" | "sonnet" }

export interface QueueRow {
  id: number
  coche_id: string
  origen: RecalcOrigin
  estado: string
  fase: string | null
  lote: string | null
  intentos: number
}

export interface ProcessOutcome {
  ok: boolean
  esperandoIa?: boolean
  resumen: string
  aplicado?: boolean
  precio?: number | null
}

async function saleOptions(client: SupabaseClient): Promise<EstimateOptions> {
  const { data } = await client.from("company_settings").select("value").eq("key", SALE_SETTINGS_KEY).maybeSingle()
  return normalizeSaleOptions(data?.value, DEFAULT_OPTIONS)
}

/** Precios de los extras (tabla extras_precios; si aún no existe, los del catálogo) */
export async function extraPriceRows(client: SupabaseClient): Promise<ExtraPriceRow[]> {
  const { data, error } = await client.from("extras_precios").select("extra, marca, modelo, precio_nuevo")
  return error ? [] : ((data ?? []) as ExtraPriceRow[])
}

/** El equipamiento de la ficha de un comparable se vuelve a leer a los 60 días */
const EQUIPMENT_CACHE_DAYS = 60

/**
 * Equipamiento del coche alemán: lista y descripción del anuncio (AutoScout24 y Kleinanzeigen; mobile.de bloquea al servidor:
 * ahí llega con el botón «Copiar para NorDrive») y las notas de Claude para lo que falte. null = no hay nada que leer.
 */
export async function readGermanEquipment(
  car: { url: string; version?: string | null; notas?: string | null },
  fetchText?: (url: string, headers?: Record<string, string>) => Promise<{ status: number; text: string }>,
): Promise<StoredEquipment | null> {
  let fromListing: EquipmentReading | null = null
  let origen = "notas"
  if (fetchText && /autoscout24\.|kleinanzeigen\.de/.test(car.url)) {
    const page = await fetchText(car.url, { "Accept-Language": "de-DE,de;q=0.9", Accept: "text/html" })
    const input = page.status === 200 ? equipmentFromListingHtml(car.url, page.text) : null
    if (input) { fromListing = readEquipment(input); origen = /kleinanzeigen/.test(car.url) ? "kleinanzeigen" : "autoscout24" }
  }
  const fromNotes = car.notas ? readEquipment({ texto: [car.version, car.notas].filter(Boolean).join("\n") }) : null
  if (!fromListing && !fromNotes) return null
  const r = combineReadings(fromListing, fromNotes)
  return { valores: r.valores, fuente: r.fuente, origen: fromListing && fromNotes ? `${origen} + notas` : origen, fecha: new Date().toISOString() }
}

/** En el Worker, sin reintentos: cada reintento es otra de las 50 peticiones por ejecución (si falla, se sigue con reglas) */
export function anthropicClient(env: Env) {
  return env.ANTHROPIC_API_KEY ? makeAnthropic(env.ANTHROPIC_API_KEY, 0) : null
}

async function saveUsage(client: SupabaseClient, usage: AiUsage[], cocheId: string | null, motivo: string) {
  if (!usage.length) return
  const { error } = await client.from("ia_uso").insert(usage.map(u => ({
    modelo: u.model, input_tokens: u.input_tokens, output_tokens: u.output_tokens, lote: u.batch,
    coste_usd: costUsd(u.model, u.input_tokens, u.output_tokens, u.batch), coche_id: cocheId, motivo,
  })))
  if (error) console.error("ia_uso:", error.message)
}

/**
 * Recalcula un coche. modoLote = la IA no se llama: se apunta en ia_pendientes y el coche queda esperando al lote.
 * Devuelve el resumen; guarda precio, estadísticas, comparables e historial.
 */
export async function recalcCar(
  client: SupabaseClient, env: Env, cocheId: string, origen: RecalcOrigin,
  opts: { modoLote?: boolean; settings?: ImportCostSettings; saleOpts?: EstimateOptions; ahorro?: boolean; analizarFotos?: boolean; reanalizarFotos?: boolean } = {},
): Promise<ProcessOutcome> {
  const { data: car, error } = await client.from(CARS_TABLE).select("*").eq("id", cocheId).maybeSingle()
  if (error) throw new Error(error.message)
  if (!car) return { ok: false, resumen: "Ese coche ya no existe" }
  const [settings, saleOpts, priceRows] = await Promise.all([opts.settings ?? costSettings(client), opts.saleOpts ?? saleOptions(client), extraPriceRows(client)])

  // Portales: ~1 petición por segundo; caché de 24 h por URL
  let last = 0
  const fetchText = async (url: string, headers: Record<string, string> = {}) => {
    const wait = last + 1100 - Date.now()
    if (wait > 0) await sleep(wait)
    last = Date.now()
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "es-ES,es;q=0.9", ...headers }, signal: AbortSignal.timeout(20_000) })
      return { status: res.status, text: await res.text() }
    } catch { return { status: 0, text: "" } }
  }
  // Páginas de los portales: caché de 24 h en Cloudflare KV (Postgres solo si KV se llena ese día), compartida entre coches
  const pageCache = portalCache(client, env, m => console.log(`[venta ${car.id.slice(0, 8)}] ${m}`))

  // IA: caché por anuncio; en modo lote, lo que falta se apunta para el lote de la noche
  // Modo ahorro (reintento tras un corte): sin IA ni coches.net, solo reglas de texto; no puede pasarse del límite
  const ai = opts.ahorro ? null : anthropicClient(env)
  const memo = new Map<string, AiAnswer>()
  const newCache: { clave: string; modelo: string; respuesta: unknown }[] = []
  const pending: { clave: string; prompt: string }[] = []
  const usage: AiUsage[] = []
  const loadCache = async (keys: string[]) => {
    const missing = keys.filter(k => !memo.has(k))
    for (let i = 0; i < missing.length; i += 150) {
      const { data } = await client.from("clasificaciones_cache").select("clave, modelo, respuesta").in("clave", missing.slice(i, i + 150))
      for (const row of data ?? []) memo.set(row.clave, { answer: row.respuesta as Partial<Classification> | null, model: row.modelo === "sonnet" ? "sonnet" : "haiku" })
    }
  }
  let aiCalls = 0
  const classifyAI = ai ? async (key: string, prompt: string): Promise<AiAnswer | null> => {
    if (!memo.has(key) && key.startsWith("coche:")) await loadCache([key])
    const hit = memo.get(key)
    if (hit) return hit
    if (opts.modoLote) { pending.push({ clave: key, prompt }); return { answer: null, model: "haiku" } }
    // Límite de 50 peticiones por ejecución (plan gratuito): como mucho MAX_AI_CALLS consultas a la IA por coche.
    // Las demás se quedan con las reglas de texto (sin guardar en caché: el siguiente recálculo las completa)
    if (aiCalls >= MAX_AI_CALLS) return { answer: null, model: "haiku" }
    aiCalls++
    try {
      const r = await classifyWithAI(ai, prompt)
      usage.push(...r.usage)
      const value = { answer: r.answer, model: r.model }
      memo.set(key, value)
      newCache.push({ clave: key, modelo: r.model, respuesta: r.answer })
      return value
    } catch (e) {
      console.error("IA:", e instanceof Error ? e.message : e)
      return null
    }
  } : undefined

  // Equipamiento del coche: se lee del anuncio la primera vez (lo corregido a mano manda siempre)
  let equipamientoNuevo: StoredEquipment | null = null
  if (!car.equipamiento && !opts.ahorro) {
    equipamientoNuevo = await readGermanEquipment(car, fetchText).catch(() => null)
    if (equipamientoNuevo) console.log(`[venta ${car.id.slice(0, 8)}] equipamiento leído (${equipamientoNuevo.origen})`)
  }
  // Fotos con IA: con el interruptor general o si se pide para este coche (botón «Analizar fotos» / MCP); nunca en modo ahorro
  const plan0 = !opts.ahorro && ai ? await photoPlan(client, env, opts.reanalizarFotos ? true : opts.analizarFotos) : null
  const photo = plan0?.activo ? plan0 : null
  let fotosCoche: CarPhotoAnalysis | null = (car.equipamiento_fotos as CarPhotoAnalysis | null) ?? null
  let fotosCocheNuevas = false
  if (photo) {
    const res = await analyzeGermanCar(client, ai!, car, photo.opts, !!opts.reanalizarFotos).catch(e => { console.error("fotos coche:", e); return null })
    if (res) { fotosCoche = res.analysis; fotosCocheNuevas = res.nuevo; if (res.usage) usage.push(res.usage) }
  }
  const storedEq = (equipamientoNuevo ?? car.equipamiento) as StoredEquipment | null
  // Regla de las fotos con los precios de los extras de ESTE coche (extras caros: 0,85 o verse en 2 fotos)
  const minConf = photoRule(photo?.opts ?? DEFAULT_PHOTO_OPTIONS, extraPrices(priceRows, car.marca, car.modelo), saleOpts.equipo?.umbralCaro)
  const conFotos = fotosCoche ? { ...(storedEq ?? { valores: {} }), valores: withPhotos(storedEq?.valores, fotosCoche.extras, minConf) } : storedEq
  if (fotosCoche) {
    // Contradicciones entre el anuncio y las fotos: no se decide sola, se avisa
    const base = mergeEquipment(storedEq?.valores, null)
    fotosCoche = { ...fotosCoche, avisos: applyPhotosToCar(base, storedEq?.fuente ?? {}, fotosCoche.extras, minConf).avisos }
  }
  const equipo = equipmentTarget({ ...car, equipamiento: conFotos }, priceRows, depreciationPercent, ageInYears)

  // Equipamiento de las fichas de AutoScout24.es: caché de 60 días; pocas fichas nuevas por recálculo (límite de peticiones)
  const newEquipment: { clave: string; valores: unknown; fuente: unknown; completo: boolean }[] = []
  const equipmentDetails = {
    load: async (keys: string[]) => {
      const out = new Map<string, EquipmentReading>()
      if (!keys.length) return out
      const since = new Date(Date.now() - EQUIPMENT_CACHE_DAYS * 86400_000).toISOString()
      const { data } = await client.from("comparables_equipamiento").select("clave, valores, fuente").in("clave", keys.slice(0, 300)).gte("created_at", since)
      for (const row of data ?? []) {
        const { probable_no, por_foto: _f, ...valores } = (row.valores ?? {}) as ComparableEquipment
        out.set(row.clave, { valores: valores as Record<ExtraId, boolean | null>, fuente: (row.fuente ?? {}) as EquipmentReading["fuente"], probable: probable_no })
      }
      return out
    },
    save: (clave: string, r: EquipmentReading, completo: boolean) => { newEquipment.push({ clave, valores: comparableEquipment(r), fuente: r.fuente, completo }) },
    // Con fotos, menos fichas (cada análisis de fotos es otra de las 50 peticiones)
    max: opts.ahorro ? 0 : photo ? 2 : origen === "boton" || origen === "mcp" ? 5 : 3,
  }
  const photoAnalysis = photo ? comparablePhotoAnalyzer(client, ai!, photo.opts, photo.restanteEur, usage, !!opts.reanalizarFotos) : undefined

  const input: CarInput = {
    id: car.id, marca: car.marca, modelo: car.modelo, version: car.version, anio: car.anio, km: car.km,
    potencia_cv: car.potencia_cv, combustible: car.combustible, carroceria: car.carroceria, acabado: car.acabado, equipo,
  }
  // coches.net: con el botón de un coche (o si se lo pide a Claude) hasta 2 páginas; en «Recalcular todos» y la cola, 1. En el
  // modo ahorro (reintento tras quedarse sin peticiones) no se usa. Si bloquea, fuera el resto del día
  const bloqueoCn = `bloqueo:cochesnet:${new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" })}`
  const unCoche = origen === "boton" || origen === "mcp"
  const cochesNet = !opts.ahorro && origen !== "noche" ? {
    paginas: unCoche ? 2 : 1,
    blocked: () => pageCache.flag(bloqueoCn),
    markBlocked: () => pageCache.setFlag(bloqueoCn),
  } : undefined
  console.log(`[venta ${car.id.slice(0, 8)}] origen ${origen} · coches.net ${cochesNet ? "sí" : "no"}`)
  const r = await runPipeline(input, { fetchText, classifyAI, prefetchAI: loadCache, pageCache, cochesNet, equipmentDetails, photoAnalysis, log: m => console.log(`[venta ${car.id.slice(0, 8)}] ${m}`) }, saleOpts)
  if (newEquipment.length) {
    const { error: e } = await client.from("comparables_equipamiento").upsert(newEquipment.map(x => ({ ...x, created_at: new Date().toISOString() })))
    if (e) console.error("comparables_equipamiento:", e.message)
  }

  // Cachés y gasto (una escritura de cada)
  await pageCache.flush()
  if (newCache.length) {
    const { error: e } = await client.from("clasificaciones_cache").upsert(newCache)
    if (e) console.error("clasificaciones_cache:", e.message)
  }
  // Gasto: la clasificación y las fotos por separado (el tope mensual de fotos se mira con motivo «fotos…»)
  const photoUsage = usage.filter(u => (u as AiUsage & { fotos?: boolean }).fotos)
  await saveUsage(client, usage.filter(u => !(u as AiUsage & { fotos?: boolean }).fotos), car.id, `recalcular (${origen})`)
  await saveUsage(client, photoUsage, car.id, `fotos (${origen})`)
  if (photo && photoUsage.length) await checkPhotoBudget(client, env, photo.opts)

  if (pending.length) {
    const uniq = [...new Map(pending.map(p => [p.clave, p])).values()]
    const { error: e } = await client.from("ia_pendientes").upsert(uniq, { onConflict: "clave", ignoreDuplicates: true })
    if (e) throw new Error(`ia_pendientes: ${e.message}`)
    return { ok: true, esperandoIa: true, resumen: `${uniq.length} anuncio(s) esperan al lote de IA de esta noche` }
  }

  const plan = planSalePrice(car as RecalcCar, r, settings, origen)
  if (equipamientoNuevo) plan.carPatch.equipamiento = equipamientoNuevo
  if (fotosCoche && (fotosCocheNuevas || photo)) plan.carPatch.equipamiento_fotos = fotosCoche
  if (plan0?.aviso) plan.carPatch.avisos_recalculo = [plan.carPatch.avisos_recalculo, plan0.aviso].filter(Boolean).join(" · ")
  await saveComparables(client, car.id, plan.comparables as ComparableRow[])
  // Coche e historial: solo si cambia el precio de venta (o la propuesta, la confianza, los comparables o la facilidad), y solo esas columnas
  const writes = recalcWrites(car as Record<string, unknown>, plan.carPatch)
  if (writes.patch) {
    // Columnas de SQL recientes (2026-12_dias_publicado.sql, 2026-12_facilidad_fuente.sql): si aún no existen, se guarda lo demás
    const OPCIONALES = ["dias_publicado_n", "portales_faltan", "facilidad_venta_fuente", "precios_vendedor"]
    let patch = { ...writes.patch }
    let upd = await client.from(CARS_TABLE).update(patch).eq("id", car.id)
    for (let i = 0; i < OPCIONALES.length && upd.error; i++) {
      const falta = OPCIONALES.filter(c => c in patch && new RegExp(`(^|[^A-Za-z0-9_])${c}($|[^A-Za-z0-9_])`).test(upd.error!.message))
      if (!falta.length) break
      console.warn(`Falta ejecutar el SQL de ${falta.join(", ")}: se guarda sin esas columnas`)
      patch = Object.fromEntries(Object.entries(patch).filter(([k]) => !falta.includes(k)))
      upd = await client.from(CARS_TABLE).update(patch).eq("id", car.id)
    }
    if (upd.error) throw new Error(upd.error.message)
  }
  if (writes.historial) {
    let hist = await client.from("precio_venta_historial").insert(plan.historial)
    if (hist.error && /\bprecios_vendedor\b/.test(hist.error.message)) {
      const { precios_vendedor: _pv, ...sin } = plan.historial
      hist = await client.from("precio_venta_historial").insert(sin)
    }
    if (hist.error) console.error("precio_venta_historial:", hist.error.message)
  }
  const resumen = writes.patch ? plan.resumen : `${plan.resumen} · sin cambios (no se ha escrito nada)`
  return { ok: true, resumen, aplicado: plan.aplicado && !!writes.patch, precio: r.result.precio }
}

const COMPARABLES_TABLE = "comparables_espana"

/**
 * Guarda los comparables de un coche escribiendo solo lo que cambia: borra los anuncios que ya no salen y escribe los nuevos o
 * cambiados (huella por fila). Si salen los mismos que la vez anterior, no se escribe nada. Sin el SQL
 * 2026-12_disco.sql (columna firma e índice único), como antes: borrar todo y volver a insertar.
 */
async function saveComparables(client: SupabaseClient, cocheId: string, rows: ComparableRow[]) {
  const prev = await client.from(COMPARABLES_TABLE).select("id, fuente, anuncio_id, firma").eq("coche_id", cocheId)
  if (!prev.error) {
    const { borrar, upsert } = diffComparables((prev.data ?? []) as { id: number; fuente: string; anuncio_id: string; firma: string | null }[], rows)
    // Primero se guardan los nuevos y luego se borran los que salen: si algo falla a medias, el coche no se queda sin comparables
    const up = upsert.length ? await client.from(COMPARABLES_TABLE).upsert(upsert, { onConflict: "coche_id,fuente,anuncio_id" }) : { error: null }
    if (!up.error) {
      if (borrar.length) {
        const del = await client.from(COMPARABLES_TABLE).delete().in("id", borrar)
        if (del.error) throw new Error(`${COMPARABLES_TABLE}: ${del.error.message}`)
      }
      return
    }
    if (!/unique|exclusion|constraint|firma|profesional|vendedor/i.test(up.error.message)) throw new Error(`${COMPARABLES_TABLE}: ${up.error.message}`)
    console.warn(`comparables_espana sin el SQL 2026-12_disco.sql (${up.error.message}): se reescriben todos`)
  } else if (!/firma/.test(prev.error.message)) throw new Error(`${COMPARABLES_TABLE}: ${prev.error.message}`)
  // Como antes (falta el SQL): borrar todo e insertar
  const del = await client.from(COMPARABLES_TABLE).delete().eq("coche_id", cocheId)
  if (del.error) throw new Error(`${COMPARABLES_TABLE}: ${del.error.message}`)
  if (!rows.length) return
  let ins = await client.from(COMPARABLES_TABLE).insert(rows)
  // Sin el SQL 2026-12_vendedor_duplicados.sql: se guardan sin el tipo de vendedor
  if (ins.error && /\b(profesional|vendedor)\b/.test(ins.error.message)) {
    ins = await client.from(COMPARABLES_TABLE).insert(rows.map(({ profesional: _p, vendedor: _v, ...row }) => row))
  }
  if (ins.error) throw new Error(`${COMPARABLES_TABLE}: ${ins.error.message}`)
}

/** Mete coches en la cola (los que ya estén esperando no se duplican) */
export async function enqueue(client: SupabaseClient, ids: string[], origen: RecalcOrigin, lote: string | null = null): Promise<number> {
  if (!ids.length) return 0
  const { data: busy } = await client.from(QUEUE_TABLE).select("coche_id").in("estado", ["pendiente", "procesando", "esperando_ia"])
  const skip = new Set((busy ?? []).map(b => b.coche_id as string))
  const rows = ids.filter(id => !skip.has(id)).map(coche_id => ({ coche_id, origen, prioridad: RECALC_PRIORITY[origen], lote }))
  if (!rows.length) return 0
  const { error } = await client.from(QUEUE_TABLE).insert(rows)
  if (error) throw new Error(`recalculos_cola: ${error.message}`)
  return rows.length
}

/** Coches activos (los que se recalculan con «Recalcular todos» y cada noche) */
/** Coches activos; soloNuevos = solo los que aún no tienen precio con comparables (nunca recalculados) */
export async function activeCarIds(client: SupabaseClient, soloNuevos = false): Promise<string[]> {
  let q = client.from(CARS_TABLE).select("id").in("estado", [...RECALC_STATES])
  if (soloNuevos) q = q.is("fecha_recalculo", null)
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return (data ?? []).map(c => c.id as string)
}

async function finishItem(client: SupabaseClient, id: number, patch: Record<string, unknown>) {
  const { error } = await client.from(QUEUE_TABLE).update({ ...patch, terminado_en: new Date().toISOString() }).eq("id", id)
  if (error) console.error("recalculos_cola:", error.message)
}

/** Procesa un elemento de la cola ya cogido (estado «procesando») */
export async function processItem(client: SupabaseClient, env: Env, item: QueueRow, settings?: ImportCostSettings, analizarFotos?: boolean, reanalizarFotos?: boolean): Promise<ProcessOutcome> {
  try {
    const modoLote = item.origen === "noche" && item.fase !== "final" && !!env.ANTHROPIC_API_KEY
    // El 2.º intento aún es completo (un corte suele ser por coincidir con otros a la vez); el 3.º y el 4.º, en modo ahorro
    const ahorro = item.intentos >= 3
    const out = await recalcCar(client, env, item.coche_id, item.origen, { modoLote: modoLote && !ahorro, settings, ahorro, analizarFotos, reanalizarFotos })
    if (ahorro && out.ok && !out.esperandoIa) out.resumen += " · modo ahorro (sin IA): vuelve a recalcularlo con el botón para afinar el acabado"
    if (out.esperandoIa) await client.from(QUEUE_TABLE).update({ estado: "esperando_ia", resultado: out.resumen }).eq("id", item.id)
    else await finishItem(client, item.id, { estado: out.ok ? "hecho" : "error", resultado: out.resumen, error: out.ok ? null : out.resumen })
    return out
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    // Hasta 3 intentos (el cron lo vuelve a coger a los 10 min); luego queda en error
    await finishItem(client, item.id, item.intentos >= 3 ? { estado: "error", error: message } : { estado: "pendiente", error: message })
    return { ok: false, resumen: message }
  }
}

/** Botón de la app / MCP: mete el coche en la cola con prioridad y lo procesa ya */
export async function recalcNow(client: SupabaseClient, env: Env, cocheId: string, origen: "boton" | "mcp", analizarFotos?: boolean, reanalizarFotos?: boolean): Promise<ProcessOutcome> {
  // Libera filas «procesando» atascadas (un fallo a medias ya no bloquea el botón para siempre)
  await releaseStale(client).catch(e => console.error("releaseStale:", e))
  // Si estaba en la cola (p. ej. de «Recalcular todos»), se coge ese mismo elemento
  const { data: queued } = await client.from(QUEUE_TABLE).select("*").eq("coche_id", cocheId).in("estado", ["pendiente", "esperando_ia"]).maybeSingle()
  let item = queued as QueueRow | null
  if (item) {
    // Solo si sigue en el mismo estado: si otra ejecución lo acaba de coger, no se procesa dos veces
    const took = await client.from(QUEUE_TABLE).update({ estado: "procesando", empezado_en: new Date().toISOString(), intentos: item.intentos + 1, fase: "final" })
      .eq("id", item.id).eq("estado", item.estado).select("id")
    if (took.error) throw new Error(took.error.message)
    if (!took.data?.length) return { ok: false, resumen: "Ya se está recalculando ese coche; espera un minuto" }
    item = { ...item, fase: "final", intentos: item.intentos + 1 }
  } else {
    const { data, error } = await client.from(QUEUE_TABLE)
      .insert({ coche_id: cocheId, origen, prioridad: RECALC_PRIORITY[origen], estado: "procesando", empezado_en: new Date().toISOString(), intentos: 1 })
      .select("*").single()
    if (error) {
      // Lo está procesando el cron ahora mismo
      if (/recalculos_cola_un_coche|duplicate/i.test(error.message)) return { ok: false, resumen: "Ya se está recalculando ese coche; espera un minuto" }
      throw new Error(error.message)
    }
    item = data as QueueRow
  }
  // Con el botón (o el MCP) se recalcula como tal (con coches.net), aunque el coche estuviera en la cola de «Recalcular todos»
  return processItem(client, env, { ...item, origen }, undefined, analizarFotos, reanalizarFotos)
}

// --- Lotes de IA (noche) ----------------------------------------------------------------------------------------------

/** Mira el lote en curso, recoge sus resultados, manda el siguiente o devuelve los coches a la cola. Pocas peticiones. */
export async function handleAiBatches(client: SupabaseClient, env: Env): Promise<string | null> {
  const ai = anthropicClient(env)
  if (!ai) return null
  const { data: open } = await client.from("ia_lotes").select("*").eq("estado", "en_curso").limit(1).maybeSingle()
  if (open) {
    // Se consulta como mucho cada 4 minutos
    if (open.revisado_en && Date.now() - Date.parse(open.revisado_en) < 4 * 60_000) return null
    const batch = await ai.messages.batches.retrieve(open.id)
    await client.from("ia_lotes").update({ revisado_en: new Date().toISOString() }).eq("id", open.id)
    if (batch.processing_status !== "ended") return null
    const claves = open.claves as string[]
    const usage: AiUsage[] = []
    const cache: { clave: string; modelo: string; respuesta: unknown }[] = []
    const toSonnet: string[] = []
    let ok = 0, fallos = 0
    for await (const item of await ai.messages.batches.results(open.id)) {
      const clave = claves[Number(item.custom_id.slice(1))]
      if (!clave) continue
      if (item.result.type !== "succeeded") { fallos++; cache.push({ clave, modelo: open.ronda, respuesta: null }); continue }
      const msg = item.result.message
      usage.push({ model: open.ronda === "sonnet" ? SONNET : HAIKU, input_tokens: msg.usage.input_tokens, output_tokens: msg.usage.output_tokens, batch: true })
      const answer = parseAnswer(msg)
      ok++
      // Solo Haiku: nunca se pasa a Sonnet
      cache.push({ clave, modelo: open.ronda, respuesta: answer })
    }
    if (cache.length) await client.from("clasificaciones_cache").upsert(cache)
    const done = cache.map(c => c.clave)
    for (let i = 0; i < done.length; i += 150) await client.from("ia_pendientes").delete().in("clave", done.slice(i, i + 150))
    if (toSonnet.length) await client.from("ia_pendientes").update({ modelo: "sonnet", lote_id: null }).in("clave", toSonnet)
    await saveUsage(client, usage, null, `lote ${open.ronda}`)
    const resumen = `${ok} clasificados, ${fallos} fallos${toSonnet.length ? `, ${toSonnet.length} pasan a Sonnet` : ""}`
    await client.from("ia_lotes").update({ estado: "terminado", terminado_en: new Date().toISOString(), resumen }).eq("id", open.id)
    return `Lote ${open.ronda} terminado: ${resumen}`
  }

  // ¿Queda algún coche de la noche por la 1.ª pasada? Entonces aún no se manda el lote
  const { count: firstPass } = await client.from(QUEUE_TABLE).select("id", { count: "exact", head: true })
    .eq("origen", "noche").is("fase", null).in("estado", ["pendiente", "procesando"])
  if (firstPass) return null
  const { data: pend } = await client.from("ia_pendientes").select("clave, prompt, modelo").is("lote_id", null).limit(5000)
  if (pend?.length) {
    const ronda = "haiku"
    const items = pend
    const batch = await ai.messages.batches.create({
      requests: items.map((p, i) => ({ custom_id: `c${i}`, params: classifyParams(HAIKU, p.prompt) })),
    })
    await client.from("ia_lotes").insert({ id: batch.id, ronda, peticiones: items.length, claves: items.map(p => p.clave) })
    const keys = items.map(p => p.clave)
    for (let i = 0; i < keys.length; i += 150) await client.from("ia_pendientes").update({ lote_id: batch.id }).in("clave", keys.slice(i, i + 150))
    return `Lote ${ronda} enviado: ${items.length} anuncios`
  }
  // Ya no queda nada por clasificar: los coches que esperaban vuelven a la cola para la 2.ª pasada (todo desde la caché)
  const { count: anyPending } = await client.from("ia_pendientes").select("clave", { count: "exact", head: true })
  if (anyPending) return null
  const { data: waiting } = await client.from(QUEUE_TABLE).update({ estado: "pendiente", fase: "final" }).eq("estado", "esperando_ia").select("id")
  return waiting?.length ? `${waiting.length} coche(s) vuelven a la cola tras el lote de IA` : null
}

/** Una ejecución del cron (cada minuto): lotes de IA y el siguiente coche de la cola */
/**
 * Coches que se quedaron «procesando» porque Cloudflare cortó la ejecución (límite de peticiones o de tiempo): vuelven a la
 * cola (el 2.º intento es completo; el 3.º y el 4.º, en modo ahorro) y, al 4.º corte, pasan a «error» con el motivo. Nunca se quedan colgados.
 */
export async function releaseStale(client: SupabaseClient): Promise<number> {
  const limite = new Date(Date.now() - STALE_MINUTES * 60_000).toISOString()
  const { data: fallidos } = await client.from(QUEUE_TABLE)
    .update({ estado: "error", terminado_en: new Date().toISOString(), error: `Se ha cortado ${MAX_INTENTOS} veces (demasiadas peticiones para el servidor). Pulsa «Reintentar» o recalcúlalo con su botón.` })
    .eq("estado", "procesando").lt("empezado_en", limite).gte("intentos", MAX_INTENTOS).select("id")
  const { data: devueltos } = await client.from(QUEUE_TABLE)
    .update({ estado: "pendiente", error: "La ejecución anterior se cortó; se reintenta" })
    .eq("estado", "procesando").lt("empezado_en", limite).lt("intentos", MAX_INTENTOS).select("id")
  return (fallidos?.length ?? 0) + (devueltos?.length ?? 0)
}

/** Botón «Reintentar»: los que quedaron en error vuelven a la cola desde cero */
export async function retryErrors(client: SupabaseClient, lote?: string | null): Promise<number> {
  let q = client.from(QUEUE_TABLE).update({ estado: "pendiente", intentos: 0, error: null, terminado_en: null }).eq("estado", "error")
  if (lote) q = q.eq("lote", lote)
  const { data, error } = await q.select("id")
  if (error) throw new Error(error.message)
  return data?.length ?? 0
}

/**
 * Recálculos a la vez dentro de una misma instancia del servidor (comparten la memoria). Con el análisis de fotos cada coche
 * tarda más y, con la app pidiendo 3 a la vez más el cron, Cloudflare cortaba varios de golpe («exceededResources»). Los que
 * pasan de este número esperan su turno antes de coger un coche de la cola (esperar no gasta CPU).
 */
const MAX_RECALCULOS_A_LA_VEZ = 2
let recalculosActivos = 0
const esperandoTurno: (() => void)[] = []
async function tomarTurno() {
  if (recalculosActivos < MAX_RECALCULOS_A_LA_VEZ) { recalculosActivos++; return }
  await new Promise<void>(res => esperandoTurno.push(res))
}
function soltarTurno() {
  const siguiente = esperandoTurno.shift()
  if (siguiente) siguiente()
  else recalculosActivos--
}

export async function runQueueTick(client: SupabaseClient, env: Env): Promise<{ lote: string | null; coche: ProcessOutcome | null }> {
  await releaseStale(client).catch(e => console.error("releaseStale:", e))
  let lote: string | null = null
  try { lote = await handleAiBatches(client, env) } catch (e) { lote = `Error en el lote de IA: ${e instanceof Error ? e.message : e}` }
  // El turno se coge ANTES de sacar el coche de la cola: mientras espera, el coche sigue pendiente para los demás
  await tomarTurno()
  try {
    const { data, error } = await client.rpc("tomar_recalculo")
    if (error) {
      // Sin el SQL aún: no hay nada que hacer
      if (/tomar_recalculo|schema cache|does not exist/i.test(error.message)) return { lote, coche: null }
      throw new Error(error.message)
    }
    const item = (Array.isArray(data) ? data[0] : data) as QueueRow | undefined
    if (!item) return { lote, coche: null }
    return { lote, coche: await processItem(client, env, item) }
  } finally {
    soltarTurno()
  }
}

/**
 * Antiguo recálculo nocturno: DESACTIVADO (el usuario quiere que el recálculo sea siempre manual). No lo llama nadie;
 * se deja por si un día se vuelve a querer.
 */
export async function nightlyEnqueue(client: SupabaseClient): Promise<number> {
  await client.from("busquedas_cache").delete().lt("created_at", new Date(Date.now() - 2 * 86400_000).toISOString())
  // El recálculo nocturno no empieza hasta el primer «Recalcular todos» (lo decide el usuario)
  if ((await rawSaleSettings(client)).nocturno !== true) return 0
  // Los que se recalcularon en las últimas 20 h no hace falta repetirlos
  const { data } = await client.from(CARS_TABLE).select("id, fecha_recalculo").in("estado", [...RECALC_STATES])
  const cutoff = Date.now() - 20 * 3600_000
  const ids = (data ?? []).filter(c => !c.fecha_recalculo || Date.parse(c.fecha_recalculo) < cutoff).map(c => c.id as string)
  return enqueue(client, ids, "noche")
}

/** Cambio a mano desde la app: poner un precio manual, aceptar la propuesta o mantener el tuyo */
export async function setSalePrice(client: SupabaseClient, cocheId: string, accion: "manual" | "aplicar" | "mantener", precio?: number | null) {
  const { data: car, error } = await client.from(CARS_TABLE).select("*").eq("id", cocheId).maybeSingle()
  if (error) throw new Error(error.message)
  if (!car) throw new Error("No existe ese coche")
  const settings = await costSettings(client)
  const { carPatch, historial } = manualPricePatch(car as RecalcCar, accion, settings, precio)
  const upd = await client.from(CARS_TABLE).update(carPatch).eq("id", cocheId).select("*").single()
  if (upd.error) throw new Error(upd.error.message)
  if (historial) await client.from("precio_venta_historial").insert(historial)
  return upd.data
}

/** Guarda el descuento de negociación (0–30 %) */
async function rawSaleSettings(client: SupabaseClient): Promise<Record<string, unknown>> {
  const { data } = await client.from("company_settings").select("value").eq("key", SALE_SETTINGS_KEY).maybeSingle()
  return data?.value && typeof data.value === "object" ? (data.value as Record<string, unknown>) : {}
}

/** «Recalcular todos» (app o MCP, siempre a petición del usuario): todos los coches activos a la cola */
export async function startRecalcAll(client: SupabaseClient, soloNuevos = false): Promise<{ lote: string; total: number }> {
  const lote = crypto.randomUUID()
  return { lote, total: await enqueue(client, await activeCarIds(client, soloNuevos), "todos", lote) }
}

export async function saveSaleSettings(client: SupabaseClient, negociacion: number | null, equipo?: Record<string, unknown> | null, wallapopAmbito?: "espana" | "cataluna" | null) {
  const current = await saleOptions(client)
  const value = {
    ...(await rawSaleSettings(client)), ...current,
    ...(negociacion != null ? { negociacion: Math.min(0.3, Math.max(0, negociacion)) } : {}),
    ...(wallapopAmbito ? { wallapopAmbito } : {}),
    // Los valores fuera de límites se ignoran (se queda el anterior)
    ...(equipo ? { equipo: normalizeEquipmentOptions({ ...current.equipo, ...equipo }, current.equipo) } : {}),
  }
  const { error } = await client.from("company_settings").upsert({ key: SALE_SETTINGS_KEY, value }, { onConflict: "key" })
  if (error) throw new Error(error.message)
  return value
}

// --- Equipamiento del coche (chips de la app, botón «Copiar para NorDrive» y MCP) ------------------------------------------

/**
 * Cambia el equipamiento de un coche:
 *  · manual: lo corregido a mano (se mezcla con lo que ya hubiera; null en un extra = «desconocido» a mano); reset = borrar lo manual
 *  · releer: vuelve a leerlo del anuncio (AutoScout24 / Kleinanzeigen) y de las notas
 *  · pegado: lo copiado con el botón «Copiar para NorDrive» (mobile.de): su lista de equipamiento y el texto de la página
 * No recalcula el precio (eso sigue siendo con el botón).
 */
export async function updateCarEquipment(
  client: SupabaseClient, id: string,
  change: { manual?: Record<string, unknown> | null; reset?: boolean; releer?: boolean; pegado?: { u?: string; h?: string; a?: unknown; d?: string } },
) {
  const { data: car, error } = await client.from(CARS_TABLE).select("id, url, version, notas, equipamiento, equipamiento_manual").eq("id", id).maybeSingle()
  if (error) throw new Error(error.message)
  if (!car) throw new Error("No existe ese coche")
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (change.reset) patch.equipamiento_manual = null
  else if (change.manual) patch.equipamiento_manual = { ...(car.equipamiento_manual ?? {}), ...sanitizeEquipment(change.manual) }
  if (change.pegado) {
    const input = equipmentFromPasted({ h: String(change.pegado.h ?? ""), a: Array.isArray(change.pegado.a) ? change.pegado.a.map(String).slice(0, 200) : undefined, d: change.pegado.d })
    if (!input) throw new Error("No he encontrado el equipamiento en lo copiado")
    const notes = car.notas ? readEquipment({ texto: [car.version, car.notas].filter(Boolean).join("\n") }) : null
    const r = combineReadings(readEquipment(input), notes)
    patch.equipamiento = { valores: r.valores, fuente: r.fuente, origen: `copiado (${(input.lista ?? []).length} elementos de la lista)`, fecha: new Date().toISOString() } satisfies StoredEquipment
  } else if (change.releer) {
    const read = await readGermanEquipment(car, async (url, headers) => {
      try {
        const res = await fetch(url, { headers: { "User-Agent": UA, ...headers }, signal: AbortSignal.timeout(20_000) })
        return { status: res.status, text: await res.text() }
      } catch { return { status: 0, text: "" } }
    })
    if (read) patch.equipamiento = read
  }
  const { data, error: e } = await client.from(CARS_TABLE).update(patch).eq("id", id).select("*").single()
  if (e) throw new Error(e.message)
  return data
}

// --- Fotos con IA (fase 2) ----------------------------------------------------------------------------------------------
//  · Apagado por defecto (interruptor en los ajustes). El botón «Analizar fotos» de un coche y analizar_fotos del MCP lo hacen igualmente.
//  · Caché en fotos_analisis_cache por anuncio + fotos: recalcular otra vez no vuelve a pagar.
//  · Tope mensual en €: al llegar, se apaga el interruptor, no se analiza nada más y se avisa (push).
const PHOTO_CACHE_TABLE = "fotos_analisis_cache"
/** Comparables por petición a la IA (3 fotos cada uno) */
const PHOTO_BATCH = 4

export async function photoSettings(client: SupabaseClient): Promise<PhotoOptions> {
  return normalizePhotoOptions((await rawSaleSettings(client)).fotos)
}

/** Gasto en fotos este mes (€) */
export async function photoSpendEur(client: SupabaseClient): Promise<number> {
  const start = new Date()
  start.setUTCDate(1); start.setUTCHours(0, 0, 0, 0)
  const { data } = await client.from("ia_uso").select("coste_usd").like("motivo", "fotos%").gte("created_at", start.toISOString()).limit(10000)
  return (data ?? []).reduce((n, r) => n + Number(r.coste_usd || 0), 0) * USD_TO_EUR
}

async function disablePhotos(client: SupabaseClient, env: Env, spent: number, opts: PhotoOptions) {
  const raw = await rawSaleSettings(client)
  await client.from("company_settings").upsert({ key: SALE_SETTINGS_KEY, value: { ...raw, fotos: { ...opts, activo: false } } }, { onConflict: "key" })
  await notifyOwner(client, env, {
    title: "📷 Análisis de fotos apagado",
    body: `Has llegado al tope de ${opts.limiteMensualEur} € de este mes (${spent.toFixed(2)} €). Se vuelve a poder usar el mes que viene o si subes el tope en los ajustes.`,
    url: "/?tab=claude", tag: "fotos-tope",
  })
}

/** ¿Se analizan fotos en este recálculo? (interruptor o petición expresa, y queda presupuesto este mes) */
async function photoPlan(client: SupabaseClient, env: Env, force?: boolean): Promise<{ activo: boolean; opts: PhotoOptions; restanteEur: number; aviso?: string }> {
  const opts = await photoSettings(client)
  const wanted = force ?? opts.activo
  if (!wanted) return { activo: false, opts, restanteEur: 0 }
  const spent = await photoSpendEur(client)
  if (spent >= opts.limiteMensualEur) {
    if (opts.activo) await disablePhotos(client, env, spent, opts)
    return { activo: false, opts, restanteEur: 0, aviso: `Fotos: tope de ${opts.limiteMensualEur} € de este mes alcanzado (${spent.toFixed(2)} €); no se han analizado` }
  }
  return { activo: true, opts, restanteEur: opts.limiteMensualEur - spent }
}

/** Tras pagar fotos: si se ha pasado del tope, se apaga y se avisa */
async function checkPhotoBudget(client: SupabaseClient, env: Env, opts: PhotoOptions) {
  const spent = await photoSpendEur(client)
  if (spent >= opts.limiteMensualEur && (await photoSettings(client)).activo) await disablePhotos(client, env, spent, opts)
}

type PhotoUsage = AiUsage & { fotos: true }

/** Fotos del coche alemán: hasta 6 de su galería (nuestra copia comprimida); si ya se analizaron esas mismas, no se paga */
async function analyzeGermanCar(client: SupabaseClient, ai: Anthropic, car: Record<string, any>, opts: PhotoOptions, reanalizar = false):
  Promise<{ analysis: CarPhotoAnalysis; nuevo: boolean; usage?: PhotoUsage } | null> {
  const all: string[] = car.fotos?.length ? car.fotos : car.foto_url ? [car.foto_url] : []
  if (!all.length) return null
  const fotos = pickPhotos(all, opts.maxFotosCoche)
  const clave = await photoCacheKey(`coche:${car.id}`, fotos)
  const prev = car.equipamiento_fotos as (CarPhotoAnalysis & { clave?: string }) | null
  // Lo ya analizado es definitivo (mismas fotos = misma respuesta); solo «Reanalizar fotos» lo vuelve a mirar
  if (!reanalizar && prev?.clave === clave) return { analysis: prev, nuevo: false }
  const { data: hit } = reanalizar ? { data: null } : await client.from(PHOTO_CACHE_TABLE).select("resultado").eq("clave", clave).maybeSingle()
  if (hit?.resultado) return { analysis: { ...(hit.resultado as CarPhotoAnalysis), clave } as CarPhotoAnalysis, nuevo: true }
  const desc = [car.marca, car.modelo, car.version, car.anio].filter(Boolean).join(" ")
  const { result, usage } = await analyzeCarPhotos(ai, fotos, desc)
  const u: PhotoUsage = { ...usage, fotos: true }
  if (!result) return null
  const analysis = { ...result, clave } as CarPhotoAnalysis
  await client.from(PHOTO_CACHE_TABLE).upsert({ clave, resultado: result, coste_usd: result.coste_usd })
  return { analysis, nuevo: true, usage: u }
}

/** Fotos de comparables: caché por anuncio + fotos; lo que falta, en peticiones de 4 anuncios (3 fotos cada uno) */
function comparablePhotoAnalyzer(client: SupabaseClient, ai: Anthropic, opts: PhotoOptions, restanteEur: number, usage: AiUsage[], reanalizar = false) {
  return {
    max: opts.maxComparables,
    maxFotos: opts.maxFotosComparable,
    minConf: opts.confianzaMin,
    minConfCaro: opts.confianzaMinCaro,
    minFotosCaro: opts.minFotosCaro,
    analyze: async (items: { key: string; titulo: string; fotos: string[] }[]) => {
      const out = new Map<string, PhotoExtras>()
      const keyed = await Promise.all(items.map(async it => ({ ...it, clave: await photoCacheKey(`comp:${it.key}`, it.fotos) })))
      // La caché es definitiva; con «Reanalizar fotos» se vuelven a mirar (y se sobrescribe)
      const { data } = reanalizar ? { data: [] as { clave: string; resultado: unknown }[] } : await client.from(PHOTO_CACHE_TABLE).select("clave, resultado").in("clave", keyed.map(k => k.clave))
      const cached = new Map((data ?? []).map(r => [r.clave as string, r.resultado as PhotoExtras]))
      for (const it of keyed) { const c = cached.get(it.clave); if (c) out.set(it.key, c) }
      const todo = keyed.filter(it => !cached.has(it.clave))
      let gastado = 0
      const rows: { clave: string; resultado: unknown; coste_usd: number }[] = []
      for (let i = 0; i < todo.length; i += PHOTO_BATCH) {
        if (gastado >= restanteEur) break // tope del mes
        const batch = todo.slice(i, i + PHOTO_BATCH).map((it, j) => ({ ...it, id: `A${j + 1}` }))
        const { results, usage: u } = await analyzeComparablePhotos(ai, batch.map(b => ({ id: b.id, titulo: b.titulo, fotos: b.fotos })))
        usage.push({ ...u, fotos: true } as PhotoUsage)
        const coste = costUsd(u.model, u.input_tokens, u.output_tokens)
        gastado += coste * USD_TO_EUR
        for (const b of batch) {
          const r = results.get(b.id)
          if (!r) continue
          out.set(b.key, r)
          rows.push({ clave: b.clave, resultado: r, coste_usd: coste / batch.length })
        }
      }
      if (rows.length) {
        const { error } = await client.from(PHOTO_CACHE_TABLE).upsert(rows)
        if (error) console.error(`${PHOTO_CACHE_TABLE}:`, error.message)
      }
      console.log(`[fotos] ${items.length} comparables: ${cached.size} de la caché, ${rows.length} analizados ahora (${gastado.toFixed(4)} €)`)
      return out
    },
  }
}

/** Ajustes de las fotos (interruptor, nº de fotos, tope mensual…) desde la app */
export async function savePhotoSettings(client: SupabaseClient, changes: Record<string, unknown>) {
  const raw = await rawSaleSettings(client)
  const fotos = normalizePhotoOptions({ ...normalizePhotoOptions(raw.fotos), ...changes })
  const { error } = await client.from("company_settings").upsert({ key: SALE_SETTINGS_KEY, value: { ...raw, fotos } }, { onConflict: "key" })
  if (error) throw new Error(error.message)
  return { fotos, gastado_mes_eur: await photoSpendEur(client) }
}
