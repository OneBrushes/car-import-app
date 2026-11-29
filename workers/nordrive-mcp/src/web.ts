// API pública para la web www.nordrivecars.com (sin sesión):
//   GET  /api/web/coches      → coches publicados a la venta (solo datos públicos, ver lib/web-listings.ts toWebCar)
//   POST /api/web/solicitud   → solicitud de información de un coche: se guarda en solicitudes_coche y avisa al móvil
//   POST /api/web/pide-tu-coche → formulario «Pide tu coche» (antes Tally): se guarda en solicitudes_importacion y avisa
// La web nunca toca la base de datos directamente: todo pasa por aquí con la clave de servicio.
import {
    LEAD_RATE_LIMIT, WEB_ORIGINS, carRequestNotice, ipHash, leadNotice, toWebCar, validateCarRequest, validateLead, type LeadInput,
} from "../../../lib/web-listings"
import { db, logCall } from "./db"
import { notifyOwner } from "./push"
import type { Env } from "./env"

const INVENTORY = "inventory_cars"
const LEADS = "solicitudes_coche"
const missingSql = (msg: string) => /publicado_web|precio_web|solicitudes_coche|PGRST205|42P01|42703/i.test(msg)

export async function webApi(request: Request, env: Env, path: string): Promise<Response> {
    const origin = request.headers.get("Origin") ?? ""
    const cors: Record<string, string> = {
        "Access-Control-Allow-Origin": WEB_ORIGINS.includes(origin) ? origin : WEB_ORIGINS[0],
        "Access-Control-Allow-Headers": "content-type",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        Vary: "Origin",
    }
    const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(body, { status, headers: { ...cors, ...extra } })
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors })
    const client = db(env)

    if (path === "/api/web/coches" && request.method === "GET") {
        const { data, error } = await client.from(INVENTORY)
            .select("id, brand, model, year, mileage, precio_web, descripcion_web, publicado_web_en, created_at, coche_claude_id, imported_car_id")
            .eq("publicado_web", true).eq("status", "inventory")
            .order("publicado_web_en", { ascending: false, nullsFirst: false }).limit(60)
        if (error) {
            console.error("web coches:", error.message)
            return json({ coches: [], error: missingSql(error.message) ? "pendiente de configurar" : "error" }, missingSql(error.message) ? 200 : 500)
        }
        const rows = data ?? []
        const claudeIds = rows.map(r => r.coche_claude_id).filter(Boolean) as string[]
        const importedIds = rows.map(r => r.imported_car_id).filter(Boolean) as string[]
        const [claude, imported] = await Promise.all([
            claudeIds.length ? client.from("coches_claude").select("id, foto_url, fotos, potencia_cv, combustible, km, anio").in("id", claudeIds) : Promise.resolve({ data: [] }),
            importedIds.length ? client.from("imported_cars").select("id, images, image_url").in("id", importedIds) : Promise.resolve({ data: [] }),
        ])
        const byClaude = new Map<string, Record<string, never>>((claude.data ?? []).map((r: { id: string }) => [r.id, r as never]))
        const byImported = new Map<string, Record<string, never>>((imported.data ?? []).map((r: { id: string }) => [r.id, r as never]))
        const coches = rows.map(r => toWebCar(r, r.coche_claude_id ? byClaude.get(r.coche_claude_id) : null, r.imported_car_id ? byImported.get(r.imported_car_id) : null))
        // 60 s en caché: al publicar o despublicar, la web lo refleja en un minuto como mucho
        return json({ coches }, 200, { "Cache-Control": "public, max-age=60" })
    }

    if (path === "/api/web/solicitud" && request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as LeadInput
        const check = validateLead(body)
        if (!check.ok) return check.robot ? json({ ok: true }) : json({ ok: false, error: check.error }, 400)
        const lead = check.lead

        const { data: car, error } = await client.from(INVENTORY).select("id, brand, model, publicado_web, status").eq("id", lead.coche_id).maybeSingle()
        if (error) return json({ ok: false, error: "No se ha podido enviar. Inténtalo más tarde." }, 500)
        if (!car || !car.publicado_web || car.status !== "inventory") return json({ ok: false, error: "Este coche ya no está a la venta." }, 404)

        // Límite: como mucho LEAD_RATE_LIMIT solicitudes por hora de la misma IP, email o teléfono
        const hash = await ipHash(request.headers.get("CF-Connecting-IP") ?? "desconocida", env.MCP_SECRET)
        const since = new Date(Date.now() - 3600_000).toISOString()
        const who = [`ip_hash.eq.${hash}`, lead.email ? `email.eq.${lead.email}` : null, lead.telefono ? `telefono.eq.${lead.telefono}` : null].filter(Boolean).join(",")
        const recent = await client.from(LEADS).select("id", { count: "exact", head: true }).gte("creado_en", since).or(who)
        if ((recent.count ?? 0) >= LEAD_RATE_LIMIT) return json({ ok: false, error: "Ya hemos recibido tus mensajes. Te contestamos enseguida." }, 429)

        const { coche_id, ...datos } = lead
        const ins = await client.from(LEADS).insert({ ...datos, comprado_id: coche_id, ip_hash: hash, origen: "web" })
        if (ins.error) {
            console.error("web solicitud:", ins.error.message)
            return json({ ok: false, error: "No se ha podido enviar. Inténtalo más tarde." }, 500)
        }
        await notifyOwner(client, env, leadNotice(car, lead))
        await logCall(client, { herramienta: "solicitud_web", ok: true, resumen: `${car.brand} ${car.model}: ${lead.nombre}` })
        return json({ ok: true })
    }

    if (path === "/api/web/pide-tu-coche" && request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
        const check = validateCarRequest(body)
        if (!check.ok) return check.robot ? json({ ok: true }) : json({ ok: false, error: check.error }, 400)
        const req = check.request

        const hash = await ipHash(request.headers.get("CF-Connecting-IP") ?? "desconocida", env.MCP_SECRET)
        const since = new Date(Date.now() - 3600_000).toISOString()
        const recent = await client.from("solicitudes_importacion").select("id", { count: "exact", head: true })
            .gte("creado_en", since).or(`ip_hash.eq.${hash},email.eq.${req.email}`)
        if ((recent.count ?? 0) >= LEAD_RATE_LIMIT) return json({ ok: false, error: "Ya hemos recibido tu solicitud. Te contactamos enseguida." }, 429)

        const ins = await client.from("solicitudes_importacion").insert({ ...req, ip_hash: hash })
        if (ins.error) {
            // Red de seguridad: si no se puede guardar (p. ej. falta ejecutar supabase/2026-11_pide_tu_coche.sql), la solicitud
            // no se pierde: llega igualmente por notificación con los datos de contacto y queda entera en mcp_logs
            console.error("pide-tu-coche:", ins.error.message, JSON.stringify(req))
            await notifyOwner(client, env, { ...carRequestNotice(req), body: `${req.telefono} · ${req.email}
${req.coche_buscado.slice(0, 100)} · ${req.presupuesto}` })
            await logCall(client, { herramienta: "pide_tu_coche_web", ok: false, resumen: `SIN GUARDAR · ${req.nombre} · ${req.telefono} · ${req.email}`, error: JSON.stringify(req) })
            return json({ ok: true })
        }
        await notifyOwner(client, env, carRequestNotice(req))
        await logCall(client, { herramienta: "pide_tu_coche_web", ok: true, resumen: `${req.nombre}: ${req.coche_buscado.slice(0, 120)}` })
        return json({ ok: true })
    }

    return json({ error: "No encontrado" }, 404)
}
