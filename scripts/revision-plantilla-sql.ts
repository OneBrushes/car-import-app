// Escribe en supabase/2026-12_revision_coche.sql (entre "-- >>> plantilla" y "-- <<< plantilla") el SQL que carga la
// plantilla inicial de la «Revisión del coche» a partir de lib/revision-plantilla.ts.
// Uso: npx tsx scripts/revision-plantilla-sql.ts
import fs from "node:fs"
import path from "node:path"
import { PLANTILLA_INICIAL } from "../lib/revision-plantilla"

const file = path.join(process.cwd(), "supabase", "2026-12_revision_coche.sql")
const q = (s: string | null) => (s == null ? "null" : `'${s.replace(/'/g, "''")}'`)

const lines: string[] = []
lines.push("do $plantilla$")
lines.push("declare s uuid;")
lines.push("begin")
lines.push("  if exists (select 1 from public.revision_plantilla_secciones) then return; end if;")
PLANTILLA_INICIAL.forEach((sec, i) => {
    lines.push(`  insert into public.revision_plantilla_secciones (orden, titulo) values (${i + 1}, ${q(sec.titulo)}) returning id into s;`)
    lines.push("  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values")
    sec.puntos.forEach((p, j) => {
        lines.push(`    (s, ${j + 1}, ${q(p.texto)}, ${q(p.ayuda)}, ${p.clave})${j === sec.puntos.length - 1 ? ";" : ","}`)
    })
})
lines.push("end")
lines.push("$plantilla$;")

const sql = fs.readFileSync(file, "utf8")
const start = "-- >>> plantilla"
const end = "-- <<< plantilla"
const a = sql.indexOf(start)
const b = sql.indexOf(end)
if (a < 0 || b < a) throw new Error("No encuentro las marcas de la plantilla en el SQL")
const out = sql.slice(0, a + start.length) + "\n" + lines.join("\n") + "\n" + sql.slice(b)
fs.writeFileSync(file, out)
const puntos = PLANTILLA_INICIAL.reduce((n, s) => n + s.puntos.length, 0)
console.log(`Plantilla escrita: ${PLANTILLA_INICIAL.length} secciones, ${puntos} puntos`)
