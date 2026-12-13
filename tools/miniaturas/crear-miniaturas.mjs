// Crea la miniatura (~400 px, WebP) de la foto principal de cada coche de «Guardados por Claude» que aún no la tenga.
// Una sola vez para los coches que ya había (los nuevos la traen del portal al copiar las fotos, o la crea la app).
//   node tools/miniaturas/crear-miniaturas.mjs            → crea las que faltan
//   node tools/miniaturas/crear-miniaturas.mjs --simular  → solo cuenta
// Lee NEXT_PUBLIC_SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY de .env.local (no los enseña). Necesita sharp (ya está en node_modules).
// Misma regla de nombres que lib/image-size.ts (miniPhotoUrl): <coche>/<hash>-1600x1200.jpg → <coche>/<hash>-mini.webp
import fs from "node:fs"
import sharp from "sharp"

const MINI_WIDTH = 400
const PARALELO = 6
const simular = process.argv.includes("--simular")
const env = Object.fromEntries(fs.readFileSync(".env.local", "utf8").split(/\r?\n/).filter(l => l.includes("=")).map(l => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")] }))
const BASE = env.NEXT_PUBLIC_SUPABASE_URL, KEY = env.SUPABASE_SERVICE_ROLE_KEY
if (!BASE || !KEY) { console.error("Faltan NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en .env.local"); process.exit(1) }
const auth = { apikey: KEY, Authorization: `Bearer ${KEY}` }

const STORED_PHOTO = /^(.*\/storage\/v1\/object\/public\/coches-claude\/[0-9a-f-]{36}\/)([A-Za-z0-9_.-]+?)(?:-\d{2,5}x\d{2,5})?\.[a-z0-9]+(?:\?.*)?$/i
const miniUrl = url => { const m = STORED_PHOTO.exec(url ?? ""); return m ? `${m[1]}${m[2].replace(/-mini$/, "")}-mini.webp` : null }
const pathOf = url => url.split("/storage/v1/object/public/coches-claude/")[1]

const res = await fetch(`${BASE}/rest/v1/coches_claude?select=id,foto_url&foto_url=not.is.null`, { headers: auth })
const cars = (await res.json()).filter(c => miniUrl(c.foto_url))
console.log(`${cars.length} coches con la foto principal en Storage`)

let creadas = 0, yaEstaban = 0, fallos = 0, bajado = 0, subido = 0
async function one(car) {
  const mini = miniUrl(car.foto_url)
  try {
    const head = await fetch(mini, { method: "HEAD" })
    if (head.ok) { yaEstaban++; return }
    if (simular) { creadas++; return }
    const r = await fetch(car.foto_url)
    if (!r.ok) throw new Error(`HTTP ${r.status} al bajar la foto`)
    const big = Buffer.from(await r.arrayBuffer())
    bajado += big.length
    const small = await sharp(big).rotate().resize({ width: MINI_WIDTH, withoutEnlargement: true }).webp({ quality: 72 }).toBuffer()
    const up = await fetch(`${BASE}/storage/v1/object/coches-claude/${pathOf(mini)}`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "image/webp", "x-upsert": "true", "cache-control": "max-age=31536000" },
      body: small,
    })
    if (!up.ok) throw new Error(`subida: HTTP ${up.status} ${(await up.text()).slice(0, 120)}`)
    subido += small.length
    creadas++
  } catch (e) {
    fallos++
    console.warn(`  ✗ ${car.id}: ${e.message}`)
  }
}
for (let i = 0; i < cars.length; i += PARALELO) {
  await Promise.all(cars.slice(i, i + PARALELO).map(one))
  if ((i / PARALELO) % 20 === 0) console.log(`  ${Math.min(i + PARALELO, cars.length)}/${cars.length}…`)
}
console.log(`${simular ? "Faltan" : "Creadas"}: ${creadas} · ya estaban: ${yaEstaban} · fallos: ${fallos}`)
if (!simular) console.log(`Bajado ${(bajado / 1e6).toFixed(1)} MB · subido ${(subido / 1e6).toFixed(1)} MB (media ${(subido / Math.max(1, creadas) / 1024).toFixed(0)} KB por miniatura)`)
