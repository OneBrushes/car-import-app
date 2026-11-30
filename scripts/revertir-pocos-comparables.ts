// Aplica hacia atrás la regla «con menos de 3 comparables no se sustituye el precio de venta»:
// los coches cuyo precio salió de 1–2 comparables vuelven al precio de antes del recálculo y el de los comparables queda como
// propuesta para revisar (revisar_precio). Se apunta en precio_venta_historial.
//   npx tsx scripts/revertir-pocos-comparables.ts            → simulación (no cambia nada)
//   npx tsx scripts/revertir-pocos-comparables.ts --aplicar  → lo guarda
import { existsSync, readFileSync } from "node:fs"
import { createClient } from "@supabase/supabase-js"
import { computeClaudeCar, type ClaudeCarFields } from "../lib/claude-cars"
import { IMPORT_COSTS_SETTING_KEY, normalizeImportCostSettings } from "../lib/import-costs"
import { beforeRecalc, type HistoryRow } from "../lib/claude-car-summary"
import { MIN_COMPARABLES_TO_APPLY } from "../lib/spain-prices/apply"

for (const f of [".env.local", ".env"]) {
  if (!existsSync(f)) continue
  for (const line of readFileSync(f, "utf8").replace(/^﻿/, "").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]
  }
}
const APLICAR = process.argv.includes("--aplicar")
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
const eur = (n: number | null | undefined) => (n == null ? "—" : `${Math.round(n).toLocaleString("es-ES")} €`)

async function main() {
  const { data: cars, error } = await db.from("coches_claude").select("*").eq("precio_venta_fuente", "comparables").lt("n_comparables", MIN_COMPARABLES_TO_APPLY)
  if (error) throw error
  const { data: hist } = await db.from("precio_venta_historial").select("coche_id, created_at, precio_anterior, beneficio_anterior, fuente_anterior, fuente_nueva, aplicado").limit(20000)
  const before = beforeRecalc((hist ?? []) as HistoryRow[])
  const { data: s } = await db.from("company_settings").select("value").eq("key", IMPORT_COSTS_SETTING_KEY).maybeSingle()
  const settings = normalizeImportCostSettings(s?.value)
  let hechos = 0, sinAntes = 0
  for (const car of cars ?? []) {
    const b = before.get(car.id)
    const name = [car.marca, car.modelo, car.version].filter(Boolean).join(" ")
    if (!b?.precio) { sinAntes++; console.log(`? ${name}: no hay precio de antes del recálculo; se deja ${eur(car.precio_venta_estimado_espana)} y se marca para revisar`) }
    const precio = b?.precio ?? car.precio_venta_estimado_espana
    const calc = computeClaudeCar({ ...(car as ClaudeCarFields), precio_venta_estimado_espana: precio }, settings)
    console.log(`${APLICAR ? "✓" : "·"} ${name} (${car.n_comparables} comparable/s): ${eur(car.precio_venta_estimado_espana)} → ${eur(precio)} · beneficio ${eur(car.beneficio)} → ${eur(calc.beneficio)} · propuesta ${eur(car.precio_venta_estimado_espana)}`)
    if (!APLICAR) continue
    const now = new Date().toISOString()
    const upd = await db.from("coches_claude").update({
      ...calc, precio_venta_estimado_espana: precio, precio_venta_fuente: b?.precio ? "claude" : "comparables",
      precio_venta_propuesto: car.precio_venta_estimado_espana, beneficio_propuesto: car.beneficio, revisar_precio: true, updated_at: now,
    }).eq("id", car.id)
    if (upd.error) { console.log(`  ✗ ${upd.error.message}`); continue }
    await db.from("precio_venta_historial").insert({
      coche_id: car.id, origen: "app", precio_anterior: car.precio_venta_estimado_espana, fuente_anterior: "comparables",
      precio_nuevo: precio, fuente_nueva: b?.precio ? "claude" : "comparables", aplicado: true,
      beneficio_anterior: car.beneficio, beneficio_nuevo: calc.beneficio, confianza: car.confianza_precio, n_comparables: car.n_comparables,
      resumen: `Regla de 3 comparables: solo ${car.n_comparables}; vuelve al precio anterior y el de los comparables queda como propuesta`,
    })
    hechos++
  }
  console.log(`\n${cars?.length ?? 0} coche(s) con menos de ${MIN_COMPARABLES_TO_APPLY} comparables${APLICAR ? ` · ${hechos} actualizados` : " · SIMULACIÓN (añade --aplicar para guardarlo)"}${sinAntes ? ` · ${sinAntes} sin precio anterior` : ""}`)
}
main().catch(e => { console.error(e); process.exit(1) })
