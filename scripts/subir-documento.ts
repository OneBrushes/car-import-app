// Sube un documento (PDF o imagen, máx. 20 MB) a un coche de Comprados desde el ordenador.
// Hace lo mismo que la herramienta MCP subir_documento y el botón "Subir documento" de la ficha:
// archivo al bucket privado "documentos-coches" + fila en "coche_documentos".
//
//   npm run subir-doc -- <id> <ruta> <tipo> ["nombre"]
//
//   id      id del coche de Comprados o del coche de "Guardados por Claude"
//   ruta    archivo local (se admite ~ para la carpeta de usuario)
//   tipo    viaje | tramites | factura | informe | otro
//   nombre  opcional; si no, el nombre del archivo sin extensión
//
// Necesita SUPABASE_SERVICE_ROLE_KEY y NEXT_PUBLIC_SUPABASE_URL (o SUPABASE_URL) en el entorno o en .env.local.
import { readFileSync, existsSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, resolve } from "node:path"
import { createClient } from "@supabase/supabase-js"
import {
    DOCUMENTS_BUCKET, DOCUMENTS_TABLE, DOCUMENT_TYPES, displayName, documentPath, formatBytes, sniffMime, validateDocument, type DocumentType,
} from "../lib/car-documents"

function loadEnvFile(file: string) {
    if (!existsSync(file)) return
    for (const line of readFileSync(file, "utf8").replace(/^﻿/, "").split(/\r?\n/)) {
        const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
        if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "")
    }
}

function fail(message: string): never {
    console.error(`❌ ${message}`)
    process.exit(1)
}

async function main() {
    const [id, rawPath, tipo, nombreArg] = process.argv.slice(2)
    if (!id || !rawPath || !tipo) fail(`Uso: npm run subir-doc -- <id> <ruta> <tipo> ["nombre"]\n   tipos: ${DOCUMENT_TYPES.join(", ")}`)
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) fail(`"${id}" no es un id válido`)
    if (!(DOCUMENT_TYPES as readonly string[]).includes(tipo)) fail(`Tipo "${tipo}" no válido. Tipos: ${DOCUMENT_TYPES.join(", ")}`)

    const path = resolve(rawPath.replace(/^~(?=[\\/]|$)/, homedir()))
    if (!existsSync(path) || !statSync(path).isFile()) fail(`No existe el archivo ${path}`)

    loadEnvFile(resolve(".env.local"))
    loadEnvFile(resolve(".env"))
    const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!url || !key) fail("Faltan NEXT_PUBLIC_SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY (en .env.local o en el entorno)")
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })

    // El coche: por su id de Comprados o por el del coche de Claude
    const fields = "id, brand, model, coche_claude_id"
    let { data: car, error } = await db.from("inventory_cars").select(fields).eq("id", id).maybeSingle()
    if (!car && !error) ({ data: car, error } = await db.from("inventory_cars").select(fields).eq("coche_claude_id", id).maybeSingle())
    if (error) fail(error.message)
    if (!car) fail(`No hay ningún coche en Comprados con id ${id}`)

    const bytes = new Uint8Array(readFileSync(path))
    const mime = sniffMime(bytes)
    const problem = validateDocument(mime, bytes.length)
    if (problem) fail(problem)

    const nombre = (nombreArg ?? "").trim() || displayName(basename(path))
    const storagePath = documentPath(car.id, nombre, mime!)
    const up = await db.storage.from(DOCUMENTS_BUCKET).upload(storagePath, bytes, { contentType: mime!, upsert: false })
    if (up.error) fail(`No se pudo subir a Storage: ${up.error.message}`)
    const ins = await db.from(DOCUMENTS_TABLE)
        .insert({ comprado_id: car.id, nombre, tipo: tipo as DocumentType, ruta_storage: storagePath, tamano_bytes: bytes.length })
        .select("id").single()
    if (ins.error) {
        await db.storage.from(DOCUMENTS_BUCKET).remove([storagePath])
        fail(`No se pudo guardar el registro: ${ins.error.message}`)
    }

    // Comprobación: el archivo se puede abrir con un enlace firmado
    const signed = await db.storage.from(DOCUMENTS_BUCKET).createSignedUrl(storagePath, 600)
    let check = "sin comprobar"
    if (signed.data?.signedUrl) {
        const res = await fetch(signed.data.signedUrl)
        const got = new Uint8Array(await res.arrayBuffer())
        check = res.ok && got.length === bytes.length ? `se abre bien (${res.headers.get("content-type")})` : `⚠️ HTTP ${res.status}, ${got.length} bytes`
    }

    console.log(`✅ Subido «${nombre}» (${tipo}, ${formatBytes(bytes.length)}) a ${car.brand} ${car.model}`)
    console.log(`   documento ${ins.data.id} · ${storagePath}`)
    console.log(`   comprobación: ${check}`)
}

main().catch(e => fail(e instanceof Error ? e.message : String(e)))
