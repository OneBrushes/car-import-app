// Tras `next build`: pone la versión en out/sw.js para que, al publicar, el navegador instale el service worker nuevo
// y borre la caché vieja de la app (ver public/sw.js). Se ejecuta solo como "postbuild".
import fs from "node:fs"
import path from "node:path"

const file = path.join(process.cwd(), "out", "sw.js")
if (!fs.existsSync(file)) {
  console.warn("stamp-sw: no existe out/sw.js (¿build sin export?)")
  process.exit(0)
}
let id = `${Date.now()}`
try { id = fs.readFileSync(path.join(process.cwd(), ".next", "BUILD_ID"), "utf8").trim() + "-" + id } catch { }
const src = fs.readFileSync(file, "utf8")
const marker = 'const VERSION = "__BUILD_ID__"'
if (!src.includes(marker)) { console.warn("stamp-sw: sw.js ya tenía versión"); process.exit(0) }
fs.writeFileSync(file, src.replace(marker, `const VERSION = "${id}"`))
console.log(`stamp-sw: versión ${id}`)
