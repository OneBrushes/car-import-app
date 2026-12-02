// Prueba del análisis de fotos con IA, SIN tocar la base de datos (solo la lee): fotos del coche alemán y de sus comparables.
//   npx tsx scripts/probar-fotos.ts <id del coche (o sus 8 primeros caracteres)> [caché.json]
// Con el archivo de caché funciona como el Worker: lo ya analizado (fotos, clasificaciones, páginas de los portales) es
// definitivo y no se vuelve a pedir ni a pagar; dos pasadas seguidas dan lo mismo. Sin archivo, todo se pide de nuevo.
// Paga la IA (Haiku, céntimos) solo por lo que no esté en la caché. Necesita .env.local (Supabase y ANTHROPIC_API_KEY).
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { createClient } from "@supabase/supabase-js"
import { ageInYears, depreciationPercent } from "../lib/import-costs"
import { classifyWithAI, costUsd, makeAnthropic, type AiUsage } from "../lib/spain-prices/ai"
import { normalizeSaleOptions, SALE_SETTINGS_KEY } from "../lib/spain-prices/apply"
import type { Classification } from "../lib/spain-prices/classify"
import { equipmentTarget, mergeEquipment, photoRule, withPhotos, type ExtraPriceRow, type StoredEquipment } from "../lib/spain-prices/equipment"
import { DEFAULT_OPTIONS } from "../lib/spain-prices/estimate"
import {
  analyzeCarPhotos, analyzeComparablePhotos, applyPhotosToCar, photoCacheKey, photoSummary, pickPhotos, USD_TO_EUR,
  type CarPhotoAnalysis, type PhotoExtras,
} from "../lib/spain-prices/photos-ai"
import { runPipeline } from "../lib/spain-prices/pipeline"

for (const f of [".env.local", ".env"]) {
  if (!existsSync(f)) continue
  for (const line of readFileSync(f, "utf8").replace(/^﻿/, "").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]
  }
}
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const eur = (n: number | null | undefined) => (n == null ? "—" : `${Math.round(n).toLocaleString("es-ES")} €`)

interface FileCache {
  pages: Record<string, { status: number; text: string }>
  ai: Record<string, { answer: Partial<Classification> | null; model: "haiku" | "sonnet" }>
  fotos: Record<string, unknown>
}

async function main() {
  const [idArg, cacheFile] = process.argv.slice(2)
  const cache: FileCache = cacheFile && existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) : { pages: {}, ai: {}, fotos: {} }
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const ai = makeAnthropic(process.env.ANTHROPIC_API_KEY!, 2)
  const { data: all } = await db.from("coches_claude").select("id")
  const id = all?.find(c => c.id.startsWith(idArg ?? "75493215"))?.id
  const { data: car } = await db.from("coches_claude").select("*").eq("id", id!).single()
  const { data: setting } = await db.from("company_settings").select("value").eq("key", SALE_SETTINGS_KEY).maybeSingle()
  const opts = normalizeSaleOptions(setting?.value, DEFAULT_OPTIONS)
  const priceRows = ((await db.from("extras_precios").select("extra, marca, modelo, precio_nuevo")).data ?? []) as ExtraPriceRow[]
  const usage: AiUsage[] = []
  let pagadas = 0

  // 1) Coche alemán: 6 fotos (de la caché si ya se analizaron)
  const fotos = pickPhotos(car.fotos ?? [], 6)
  const clave = await photoCacheKey(`coche:${car.id}`, fotos)
  let result = cache.fotos[clave] as CarPhotoAnalysis | undefined
  console.log(`\n=== ${car.marca} ${car.modelo} ${car.version} · ${fotos.length} de ${car.fotos?.length ?? 0} fotos · ${result ? "de la caché" : "analizando"}`)
  if (!result) {
    const r = await analyzeCarPhotos(ai, fotos, `${car.marca} ${car.modelo} ${car.version} ${car.anio}`)
    usage.push(r.usage); pagadas++
    if (!r.result) throw new Error("La IA no ha devuelto un JSON válido")
    result = cache.fotos[clave] = r.result
  }
  const stored = car.equipamiento as StoredEquipment | null
  const precios = equipmentTarget({ ...car, equipamiento: stored }, priceRows, depreciationPercent, ageInYears).precios
  const rule = photoRule(undefined, precios)
  console.log("  " + photoSummary(result, rule))
  const avisos = applyPhotosToCar(mergeEquipment(stored?.valores, null), stored?.fuente ?? {}, result.extras, rule).avisos
  if (avisos.length) console.log("  Avisos:\n    " + avisos.join("\n    "))

  // 2) Comparables: páginas, clasificaciones y fotos con la misma caché
  let last = 0
  const fetchText = async (url: string, headers: Record<string, string> = {}) => {
    if (cache.pages[url]) return cache.pages[url]
    const wait = last + 1100 - Date.now(); if (wait > 0) await sleep(wait); last = Date.now()
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "es-ES", ...headers } })
      const r = { status: res.status, text: await res.text() }
      if (r.status === 200) cache.pages[url] = r
      return r
    } catch { return { status: 0, text: "" } }
  }
  const prefetchAI = async (keys: string[]) => {
    const missing = keys.filter(k => !cache.ai[k])
    for (let i = 0; i < missing.length; i += 150) {
      const { data } = await db.from("clasificaciones_cache").select("clave, respuesta").in("clave", missing.slice(i, i + 150))
      for (const row of data ?? []) cache.ai[row.clave] = { answer: row.respuesta as Partial<Classification> | null, model: "haiku" }
    }
  }
  const classifyAI = async (key: string, prompt: string) => {
    if (cache.ai[key]) return cache.ai[key]
    try { const r = await classifyWithAI(ai, prompt); usage.push(...r.usage); return (cache.ai[key] = { answer: r.answer, model: r.model }) } catch { return null }
  }
  const photoAnalysis = {
    max: 8, maxFotos: 3, minConf: 0.8, minConfCaro: 0.85, minFotosCaro: 2,
    analyze: async (items: { key: string; titulo: string; fotos: string[] }[]) => {
      const out = new Map<string, PhotoExtras>()
      const keyed = await Promise.all(items.map(async it => ({ ...it, clave: await photoCacheKey(`comp:${it.key}`, it.fotos) })))
      const todo = keyed.filter(it => { const c = cache.fotos[it.clave] as PhotoExtras | undefined; if (c) out.set(it.key, c); return !c })
      for (let i = 0; i < todo.length; i += 4) {
        const batch = todo.slice(i, i + 4).map((it, j) => ({ ...it, id: `A${j + 1}` }))
        const r = await analyzeComparablePhotos(ai, batch)
        usage.push(r.usage); pagadas++
        for (const b of batch) { const x = r.results.get(b.id); if (x) { out.set(b.key, x); cache.fotos[b.clave] = x } }
      }
      return out
    },
  }
  const equipo = equipmentTarget({ ...car, equipamiento: { ...(stored ?? { valores: {} }), valores: withPhotos(stored?.valores, result.extras, rule) } }, priceRows, depreciationPercent, ageInYears)
  const deps = { fetchText, classifyAI, prefetchAI, equipmentDetails: { load: async () => new Map(), save: () => { }, max: 5 }, photoAnalysis, log: (m: string) => console.log("  " + m) }
  const r = await runPipeline({ ...car, equipo }, deps, opts)
  console.log(`\n  VENTA: ${eur(r.result.precio)} (confianza ${r.result.confianza}, ${r.result.n} comparables)`)
  console.log(`  ${r.result.equipamiento?.linea}`)
  if (r.avisos.length) console.log("  Avisos: " + r.avisos.join("; "))
  const total = usage.reduce((n, x) => n + costUsd(x.model, x.input_tokens, x.output_tokens), 0)
  console.log(`  Peticiones de fotos pagadas en esta pasada: ${pagadas} · IA en total ${(total * USD_TO_EUR).toFixed(4)} €`)
  if (cacheFile) writeFileSync(cacheFile, JSON.stringify(cache))
}

main().catch(e => { console.error(e); process.exit(1) })
