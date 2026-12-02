// Prueba EN SECO del precio de venta con equipamiento: no escribe nada en la base de datos (solo lee).
//   npx tsx scripts/probar-equipamiento.ts [salida.md] [id1 id2 …]
// Para cada coche: equipamiento del anuncio alemán (AutoScout24 / Kleinanzeigen; mobile.de bloquea → solo las notas),
// comparables de Wallapop y AutoScout24.es (coches.net no, para no gastar sus consultas), fichas de AutoScout24.es para el
// equipamiento, y la venta de hoy SIN y CON equipamiento.
// Necesita NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY y ANTHROPIC_API_KEY en .env.local.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { createClient } from "@supabase/supabase-js"
import { ageInYears, depreciationPercent } from "../lib/import-costs"
import { classifyWithAI, costUsd, makeAnthropic, type AiUsage } from "../lib/spain-prices/ai"
import { normalizeSaleOptions, SALE_SETTINGS_KEY } from "../lib/spain-prices/apply"
import type { Classification } from "../lib/spain-prices/classify"
import {
  combineReadings, equipmentEvidence, EXTRA_BY_ID, EXTRA_IDS, equipmentFromListingHtml, equipmentTarget, readEquipment,
  type EquipmentReading, type ExtraPriceRow,
} from "../lib/spain-prices/equipment"
import { DEFAULT_OPTIONS, estimate } from "../lib/spain-prices/estimate"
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
const DEFAULT_IDS = ["75493215-f19c-4950-bee7-63a6c8b255f5"]

async function main() {
  const [outArg, ...args] = process.argv.slice(2)
  const out = resolve(outArg || "prueba-equipamiento.md")
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const ai = process.env.ANTHROPIC_API_KEY ? makeAnthropic(process.env.ANTHROPIC_API_KEY, 2) : null

  // Ids completos o el principio (8 caracteres)
  const { data: all } = await db.from("coches_claude").select("id")
  const ids = (args.length ? args : DEFAULT_IDS).map(a => all?.find(c => c.id.startsWith(a))?.id).filter(Boolean) as string[]
  const { data: cars } = await db.from("coches_claude").select("*").in("id", ids)
  const { data: setting } = await db.from("company_settings").select("value").eq("key", SALE_SETTINGS_KEY).maybeSingle()
  const opts = normalizeSaleOptions(setting?.value, DEFAULT_OPTIONS)
  const precios = await db.from("extras_precios").select("extra, marca, modelo, precio_nuevo")
  const priceRows = (precios.error ? [] : precios.data) as ExtraPriceRow[]

  const cache = new Map<string, { status: number; text: string }>()
  let last = 0
  const fetchText = async (url: string, headers: Record<string, string> = {}) => {
    if (cache.has(url)) return cache.get(url)!
    const wait = last + 1100 - Date.now()
    if (wait > 0) await sleep(wait)
    last = Date.now()
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "es-ES,es;q=0.9,de;q=0.8", ...headers } })
      const r = { status: res.status, text: await res.text() }
      cache.set(url, r)
      return r
    } catch { return { status: 0, text: "" } }
  }

  // IA: lo que ya está en la caché de la base de datos (solo lectura); lo que falte, a Haiku sin guardarlo
  const usage: AiUsage[] = []
  const memo = new Map<string, { answer: Partial<Classification> | null; model: "haiku" | "sonnet" }>()
  const prefetchAI = async (keys: string[]) => {
    for (let i = 0; i < keys.length; i += 150) {
      const { data } = await db.from("clasificaciones_cache").select("clave, modelo, respuesta").in("clave", keys.slice(i, i + 150))
      for (const row of data ?? []) memo.set(row.clave, { answer: row.respuesta as Partial<Classification> | null, model: "haiku" })
    }
  }
  const classifyAI = ai ? async (key: string, prompt: string) => {
    if (!memo.has(key)) await prefetchAI([key])
    if (memo.has(key)) return memo.get(key)!
    try {
      const r = await classifyWithAI(ai, prompt)
      usage.push(...r.usage)
      const v = { answer: r.answer, model: r.model }
      memo.set(key, v)
      return v
    } catch { return null }
  } : undefined

  const md: string[] = [
    "# Prueba en seco: precio de venta con equipamiento", "",
    `${new Date().toLocaleString("es-ES")} · negociación ${Math.round(opts.negociacion * 100)} % · factor usados ${opts.equipo!.factorUsado} · límite ${Math.round(opts.equipo!.limiteAjuste * 100)} % · sin coches.net · **nada guardado**`, "",
    "| Coche | Venta guardada | Hoy sin equipamiento | **Con equipamiento** | Diferencia | Nivel | Confianza | Ajustes por extra |",
    "|---|---:|---:|---:|---:|:-:|---|---|",
  ]
  const detail: string[] = []
  for (const car of (cars ?? []) as any[]) {
    const name = `${car.marca} ${car.modelo} · ${car.version} (${car.anio}, ${car.km?.toLocaleString("es-ES")} km)`
    console.log(`\n=== ${name}`)

    // Equipamiento del coche alemán: anuncio + notas de Claude
    let fromListing: EquipmentReading | null = null
    let origen = "notas"
    const host = new URL(car.url).hostname
    if (/autoscout24|kleinanzeigen/.test(host)) {
      const page = await fetchText(car.url, { "Accept-Language": "de-DE,de;q=0.9", Accept: "text/html" })
      const input = page.status === 200 ? equipmentFromListingHtml(car.url, page.text) : null
      if (input) { fromListing = readEquipment(input); origen = `${host.replace(/^www\./, "")} (${input.listaCompleta ? "lista completa" : "texto"})` }
      else origen = `${host} no se pudo leer (${page.status}) → solo notas`
    } else origen = `${host} bloquea al servidor → solo notas (con el botón «Copiar para NorDrive» se leería su lista)`
    const fromNotes = car.notas ? readEquipment({ texto: [car.version, car.notas].join("\n") }) : null
    const reading = combineReadings(fromListing, fromNotes)
    const equipo = equipmentTarget({ ...car, equipamiento: { valores: reading.valores } }, priceRows, depreciationPercent, ageInYears)

    const input: CarInput = { ...car, equipo }
    const r = await runPipeline(input, {
      fetchText, classifyAI, prefetchAI, log: m => console.log("  " + m),
      equipmentDetails: { load: async () => new Map(), save: () => { }, max: 8 },
    }, opts)
    const sin = estimate({ ...r.target, equipo: null }, r.comparables, opts)
    const con = r.result
    const eq = con.equipamiento
    const ajustes = eq?.por_extra.filter(e => e.ajuste_total !== 0).map(e => `${EXTRA_BY_ID[e.id].short}: ${e.ajuste_unitario > 0 ? "+" : "−"}${eur(Math.abs(e.ajuste_unitario))} × ${Math.abs(Math.round(e.ajuste_total / (e.ajuste_unitario || 1)))}`).join("; ") || "—"
    const diff = con.precio != null && sin.precio != null ? con.precio - sin.precio : null
    md.push(`| ${car.marca} ${car.modelo} ${car.version} ${car.anio} | ${eur(car.precio_venta_estimado_espana)} | ${eur(sin.precio)} (${sin.n}) | **${eur(con.precio)}** (${con.n}) | ${diff == null ? "—" : `${diff > 0 ? "+" : diff < 0 ? "−" : ""}${eur(Math.abs(diff))}`} | ${eq?.nivel ?? "—"} | ${sin.confianza} → ${con.confianza} | ${ajustes} |`)

    const chip = (v: boolean | null) => (v === true ? "✅" : v === false ? "⬜ no" : "❔")
    detail.push(`## ${name}`, "", `- Anuncio: ${car.url}`, `- Equipamiento leído de: ${origen}`)
    detail.push(`- Coche: ${EXTRA_IDS.map(id => `${EXTRA_BY_ID[id].short} ${chip(reading.valores[id])}${reading.fuente[id] ? ` (${reading.fuente[id]})` : ""}`).join(" · ")}`)
    detail.push(`- Coeficiente de antigüedad ${equipo.coef} · valor de usado de cada extra = precio nuevo × ${equipo.coef} × ${opts.equipo!.factorUsado}`)
    detail.push(`- Sin equipamiento: ${sin.resumen}`, `- **Con equipamiento:** ${con.resumen.replace("\n", "  \n  ")}`)
    if (eq?.excluidos.length) detail.push(`- Fuera por ajuste > ${Math.round(opts.equipo!.limiteAjuste * 100)} %: ${eq.excluidos.map(e => `[${e.anuncio}](${e.url}) ${eur(e.ajuste)} (${e.pct} %)`).join("; ")}`)
    if (r.avisos.length) detail.push(`- Avisos: ${r.avisos.join("; ")}`)
    const used = r.comparables.filter(c => con.decisiones.get(`${c.fuente}:${c.anuncio_id}`)?.usado)
    detail.push("", "| Precio | Ajuste | Ajustado | Peso | Año | Km | Fuente | Equipamiento conocido | Anuncio |", "|---:|---:|---:|---:|---:|---:|---|---|---|")
    for (const c of used.sort((a, b) => a.precio - b.precio)) {
      const d = con.decisiones.get(`${c.fuente}:${c.anuncio_id}`)!
      const ev = new Map(equipmentEvidence([c.titulo, c.version, c.descripcion].filter(Boolean).join("\n")).map(e => [e.id, e.frase]))
      const known = EXTRA_IDS.filter(id => c.equipamiento?.[id] != null).map(id => `${c.equipamiento![id] ? "" : "sin "}${EXTRA_BY_ID[id].short}${ev.has(id) ? ` («${ev.get(id)!.split("|").join("/")}»)` : " (ficha)"}`).join(", ") || "—"
      detail.push(`| ${eur(c.precio)} | ${d.ajuste ? eur(d.ajuste) : "0"} | ${eur(c.precio + (d.ajuste ?? 0))} | ${d.peso} | ${c.anio ?? "—"} | ${c.km?.toLocaleString("es-ES") ?? "—"} | ${c.fuente} | ${known} | [${c.titulo.slice(0, 40).replace(/\|/g, "/")}](${c.url}) |`)
    }
    detail.push("")
    console.log(`  sin: ${eur(sin.precio)} · con: ${eur(con.precio)} · ${eq?.linea ?? ""}`)
  }
  const total = usage.reduce((n, u) => n + costUsd(u.model, u.input_tokens, u.output_tokens, u.batch), 0)
  md.push("", `IA (clasificación de acabados que no estaban en caché): ${usage.length} llamadas ≈ ${total.toFixed(4)} $`, "", ...detail)
  writeFileSync(out, md.join("\n"))
  console.log(`\nInforme: ${out}`)
}

main().catch(e => { console.error(e); process.exit(1) })
