// Comprime las fotos de Supabase Storage para que ocupen menos (en tu PC: el servidor gratuito no puede recomprimir imágenes).
//   npx tsx scripts/comprimir-fotos.ts                → comprime lo que falte en «coches-claude» y «blog»
//   npx tsx scripts/comprimir-fotos.ts --simular      → solo calcula cuánto se ahorraría (no sube nada)
//   npx tsx scripts/comprimir-fotos.ts --max 50       → como mucho 50 fotos (pruebas)
//   npx tsx scripts/comprimir-fotos.ts --bucket blog  → solo ese bucket
// Cada foto: lado mayor ≤ 1.600 px y WebP calidad 78. Se sube en la MISMA ruta (las URLs no cambian; el navegador ve
// image/webp). Solo se sustituye si ocupa al menos un 15 % menos. Las ya hechas se apuntan en scripts/.comprimidas.json
// (no se suben a git) para no repetirlas: la tarea diaria del PC solo trabaja con las nuevas.
// Necesita NEXT_PUBLIC_SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY en .env.local.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import sharp from "sharp"
import { createClient } from "@supabase/supabase-js"

for (const f of [".env.local", ".env"]) {
  if (!existsSync(f)) continue
  for (const line of readFileSync(f, "utf8").replace(/^﻿/, "").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]
  }
}

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined }
const SIMULAR = process.argv.includes("--simular")
const MAX = Number(arg("--max") ?? Infinity)
const BUCKETS = arg("--bucket") ? [arg("--bucket")!] : ["coches-claude", "blog"]
const MAX_SIDE = 1600
const QUALITY = 78
const MIN_SAVING = 0.15
const PARALLEL = 4
const STATE = resolve("scripts/.comprimidas.json")

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
const state: Record<string, number> = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {}
const saveState = () => { if (!SIMULAR) writeFileSync(STATE, JSON.stringify(state)) }
const mb = (b: number) => `${(b / 1048576).toFixed(1)} MB`

interface Obj { bucket: string; path: string; size: number; type: string }

async function listAll(bucket: string, prefix = "", depth = 0): Promise<Obj[]> {
  const out: Obj[] = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.storage.from(bucket).list(prefix, { limit: 1000, offset })
    if (error) throw new Error(`${bucket}/${prefix}: ${error.message}`)
    for (const it of data ?? []) {
      const path = prefix ? `${prefix}/${it.name}` : it.name
      if (!it.id || !it.metadata) { if (depth < 3) out.push(...await listAll(bucket, path, depth + 1)); continue }
      out.push({ bucket, path, size: Number(it.metadata.size ?? 0), type: String(it.metadata.mimetype ?? "") })
    }
    if ((data?.length ?? 0) < 1000) break
  }
  return out
}

async function main() {
  const t0 = Date.now()
  let all: Obj[] = []
  for (const b of BUCKETS) all.push(...await listAll(b))
  // Solo imágenes rasterizadas (no SVG ni GIF animados) que no estén ya comprimidas con este mismo tamaño
  const todo = all.filter(o => /^image\/(jpeg|png|webp)$/.test(o.type) && state[`${o.bucket}/${o.path}`] !== o.size).slice(0, MAX)
  console.log(`${all.length} archivos en ${BUCKETS.join(", ")} (${mb(all.reduce((n, o) => n + o.size, 0))}); ${todo.length} por comprimir${SIMULAR ? " · SIMULACIÓN" : ""}`)

  let antes = 0, despues = 0, cambiadas = 0, sinCambio = 0, errores = 0, i = 0
  const worker = async () => {
    while (i < todo.length) {
      const o = todo[i++]
      const key = `${o.bucket}/${o.path}`
      try {
        const { data, error } = await db.storage.from(o.bucket).download(o.path)
        if (error || !data) throw new Error(error?.message ?? "sin datos")
        const input = Buffer.from(await data.arrayBuffer())
        const output = await sharp(input, { failOn: "none" }).rotate()
          .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
          .webp({ quality: QUALITY, effort: 5 }).toBuffer()
        if (output.length > input.length * (1 - MIN_SAVING)) {
          sinCambio++
          state[key] = o.size // ya está bien: no se vuelve a mirar
          continue
        }
        antes += input.length; despues += output.length; cambiadas++
        if (!SIMULAR) {
          const up = await db.storage.from(o.bucket).upload(o.path, output, { upsert: true, contentType: "image/webp", cacheControl: "31536000" })
          if (up.error) throw new Error(up.error.message)
          state[key] = output.length
        }
        if (cambiadas % 50 === 0) { saveState(); console.log(`  … ${cambiadas} comprimidas, ${mb(antes - despues)} ahorrados`) }
      } catch (e) {
        errores++
        console.log(`  ✗ ${key}: ${e instanceof Error ? e.message : e}`)
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker))
  saveState()
  console.log(`Fin en ${Math.round((Date.now() - t0) / 1000)} s: ${cambiadas} comprimidas (${mb(antes)} → ${mb(despues)}, ahorro ${mb(antes - despues)}${antes ? `, −${Math.round((1 - despues / antes) * 100)} %` : ""}) · ${sinCambio} ya estaban bien · ${errores} errores${SIMULAR ? " · SIMULACIÓN: no se ha subido nada" : ""}`)
}

main().catch(e => { console.error(e); process.exit(1) })
