// Prueba del recálculo de venta en España con coches reales, SIN guardar nada.
//   npx tsx scripts/probar-venta-espana.ts [salida.md] [id1 id2 …]
// Sin ids, elige 3 coches de prueba: Mercedes C 220 d familiar, C 220 d berlina y Audi Q3 Sportback S line.
// Necesita NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY y ANTHROPIC_API_KEY en .env.local.
import { readFileSync, existsSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import Anthropic from "@anthropic-ai/sdk"
import { createClient } from "@supabase/supabase-js"
import { classifyWithAI, costUsd, type AiUsage } from "../lib/spain-prices/ai"
import { BODY_LABELS, type Classification } from "../lib/spain-prices/classify"
import { runPipeline, type CarInput } from "../lib/spain-prices/pipeline"

for (const f of [".env.local", ".env"]) {
  if (!existsSync(f)) continue
  for (const line of readFileSync(f, "utf8").replace(/^﻿/, "").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]
  }
}

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const eur = (n: number | null | undefined) => (n == null ? "—" : `${Math.round(n).toLocaleString("es-ES", { useGrouping: true })} €`)

async function main() {
  const [outArg, ...ids] = process.argv.slice(2)
  const out = resolve(outArg || "venta-espana-prueba.md")
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const ai = process.env.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY }) : null

  const fields = "id, marca, modelo, version, anio, km, potencia_cv, combustible, precio_alemania, precio_venta_estimado_espana, coste_total_espana, beneficio, url"
  let cars: any[] = []
  if (ids.length) {
    cars = (await db.from("coches_claude").select(fields).in("id", ids)).data ?? []
  } else {
    const pick = async (filter: (q: any) => any) => ((await filter(db.from("coches_claude").select(fields).in("estado", ["nuevo", "interesante", "contactado"])).limit(1)).data ?? [])[0]
    cars = [
      await pick(q => q.ilike("version", "%C 220 d Estate%AMG Line%")),
      await pick(q => q.ilike("version", "C 220 d %").not("version", "ilike", "%Estate%")),
      await pick(q => q.ilike("version", "%Q3 Sportback%S line%")),
    ].filter(Boolean)
  }

  // Peticiones: ~1 por segundo y caché en memoria (no se repite la misma URL)
  const cache = new Map<string, { status: number; text: string }>()
  let last = 0
  const fetchText = async (url: string, headers: Record<string, string> = {}) => {
    if (cache.has(url)) return cache.get(url)!
    const wait = last + 1100 - Date.now()
    if (wait > 0) await sleep(wait)
    last = Date.now()
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "es-ES,es;q=0.9", ...headers } })
      const r = { status: res.status, text: await res.text() }
      cache.set(url, r)
      return r
    } catch { return { status: 0, text: "" } }
  }

  const usage: AiUsage[] = []
  const aiCache = new Map<string, { answer: Partial<Classification> | null; model: "haiku" | "sonnet" } | null>()
  const classifyAI = ai ? async (key: string, prompt: string) => {
    if (aiCache.has(key)) return aiCache.get(key)!
    try {
      const r = await classifyWithAI(ai, prompt)
      usage.push(...r.usage)
      aiCache.set(key, { answer: r.answer, model: r.model })
      return { answer: r.answer, model: r.model }
    } catch (e) { console.error("IA:", e instanceof Error ? e.message : e); return null }
  } : undefined

  const md: string[] = [`# Prueba: precio de venta en España con comparables`, ``, `Fecha: ${new Date().toLocaleString("es-ES")} · descuento de negociación 5 % · anuncios de más de 60 días pesan la mitad`, ``]
  for (const car of cars as (CarInput & Record<string, any>)[]) {
    console.log(`\n=== ${car.marca} ${car.modelo} · ${car.version}`)
    const r = await runPipeline(car, { fetchText, classifyAI, log: m => console.log("  " + m) })
    const { result, target } = r
    const used = r.comparables.filter(c => result.decisiones.get(`${c.fuente}:${c.anuncio_id}`)?.usado)
    const rejected = r.comparables.filter(c => !result.decisiones.get(`${c.fuente}:${c.anuncio_id}`)?.usado)
    console.log(`  → ${result.resumen}`)

    md.push(`## ${car.marca} ${car.modelo} · ${car.version}`, ``)
    md.push(`- Coche: ${car.anio} · ${car.km?.toLocaleString("es-ES")} km · ${car.potencia_cv ?? "?"} CV · [anuncio alemán](${car.url})`)
    md.push(`- Clasificado como: **${target.carroceria ? BODY_LABELS[target.carroceria] : "¿?"}**, acabado **${target.acabado}** (${target.clasificacion})`)
    md.push(`- Precio de venta actual (el que puso Claude): **${eur(car.precio_venta_estimado_espana)}**`)
    md.push(`- **Nuevo: ${eur(result.precio)}** (pedido ${eur(result.precio_pedido)} − 5 %) · confianza **${result.confianza}** · ${result.n} comparables · nivel ${result.nivel}`)
    md.push(`- p25 ${eur(result.p25)} · mediana ${eur(result.mediana)} · p75 ${eur(result.p75)} · días publicados (mediana) ${result.dias_mediana ?? "—"} · €/km ${result.euros_km?.toFixed(3) ?? "—"} · facilidad ${result.facilidad_venta ?? "—"}`)
    md.push(`- Peticiones a portales: ${r.peticiones}${r.avisos.length ? ` · avisos: ${r.avisos.join("; ")}` : ""}`, ``)
    md.push(`### Comparables usados (${used.length})`, ``, `| Precio | Año | Km | CV | Carrocería | Acabado | Días | Peso | Fuente | Anuncio |`, `|---:|---:|---:|---:|---|---|---:|---:|---|---|`)
    for (const c of used.sort((a, b) => a.precio - b.precio)) {
      const d = result.decisiones.get(`${c.fuente}:${c.anuncio_id}`)!
      md.push(`| ${eur(c.precio)} | ${c.anio ?? "—"} | ${c.km?.toLocaleString("es-ES") ?? "—"} | ${c.cv ?? "—"} | ${c.carroceria ? BODY_LABELS[c.carroceria] : "—"} | ${c.acabado ?? "—"}${c.clasificacion_fuente !== "reglas" ? ` (${c.clasificacion_fuente})` : ""} | ${c.dias_publicado ?? "—"} | ${d.peso} | ${c.fuente} | [${c.titulo.slice(0, 50).replace(/\|/g, "/")}](${c.url}) |`)
    }
    const near = rejected.filter(c => c.carroceria === target.carroceria).slice(0, 12)
    if (near.length) {
      md.push(``, `<details><summary>Descartados de la misma carrocería (${near.length} de ${rejected.length} descartados)</summary>`, ``, `| Precio | Año | Km | CV | Acabado | Motivo | Anuncio |`, `|---:|---:|---:|---:|---|---|---|`)
      for (const c of near) md.push(`| ${eur(c.precio)} | ${c.anio ?? "—"} | ${c.km?.toLocaleString("es-ES") ?? "—"} | ${c.cv ?? "—"} | ${c.acabado ?? "—"} | ${result.decisiones.get(`${c.fuente}:${c.anuncio_id}`)?.motivo ?? ""} | [${c.titulo.slice(0, 45).replace(/\|/g, "/")}](${c.url}) |`)
      md.push(``, `</details>`)
    }
    md.push(``)
  }
  const byModel = (m: string) => usage.filter(u => u.model === m)
  const total = usage.reduce((n, u) => n + costUsd(u.model, u.input_tokens, u.output_tokens, u.batch), 0)
  md.push(`## Gasto de IA en la prueba`, ``, `- Haiku: ${byModel("claude-haiku-5-5").length} llamadas · Sonnet: ${byModel("claude-sonnet-5-5").length} llamadas · total ≈ ${total.toFixed(4)} $`)
  writeFileSync(out, md.join("\n"))
  console.log(`\nInforme: ${out}\nIA: ${usage.length} llamadas ≈ ${total.toFixed(4)} $`)
}

main().catch(e => { console.error(e); process.exit(1) })
