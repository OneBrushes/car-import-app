// Prueba de punta a punta de la «Revisión del coche» en un móvil de 390 px (modo demo, sin cuenta ni Supabase):
// crear revisión → marcar los 185 puntos → fotos → sin conexión (y recargar la página sin red) → sincronizar →
// km y espesómetro → veredicto → copiar resumen → PDF → aviso sin caché → versión nueva del service worker.
//
// Uso: npm run build && node scripts/revision-e2e.mjs [carpeta-capturas]
// Sirve la carpeta out/ en 127.0.0.1 (no "localhost": así se registra el service worker como en producción).
import { chromium } from "@playwright/test"
import http from "node:http"
import fs from "node:fs"
import path from "node:path"

const OUT = path.resolve("out")
const SHOTS = path.resolve(process.argv[2] || "screenshots/revision")
fs.mkdirSync(SHOTS, { recursive: true })
const DEMO_CLAUDE_ID = "00000000-0000-4000-8000-000000000c01"

// --- Servidor estático (como GitHub Pages: /revision → revision.html) --------------------------------------------------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json", ".txt": "text/plain" }
// Corte de red de verdad: el servidor corta las conexiones (Playwright no corta la red del service worker)
let down = false
const server = http.createServer((req, res) => {
  if (down) { req.socket.destroy(); return }
  const url = new URL(req.url, "http://x")
  let file = path.join(OUT, decodeURIComponent(url.pathname))
  // Next crea a la vez out/revision/ (datos) y out/revision.html (la página): manda el .html
  if (fs.existsSync(file + ".html")) file += ".html"
  else if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html")
  if (!fs.existsSync(file)) { res.writeHead(404); res.end("404"); return }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" })
  fs.createReadStream(file).pipe(res)
})
await new Promise(r => server.listen(0, "127.0.0.1", r))
const BASE = `http://127.0.0.1:${server.address().port}`
console.log("Sirviendo", OUT, "en", BASE)

const results = []
const check = (name, ok, extra = "") => { results.push({ name, ok }); console.log(`${ok ? "✅" : "❌"} ${name}${extra ? ` — ${extra}` : ""}`) }
const offline = async v => { down = v; await context.setOffline(v) }
const shot = async (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false })

const browser = await chromium.launch()
const context = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  permissions: ["clipboard-read", "clipboard-write"], acceptDownloads: true, locale: "es-ES",
})
const page = await context.newPage()
const errors = []
page.on("pageerror", e => errors.push(e.message))
page.on("console", m => { if (m.type() === "error" && !/Failed to fetch|ERR_INTERNET_DISCONNECTED|net::/.test(m.text())) errors.push(m.text()) })

// Fotos de prueba (distintas entre sí): capturas de una página de color, como si fueran de la cámara
const photoPage = await context.newPage()
await photoPage.setViewportSize({ width: 1200, height: 900 })
const photoFiles = []
for (let i = 0; i < 16; i++) {
  await photoPage.setContent(`<div style="width:1200px;height:900px;background:linear-gradient(${i * 23}deg,hsl(${i * 40},70%,45%),#06c);font:90px sans-serif;color:#fff;display:flex;align-items:center;justify-content:center">FOTO ${i + 1}</div>`)
  const f = path.join(SHOTS, `_foto-${i + 1}.png`)
  await photoPage.screenshot({ path: f })
  photoFiles.push(f)
}
await photoPage.close()
let nextPhoto = 0
const photo = () => photoFiles[nextPhoto++ % photoFiles.length]

const url = `${BASE}/revision?demo=1&coche=${DEMO_CLAUDE_ID}`
await page.goto(url)
// El service worker se instala y toma el control; se recarga para que la página quede bajo su control
await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration())?.active, null, { timeout: 30000, polling: 500 })
await page.reload()
await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 })
check("Service worker activo y controlando la página", true)

// 1) Crear revisión
await page.getByRole("button", { name: "Crear revisión" }).click()
await page.waitForSelector("[data-point]")
const total = await page.locator("[data-point]").count()
check("Revisión creada con la plantilla copiada", total === 185, `${total} puntos`)
await shot(page, "01-revision-nueva")

const header = await page.locator("header").first().boundingBox()
const okBtnBox = await page.locator("[data-point] button[aria-pressed]").first().boundingBox()
check("Botones OK/Fallo/N/A de al menos 44 px de alto", okBtnBox.height >= 44, `${Math.round(okBtnBox.height)} px`)
const noHScroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
check("Sin scroll horizontal a 390 px", noHScroll)

// 2) Marcar puntos: casi todo OK, algunos fallos (no clave) con nota, coste y foto
const points = page.locator("[data-point]")
const failIdx = new Set([2, 6, 30, 50, 70, 90, 110, 130, 150, 170])
const naIdx = new Set([8, 9, 12])
for (let i = 0; i < total; i++) {
  const p = points.nth(i)
  const isClave = (await p.locator("text=Clave").count()) > 0
  const name = failIdx.has(i) && !isClave ? "Fallo" : naIdx.has(i) ? "N/A" : "OK"
  await p.getByRole("button", { name, exact: true }).click()
  if (i === 60) break // el resto, después sin conexión
}
// Fallos: nota, coste y foto
let photos = 0
for (const i of [2, 6, 30, 50]) {
  const p = points.nth(i)
  if ((await p.getAttribute("data-estado")) !== "fallo") continue
  await p.locator("textarea").fill(`Defecto encontrado en el punto ${i + 1}`)
  await p.getByLabel("Coste estimado en euros").fill(String(100 + i))
  await p.locator('input[type="file"]').setInputFiles([photo(), photo()])
  photos += 2
  await page.waitForTimeout(400)
}
await page.waitForFunction(n => document.querySelectorAll("[data-point] img").length >= n, photos, { timeout: 20000 })
check("Fotos comprimidas con miniatura", true, `${photos} fotos`)
await page.waitForSelector('[data-sync="ok"]', { timeout: 20000 })
check("Cambios sincronizados con conexión", true)
await shot(page, "02-puntos-marcados")

// 3) Sin conexión: seguir marcando, nota y foto; indicador «sin sincronizar»
await offline(true)
for (let i = 61; i < total; i++) {
  const p = points.nth(i)
  const isClave = (await p.locator("text=Clave").count()) > 0
  await p.getByRole("button", { name: failIdx.has(i) && !isClave ? "Fallo" : "OK", exact: true }).click()
}
const p70 = points.nth(70)
if (!(await p70.locator("textarea").count())) await p70.getByLabel("Nota y fotos").click()
await p70.locator("textarea").fill("Óxido en el larguero (sin red)")
await p70.locator('input[type="file"]').setInputFiles([photo(), photo(), photo()])
photos += 3
for (const i of [90, 110, 130]) {
  const p = points.nth(i)
  if ((await p.getAttribute("data-estado")) === "fallo") { await p.locator('input[type="file"]').setInputFiles([photo()]); photos++ }
}
await page.waitForTimeout(1500)
const badge = await page.locator("[data-sync]").first().innerText()
check("Indicador «sin sincronizar» sin conexión", /Sin red.*sin sincronizar/.test(badge), badge.replace(/\s+/g, " "))
await shot(page, "03-sin-conexion")

// 3b) El móvil recarga la página sin red: abre desde la caché y conserva todo
await page.reload()
await page.waitForSelector("[data-point]", { timeout: 20000 })
const doneOffline = await page.locator('[data-point]:not([data-estado="pendiente"])').count()
check("Recargar sin red: la página abre desde la caché con los cambios", doneOffline === total, `${doneOffline}/${total} revisados`)
const note70 = await points.nth(70).locator("textarea").inputValue()
check("Nota escrita sin red conservada tras recargar", note70 === "Óxido en el larguero (sin red)")
await shot(page, "04-recargada-sin-red")

// 4) Vuelve la red: se sincroniza sola
await offline(false)
await page.evaluate(() => window.dispatchEvent(new Event("online")))
await page.waitForSelector('[data-sync="ok"]', { timeout: 60000 })
const server_ = await page.evaluate(async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open("nordrive-revision"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) })
  const v = await new Promise(res => { const r = db.transaction("meta").objectStore("meta").get("demo-db"); r.onsuccess = () => res(r.result?.value) })
  return { revisados: v.puntos.filter(p => p.estado !== "pendiente").length, fotos: Object.keys(v.files).length, nota: v.puntos.find(p => p.nota?.includes("sin red"))?.nota }
})
check("Al volver la red todo llega al servidor", server_.revisados === total && server_.fotos === photos && !!server_.nota, `${server_.revisados} puntos, ${server_.fotos}/${photos} fotos`)

// 5) Km y espesómetro
await page.getByRole("button", { name: "Km y pintura" }).click()
await page.getByLabel("Km del cuadro").fill("95.000")
await page.getByRole("button", { name: "Pegar lista" }).click()
await page.locator("textarea").first().fill("17 Cuadro 95.000\n01 Motor 95.200\n02 DSG 94.800")
await page.getByRole("button", { name: "Añadir", exact: true }).click()
await page.getByLabel("Km del cuadro").blur()
await page.waitForTimeout(900)
const kmAlert = await page.locator("[data-km-alerta]").count()
check("Aviso rojo si una centralita marca más que el cuadro", kmAlert === 1, await page.locator("[data-km-alerta]").first().innerText().catch(() => ""))
const fillUm = async (label, v) => { const f = page.getByLabel(`${label} en µm`); await f.fill(String(v)); await f.blur() }
await fillUm("Capó", 130); await fillUm("Techo", 280); await fillUm("Portón", 300)
await fillUm("Puerta izq.", 320); await fillUm("Puerta der.", 110)
await fillUm("Aleta delantera izq.", 120); await fillUm("Aleta delantera der.", 600)
await page.waitForTimeout(900)
const lv = async part => page.locator(`[data-pieza="${part}"]`).getAttribute("data-nivel")
check("Espesor: techo > 250 µm en rojo", (await lv("techo")) === "rojo")
check("Espesor: 300 µm en naranja", (await lv("porton")) === "naranja")
check("Espesor: 600 µm en rojo", (await lv("aleta_del_der")) === "rojo")
const diffText = await page.locator('[data-diferencia="Puertas"]').innerText()
check("Diferencia izquierda − derecha", /\+210 µm/.test(diffText), diffText)
await shot(page, "05-km-y-pintura")
await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
await shot(page, "06-espesometro")

// 6) Resultado: veredicto, fallos y costes, copiar resumen, PDF
await page.getByRole("button", { name: /^Resultado/ }).click()
const verdict = await page.locator("[data-veredicto]").getAttribute("data-veredicto")
check("Veredicto automático «No comprar» (km y techo)", verdict === "no_comprar")
await shot(page, "07-resultado")
await page.getByRole("button", { name: "Copiar resumen" }).click()
await page.waitForTimeout(300)
const clip = await page.evaluate(() => navigator.clipboard.readText())
check("Copiar resumen en texto plano", clip.includes("Veredicto: NO COMPRAR") && clip.includes("01 Motor") && clip.includes("FALLOS"), `${clip.split("\n").length} líneas`)
fs.writeFileSync(path.join(SHOTS, "resumen.txt"), clip)

const t0 = Date.now()
const [download] = await Promise.all([
  page.waitForEvent("download", { timeout: 120000 }),
  page.getByRole("button", { name: "Generar informe PDF" }).click(),
])
const pdfPath = path.join(SHOTS, "informe.pdf")
await download.saveAs(pdfPath)
const secs = ((Date.now() - t0) / 1000).toFixed(1)
const pdf = fs.readFileSync(pdfPath)
const pages = (pdf.toString("latin1").match(/\/Type \/Page[^s]/g) || []).length
const images = (pdf.toString("latin1").match(/\/Subtype \/Image/g) || []).length
const failPhotos = await page.evaluate(async () => {
  const db = await new Promise(res => { const r = indexedDB.open("nordrive-revision"); r.onsuccess = () => res(r.result) })
  const v = await new Promise(res => { const r = db.transaction("meta").objectStore("meta").get("demo-db"); r.onsuccess = () => res(r.result?.value) })
  return v.puntos.filter(p => p.estado === "fallo").reduce((n, p) => n + p.fotos.length, 0)
})
check("PDF generado en el móvil (185 puntos + fotos de los fallos)", pages >= 5 && images === failPhotos && images >= 10, `${pages} páginas, ${images}/${failPhotos} fotos de fallos, ${(pdf.length / 1024).toFixed(0)} KB, ${secs} s`)
await page.waitForTimeout(800)
const pdfSaved = await page.evaluate(async () => {
  const db = await new Promise(res => { const r = indexedDB.open("nordrive-revision"); r.onsuccess = () => res(r.result) })
  const v = await new Promise(res => { const r = db.transaction("meta").objectStore("meta").get("demo-db"); r.onsuccess = () => res(r.result?.value) })
  return !!v.revisiones[0].pdf_ruta
})
check("PDF guardado con la revisión", pdfSaved)
await shot(page, "08-pdf")

// 7) Lista del coche: indicador
await page.getByRole("button", { name: "Volver" }).first().click()
await page.waitForSelector("[data-indicador]")
const ind = await page.locator("[data-indicador]").getAttribute("data-indicador")
check("Indicador del coche: No comprar", ind === "no_comprar")
await shot(page, "09-lista-revisiones")

// 8) Crear una revisión SIN red (plantilla guardada en el móvil) y sincronizarla después
await offline(true)
await page.getByRole("button", { name: "Entrega" }).click()
await page.getByRole("button", { name: "Crear revisión" }).click()
await page.waitForSelector("[data-point]")
await points.nth(0).getByRole("button", { name: "OK", exact: true }).click()
check("Crear revisión sin conexión", (await page.locator("[data-point]").count()) === 185)
await offline(false)
await page.evaluate(() => window.dispatchEvent(new Event("online")))
await page.waitForSelector('[data-sync="ok"]', { timeout: 30000 })
const revCount = await page.evaluate(async () => {
  const db = await new Promise(res => { const r = indexedDB.open("nordrive-revision"); r.onsuccess = () => res(r.result) })
  const v = await new Promise(res => { const r = db.transaction("meta").objectStore("meta").get("demo-db"); r.onsuccess = () => res(r.result?.value) })
  return v.revisiones.length
})
check("La revisión creada sin red llega al servidor", revCount === 2)

// 9) Sin red y página sin caché → aviso claro (no pantalla en blanco)
await offline(true)
await page.goto(`${BASE}/profile`).catch(() => { })
const offlineTxt = await page.locator("body").innerText().catch(() => "")
check("Sin red y sin caché: aviso «Sin conexión»", /Sin conexión/.test(offlineTxt))
await shot(page, "10-aviso-sin-conexion")
await offline(false)

// 10) Versión nueva de la app → caché nueva y la vieja borrada
const before = await page.evaluate(() => caches.keys())
const swFile = path.join(OUT, "sw.js")
const swSrc = fs.readFileSync(swFile, "utf8")
fs.writeFileSync(swFile, swSrc.replace(/const VERSION = "[^"]+"/, 'const VERSION = "prueba-version-nueva"'))
await page.goto(`${BASE}/revision?demo=1&coche=${DEMO_CLAUDE_ID}`)
await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update() })
// La versión nueva se instala, se activa y borra la caché vieja (hasta 30 s)
const trace = []
for (let i = 0; i < 60; i++) {
  await page.waitForTimeout(500)
  const st = await page.evaluate(async () => ({ keys: await caches.keys(), act: (await navigator.serviceWorker.getRegistration())?.active?.state }))
  trace.push(`${st.act}:${st.keys.length}`)
  if (st.keys.length === 1 && st.keys[0] === "nordrive-prueba-version-nueva" && st.act === "activated") break
}
const after = await page.evaluate(() => caches.keys())
fs.writeFileSync(swFile, swSrc)
check("Versión nueva: caché nueva y la vieja borrada", after.length === 1 && after[0] === "nordrive-prueba-version-nueva" && !before.includes(after[0]), `${before.join(",")} → ${after.join(",")}${after.length === 1 ? "" : ` (${trace.slice(-6).join(" ")})`}`)

// 11) El modal (como desde Operaciones → Comprados, tarjeta en «Negociando»)
await page.goto(`${BASE}/revision?demo=1&modal=1`)
await page.getByRole("button", { name: "Revisión" }).click()
const dialog = page.getByRole("dialog")
await dialog.getByRole("button", { name: "Crear revisión" }).click()
await dialog.locator("[data-point]").first().waitFor()
const box = await dialog.boundingBox()
check("Modal a pantalla completa en el móvil", Math.round(box.width) === 390 && Math.round(box.height) >= 800, `${Math.round(box.width)}×${Math.round(box.height)}`)
await dialog.locator("[data-point]").nth(0).getByRole("button", { name: "OK", exact: true }).click()
await dialog.locator("[data-point]").nth(184).scrollIntoViewIfNeeded()
await dialog.locator("[data-point]").nth(184).getByRole("button", { name: "Fallo", exact: true }).click()
await page.waitForSelector('[data-sync="ok"]', { timeout: 20000 })
await shot(page, "11-modal")
await dialog.getByRole("button", { name: "Volver" }).click()
await dialog.getByRole("button", { name: "Cerrar" }).click()
await page.getByRole("button", { name: "Revisión" }).click()
await page.getByRole("dialog").locator("[data-revision]").first().waitFor({ timeout: 10000 }).catch(() => { })
const modalRev = await page.getByRole("dialog").locator("[data-revision]").count()
await shot(page, "12-modal-lista")
check("Modal: la revisión queda guardada al cerrar y volver a abrir", modalRev === 1)

check("Sin errores de JavaScript en la página", errors.length === 0, errors.slice(0, 3).join(" | "))

await browser.close()
server.close()
const failed = results.filter(r => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} comprobaciones OK. Capturas e informe en ${SHOTS}`)
process.exit(failed.length ? 1 : 0)
