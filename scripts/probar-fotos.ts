// Prueba del análisis de fotos con IA, SIN guardar nada: fotos del coche alemán y de sus comparables.
//   npx tsx scripts/probar-fotos.ts <id del coche (o sus 8 primeros caracteres)>
// Paga la IA (Haiku, céntimos) pero no escribe en la base de datos. Necesita .env.local (Supabase y ANTHROPIC_API_KEY).
import { existsSync, readFileSync } from "node:fs"
import { createClient } from "@supabase/supabase-js"
import { ageInYears, depreciationPercent } from "../lib/import-costs"
import { costUsd, makeAnthropic, type AiUsage } from "../lib/spain-prices/ai"
import { normalizeSaleOptions, SALE_SETTINGS_KEY } from "../lib/spain-prices/apply"
import type { Classification } from "../lib/spain-prices/classify"
import { equipmentTarget, mergeEquipment, photoRule, withPhotos, type ExtraPriceRow, type StoredEquipment } from "../lib/spain-prices/equipment"
import { DEFAULT_OPTIONS, estimate } from "../lib/spain-prices/estimate"
import { analyzeCarPhotos, analyzeComparablePhotos, applyPhotosToCar, photoSummary, pickPhotos, USD_TO_EUR, type PhotoExtras } from "../lib/spain-prices/photos-ai"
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

async function main() {
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const ai = makeAnthropic(process.env.ANTHROPIC_API_KEY!, 2)
  const { data: all } = await db.from("coches_claude").select("id")
  const id = all?.find(c => c.id.startsWith(process.argv[2] ?? "75493215"))?.id
  const { data: car } = await db.from("coches_claude").select("*").eq("id", id!).single()
  const { data: setting } = await db.from("company_settings").select("value").eq("key", SALE_SETTINGS_KEY).maybeSingle()
  const opts = normalizeSaleOptions(setting?.value, DEFAULT_OPTIONS)
  const priceRows = ((await db.from("extras_precios").select("extra, marca, modelo, precio_nuevo")).data ?? []) as ExtraPriceRow[]
  const usage: AiUsage[] = []

  // 1) Coche alemán: 6 fotos
  const fotos = pickPhotos(car.fotos ?? [], 6)
  console.log(`\n=== ${car.marca} ${car.modelo} ${car.version} · ${fotos.length} de ${car.fotos?.length ?? 0} fotos`)
  const t0 = Date.now()
  const { result, usage: u } = await analyzeCarPhotos(ai, fotos, `${car.marca} ${car.modelo} ${car.version} ${car.anio}`)
  usage.push(u)
  if (!result) throw new Error("La IA no ha devuelto un JSON válido")
  console.log(`  ${((Date.now() - t0) / 1000).toFixed(1)} s · ${u.input_tokens} tokens de entrada, ${u.output_tokens} de salida`)
  console.log("  " + photoSummary(result, photoRule()))
  for (const [k, v] of Object.entries(result.extras)) if (v?.valor != null) console.log(`    ${k}: ${v.valor ? "sí" : "no"} (${v.confianza}, ${v.fotos ?? "?"} fotos)`)
  const stored = car.equipamiento as StoredEquipment | null
  const avisos = applyPhotosToCar(mergeEquipment(stored?.valores, null), stored?.fuente ?? {}, result.extras, photoRule()).avisos
  if (avisos.length) console.log("  Avisos:\n    " + avisos.join("\n    "))

  // 2) Comparables: pipeline con el análisis de fotos (caché en memoria: la 2.ª vez no se paga)
  const cache = new Map<string, { status: number; text: string }>()
  let last = 0
  const fetchText = async (url: string, headers: Record<string, string> = {}) => {
    if (cache.has(url)) return cache.get(url)!
    const wait = last + 1100 - Date.now(); if (wait > 0) await sleep(wait); last = Date.now()
    try { const res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "es-ES", ...headers } }); const r = { status: res.status, text: await res.text() }; cache.set(url, r); return r } catch { return { status: 0, text: "" } }
  }
  const memo = new Map<string, { answer: Partial<Classification> | null; model: "haiku" | "sonnet" }>()
  const prefetchAI = async (keys: string[]) => {
    for (let i = 0; i < keys.length; i += 150) {
      const { data } = await db.from("clasificaciones_cache").select("clave, respuesta").in("clave", keys.slice(i, i + 150))
      for (const row of data ?? []) memo.set(row.clave, { answer: row.respuesta as Partial<Classification> | null, model: "haiku" })
    }
  }
  const photoCache = new Map<string, PhotoExtras>()
  let pagadas = 0
  const photoAnalysis = {
    max: 8, maxFotos: 3, minConf: 0.8,
    analyze: async (items: { key: string; titulo: string; fotos: string[] }[]) => {
      const out = new Map<string, PhotoExtras>()
      const todo = items.filter(it => { const c = photoCache.get(it.key + it.fotos.join()); if (c) out.set(it.key, c); return !c })
      for (let i = 0; i < todo.length; i += 4) {
        const batch = todo.slice(i, i + 4).map((it, j) => ({ ...it, id: `A${j + 1}` }))
        const r = await analyzeComparablePhotos(ai, batch)
        usage.push(r.usage); pagadas++
        for (const b of batch) { const x = r.results.get(b.id); if (x) { out.set(b.key, x); photoCache.set(b.key + b.fotos.join(), x) } }
      }
      return out
    },
  }
  const equipo = equipmentTarget({ ...car, equipamiento: { ...(stored ?? { valores: {} }), valores: withPhotos(stored?.valores, result.extras, photoRule(undefined, equipmentTarget({ ...car, equipamiento: stored }, priceRows, depreciationPercent, ageInYears).precios)) } }, priceRows, depreciationPercent, ageInYears)
  const deps = { fetchText, classifyAI: async (k: string) => memo.get(k) ?? null, prefetchAI, equipmentDetails: { load: async () => new Map(), save: () => { }, max: 5 }, photoAnalysis, log: (m: string) => console.log("  " + m) }
  const sinFotos = await runPipeline({ ...car, equipo }, { ...deps, photoAnalysis: undefined }, opts)
  const conFotos = await runPipeline({ ...car, equipo }, deps, opts)
  console.log(`\n  Sin fotos: ${eur(sinFotos.result.precio)} · ${sinFotos.result.equipamiento?.linea}`)
  console.log(`  Con fotos: ${eur(conFotos.result.precio)} · ${conFotos.result.equipamiento?.linea}`)
  if (conFotos.avisos.length) console.log("  Avisos: " + conFotos.avisos.join("; "))
  const antes = pagadas
  await runPipeline({ ...car, equipo }, deps, opts)
  console.log(`\n  Recalcular otra vez: ${pagadas - antes} peticiones de fotos nuevas (todo de la caché)`)
  const total = usage.reduce((n, x) => n + costUsd(x.model, x.input_tokens, x.output_tokens), 0)
  console.log(`  Coste total de la prueba: ${usage.length} peticiones · ${(total * USD_TO_EUR).toFixed(4)} € (${total.toFixed(4)} $) · solo el coche: ${(result.coste_usd * USD_TO_EUR).toFixed(4)} €`)
  void estimate
}

main().catch(e => { console.error(e); process.exit(1) })
