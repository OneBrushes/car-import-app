// Worker de Cloudflare "nordrive-mcp": servidor MCP remoto para que Claude (claude.ai) guarde coches en
// la pestaña "Guardados por Claude" de la app.
//
//   /mcp                    → servidor MCP (Streamable HTTP). Pide un token OAuth, o "Authorization: Bearer MCP_SECRET"
//                             (para el MCP Inspector).
//   /authorize              → pantalla donde autorizas a claude.ai escribiendo MCP_SECRET (solo la primera vez).
//   /oauth/token, /oauth/register, /.well-known/*  → los sirve @cloudflare/workers-oauth-provider.
//
// Despliegue: ver workers/nordrive-mcp/README.md
import { AuthorizationError, CimdFetchError, OAuthProvider, type ConsentDescription } from "@cloudflare/workers-oauth-provider"
import { handleMcp, refreshCarPhotos } from "./mcp"
import { saveMiniFromApp } from "./photos"
import { CAR_WORK_SELECT, CARS_TABLE, costSettings, db, logCall, ownerId } from "./db"
import { notifyAlerts, reviewCars, runDailyBatch, saveReviews, saveSummary, reviewableCars, SUMMARY_TABLE } from "./revision"
import { compareReviewPriority, dailyReviewNotice, listingPortal, madridDate, madridHour, mobileAdId, planReview, reviewDue, reviewedToday, type CarRow } from "../../../lib/listing-check"
import type { Env } from "./env"
import { webApi } from "./web"
import { cleanDiscardedPhotos, cleanupBatch, compactOldDiscarded, replacePhoto } from "./limpieza"
import { retryErrors, startRecalcAll, recalcNow, runQueueTick, saveSaleSettings, savePhotoSettings, setSalePrice, updateCarEquipment } from "./venta"
import { PUSH_TABLE, deletePushSubscription, notifyOwner, notifyUser, pushConfigured, savePushSubscription } from "./push"

const SCOPE = "coches"

let provider: OAuthProvider<Env> | null = null
let providerUrl = ""

function getProvider(env: Env): OAuthProvider<Env> {
    const base = env.PUBLIC_URL.replace(/\/+$/, "")
    if (provider && providerUrl === base) return provider
    const resource = `${base}/mcp`
    providerUrl = base
    provider = new OAuthProvider<Env>({
        apiRoute: "/mcp",
        apiHandler: { fetch: (request, handlerEnv) => handleMcp(request, handlerEnv as Env) },
        defaultHandler: { fetch: (request, handlerEnv, handlerCtx) => defaultHandler(request, handlerEnv as Env, handlerCtx as ExecutionContext) },
        authorizeEndpoint: "/authorize",
        tokenEndpoint: "/oauth/token",
        clientRegistrationEndpoint: "/oauth/register",
        clientIdMetadataDocumentEnabled: true,
        scopesSupported: [SCOPE],
        requiredScopes: [SCOPE],
        resourceMetadata: { resource, authorization_servers: [base] },
        accessTokenTTL: 3600,
        refreshTokenTTL: 90 * 86400,
        // Bearer MCP_SECRET: para probar con el MCP Inspector sin pasar por OAuth
        resolveExternalToken: async ({ token, env: e }) =>
            e.MCP_SECRET && safeEqual(token, e.MCP_SECRET) ? { props: { via: "secret" }, audience: resource } : null,
    })
    return provider
}

export default {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
        const missing = ["PUBLIC_URL", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "MCP_SECRET"].filter(k => !(env as unknown as Record<string, unknown>)[k])
        if (missing.length) return text(`Faltan variables del Worker: ${missing.join(", ")}`, 500)
        if (env.MCP_SECRET.length < 32) return text("MCP_SECRET debe tener al menos 32 caracteres", 500)
        return getProvider(env).fetch(request, env, ctx)
    },

    // Cron de cada minuto. De 06:00 a 06:59 de Madrid (invierno y verano): revisión diaria de anuncios, la siguiente tanda de
    // coches pendientes de hoy (sin mobile.de). De 03:00 a 03:59, limpieza de descartados. NUNCA recalcula precios de venta:
    // la cola de «Recalcular todos» solo la procesa la app mientras está abierta (botón), a un coche cada vez.
    async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
        const now = new Date(controller.scheduledTime)
        ctx.waitUntil((async () => {
            if (madridHour(now) === 6 && await dailyReviewTick(env, now)) return
            // 03:00–03:59 de Madrid: fotos de los descartados hace más de 2 días (todas menos la principal)
            if (madridHour(now) === 3) await discardCleanupTick(env)
        })())
    },
} satisfies ExportedHandler<Env>

/** Una tanda de limpieza de fotos de descartados. true = ha limpiado algo (esta ejecución ya no hace nada más) */
async function discardCleanupTick(env: Env): Promise<boolean> {
    const client = db(env)
    try {
        const r = await cleanDiscardedPhotos(client, env)
        if (r?.limpiados) {
            await logCall(client, { herramienta: "limpieza_descartados", ok: true, resumen: `${r.limpiados} coche(s) descartados o vendidos: ${r.fotos} foto(s) borradas (se deja la principal)` })
            return true
        }
        // Fotos al día: los descartados hace más de 30 días se compactan (menos datos que leer y guardar)
        const n = await compactOldDiscarded(client)
        if (!n) return false
        await logCall(client, { herramienta: "limpieza_descartados", ok: true, resumen: `${n} coche(s) descartados hace más de 30 días compactados (sin JSON del recálculo ni comparables)` })
        return true
    } catch (e) {
        await logCall(client, { herramienta: "limpieza_descartados", ok: false, error: e instanceof Error ? e.message : String(e) })
        return false
    }
}

/** Una tanda de la revisión diaria. true = ha revisado algo (esta ejecución ya no hace nada más) */
async function dailyReviewTick(env: Env, now: Date): Promise<boolean> {
            const client = db(env)
            try {
                const { revisados, quedan, results } = await runDailyBatch(client, await costSettings(client), env)
                if (!revisados) return false
                const count = (r: string) => results.filter(x => x.resultado === r).length
                const vendidos = results.filter(x => x.patch.estado === "retirado").length
                const precios = results.filter(x => "precio_alemania" in x.patch).length
                await logCall(client, {
                    herramienta: "revision_diaria", ok: true,
                    resumen: `${revisados} revisados · ${count("activo")} activos · ${count("retirado")} retirados${vendidos ? ` (${vendidos} pasan a vendido / retirado)` : ""} · ${count("no_comprobado")} sin comprobar${precios ? ` · ${precios} cambios de precio` : ""} · quedan ${quedan}`,
                })
                // Última tanda del día: un solo aviso al móvil con todo lo que ha cambiado (si ha cambiado algo)
                if (quedan <= 0) {
                    const fecha = madridDate(now)
                    const { data } = await client.from(SUMMARY_TABLE).select("fecha, revisados, cambios_precio, detalle").eq("fecha", fecha).eq("origen", "worker")
                    const notice = dailyReviewNotice(data ?? [], fecha)
                    if (notice) await notifyOwner(client, env, notice)
                }
                return true
            } catch (e) {
                await logCall(client, { herramienta: "revision_diaria", ok: false, error: e instanceof Error ? e.message : String(e) })
                return true
            }
}

// --- Pantalla de autorización ---------------------------------------------------------------------------------------

async function defaultHandler(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === "/" && request.method === "GET") return text("NorDrive MCP · el servidor está en /mcp")
    if (url.pathname === "/api/fotos") return photosApi(request, env)
    if (url.pathname === "/api/revision") return revisionApi(request, env)
    if (url.pathname.startsWith("/api/anuncios/")) return localReviewApi(request, env, url.pathname)
    if (url.pathname.startsWith("/api/push/")) return pushApi(request, env, url.pathname)
    if (url.pathname.startsWith("/api/web/")) return webApi(request, env, url.pathname)
    if (url.pathname.startsWith("/api/venta/") || url.pathname.startsWith("/api/coches/")) return ventaApi(request, env, url.pathname, ctx)
    if (url.pathname !== "/authorize") return text("No encontrado", 404)

    const oauth = env.OAUTH_PROVIDER
    try {
        if (request.method === "GET") {
            const authRequest = await oauth.parseAuthRequest(request)
            const details = await oauth.describeConsent(authRequest)
            const consent = await oauth.beginConsent(authRequest)
            consent.headers.set("Content-Type", "text/html; charset=utf-8")
            return new Response(consentPage(details, consent.handle), { headers: consent.headers })
        }
        if (request.method === "POST") {
            const form = await request.formData()
            const handle = String(form.get("handle") ?? "")
            if (form.get("decision") !== "approve") {
                const denied = await oauth.denyConsent(request, handle)
                return new Response(null, { status: 302, headers: denied.headers })
            }
            if (!safeEqual(String(form.get("secret") ?? ""), env.MCP_SECRET)) {
                await new Promise(r => setTimeout(r, 1500)) // frena los intentos a ciegas
                // No se consume el handle: se puede volver atrás y reintentar (vale 10 minutos en este navegador)
                return text("Clave incorrecta. Vuelve atrás e inténtalo de nuevo.", 403)
            }
            const approved = await oauth.approveConsent(request, handle, { scope: [SCOPE] })
            const { redirectTo } = await oauth.completeAuthorization({
                request: approved.request,
                userId: "owner",
                metadata: { label: "NorDrive · Guardados por Claude" },
                scope: approved.request.scope,
                props: { via: "oauth" },
            })
            approved.headers.set("Location", redirectTo)
            return new Response(null, { status: 302, headers: approved.headers })
        }
        return text("Método no permitido", 405)
    } catch (error) {
        if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302)
        if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
            const message = error instanceof AuthorizationError ? error.description : "No se ha podido verificar la aplicación."
            return text(message, 400)
        }
        throw error
    }
}

// --- Botón "Actualizar fotos" de la app ------------------------------------------------------------------------------
// POST /api/fotos  { id }  con "Authorization: Bearer <sesión de Supabase>". Solo la cuenta dueña (mcp_config).

const APP_ORIGINS = ["https://app.nordrivecars.com", "http://localhost:3000"]

async function photosApi(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get("Origin") ?? ""
    const cors: Record<string, string> = {
        "Access-Control-Allow-Origin": APP_ORIGINS.includes(origin) ? origin : APP_ORIGINS[0],
        "Access-Control-Allow-Headers": "authorization, content-type",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        Vary: "Origin",
    }
    const json = (body: unknown, status = 200) => Response.json(body, { status, headers: cors })
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors })
    if (request.method !== "POST") return json({ error: "Método no permitido" }, 405)

    const client = db(env)
    const owner = await ownerFromRequest(request, env, client)
    if ("error" in owner) return json({ error: owner.error }, owner.status)

    const body = (await request.json().catch(() => ({}))) as { id?: string; fotos?: unknown }
    const given = Array.isArray(body.fotos) ? body.fotos.filter((u): u is string => typeof u === "string" && /^https?:\/\//.test(u)).slice(0, 60) : undefined
    if (!body.id || !/^[0-9a-f-]{36}$/i.test(body.id)) return json({ error: "Falta el id del coche" }, 400)
    try {
        const result = await refreshCarPhotos(client, env, body.id, given)
        if (!result) return json({ error: "No existe ese coche" }, 404)
        await logCall(client, {
            herramienta: given ? "actualizar_fotos (app, pegadas)" : "actualizar_fotos (app)", ok: true, coche_id: body.id,
            resumen: `${result.car.fotos?.length ?? 0} foto(s)${result.leidas != null ? ` de ${result.leidas} del anuncio` : ""}${result.pendientes ? ` · ${result.pendientes} pendientes` : ""}`,
            error: result.avisos.length ? result.avisos.join(" · ") : undefined,
        })
        return json(result)
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        await logCall(client, { herramienta: "actualizar_fotos (app)", ok: false, coche_id: body.id, error: message })
        return json({ error: message }, 500)
    }
}

// --- Precio de venta en España (comparables) -------------------------------------------------------------------------
//   POST /api/venta/recalcular { id }            → recalcula ese coche ya (tarda ~10–20 s) y devuelve el resumen
//   POST /api/venta/todos                        → mete todos los coches activos en la cola → { lote, total }
//   POST /api/venta/cancelar { lote }            → saca de la cola los que aún no han empezado
//   POST /api/venta/precio { id, accion, precio } → precio a mano ("manual"), aceptar la propuesta ("aplicar") o quedarte el tuyo ("mantener")
//   POST /api/venta/ajustes { negociacion }      → descuento de negociación (0–0,30); { wallapopAmbito: espana|cataluna }
// Todas con "Authorization: Bearer <sesión de Supabase>" de la cuenta dueña.

async function ventaApi(request: Request, env: Env, path: string, ctx?: ExecutionContext): Promise<Response> {
    /** Si la app se cierra o se recarga a mitad, el coche se termina igual (si no, Cloudflare lo cancela y queda colgado) */
    const finish = <T,>(p: Promise<T>): Promise<T> => { ctx?.waitUntil(p.catch(() => { })); return p }
    const origin = request.headers.get("Origin") ?? ""
    const cors: Record<string, string> = {
        "Access-Control-Allow-Origin": APP_ORIGINS.includes(origin) ? origin : APP_ORIGINS[0],
        "Access-Control-Allow-Headers": "authorization, content-type",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        Vary: "Origin",
    }
    const json = (body: unknown, status = 200) => Response.json(body, { status, headers: cors })
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors })
    if (request.method !== "POST") return json({ error: "Método no permitido" }, 405)
    const client = db(env)
    const owner = await ownerFromRequest(request, env, client)
    if ("error" in owner) return json({ error: owner.error }, owner.status)
    if (path === "/api/coches/miniatura") {
        // POST /api/coches/miniatura?id=<coche>&path=<coche>/<hash>-mini.webp  (cuerpo: la miniatura en WebP, creada por la app)
        const u = new URL(request.url)
        try {
            const bytes = await saveMiniFromApp(client, u.searchParams.get("id") ?? "", u.searchParams.get("path") ?? "", await request.arrayBuffer())
            return json({ ok: true, bytes })
        } catch (e) {
            return json({ error: e instanceof Error ? e.message : String(e) }, 400)
        }
    }
    if (path === "/api/coches/foto") {
        // POST /api/coches/foto?id=<coche>&path=<coche>/<archivo>  (cuerpo: la foto ya reducida en WebP)
        const u = new URL(request.url)
        try {
            const bytes = await replacePhoto(client, u.searchParams.get("id") ?? "", u.searchParams.get("path") ?? "", await request.arrayBuffer(), request.headers.get("Content-Type") ?? undefined)
            return json({ ok: true, bytes })
        } catch (e) {
            return json({ error: e instanceof Error ? e.message : String(e) }, 400)
        }
    }
    const body = (await request.json().catch(() => ({}))) as { id?: string; lote?: string; accion?: string; precio?: number; negociacion?: number; equipo?: unknown; manual?: Record<string, unknown>; reset?: boolean; releer?: boolean; pegado?: { u?: string; h?: string; a?: unknown; d?: string } }
    const validId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)
    try {
        switch (path) {
            case "/api/venta/recalcular": {
                if (!validId(body.id)) return json({ error: "Falta el id del coche" }, 400)
                // analizar_fotos: true = botón «Analizar fotos» (aunque el interruptor general esté apagado)
                const fotos = (body as { analizar_fotos?: boolean }).analizar_fotos
                const out = await finish(recalcNow(client, env, body.id, "boton", typeof fotos === "boolean" ? fotos : undefined, (body as { reanalizar_fotos?: boolean }).reanalizar_fotos === true))
                await logCall(client, { herramienta: "recalcular_venta (app)", ok: out.ok, coche_id: body.id, resumen: out.resumen, error: out.ok ? undefined : out.resumen })
                const { data: car } = await client.from(CARS_TABLE).select("*").eq("id", body.id).maybeSingle()
                return json({ ...out, car }, out.ok ? 200 : 409)
            }
            case "/api/venta/todos": {
                const soloNuevos = (body as { solo_nuevos?: boolean }).solo_nuevos === true
                const { lote, total } = await startRecalcAll(client, soloNuevos)
                await logCall(client, { herramienta: soloNuevos ? "recalcular_nuevos (app)" : "recalcular_todos (app)", ok: true, resumen: `${total} coche(s) en cola` })
                return json({ lote, total })
            }
            case "/api/venta/siguiente": {
                // La app abierta va procesando la cola además del cron (un coche por llamada, ~20 s)
                const { coche } = await finish(runQueueTick(client, env))
                const { count } = await client.from("recalculos_cola").select("id", { count: "exact", head: true }).eq("estado", "pendiente")
                if (coche && !coche.esperandoIa) await logCall(client, { herramienta: "recalcular_venta (app)", ok: coche.ok, resumen: coche.resumen, error: coche.ok ? undefined : coche.resumen })
                return json({ procesado: coche?.resumen ?? null, quedan: count ?? 0 })
            }
            case "/api/coches/limpiar": {
                // Eliminar descartados / vendidos por tandas (límite de peticiones): la app repite hasta que quedan 0
                const b = body as { estado?: string; modo?: string }
                const estado = b.estado === "retirado" ? "retirado" : "descartado"
                const modo = b.modo === "eliminar" || b.modo === "comprimir" || b.modo === "primera" ? b.modo : "fotos"
                const r = await finish(cleanupBatch(client, env, estado, modo))
                await logCall(client, {
                    herramienta: `limpiar_${estado === "retirado" ? "vendidos" : "descartados"} (${modo})`, ok: true,
                    resumen: `${r.procesados} coche(s) · quedan ${r.quedan} · fotos ${Math.round(r.fotos_antes / 1024)} → ${Math.round(r.fotos_despues / 1024)} KB · base de datos ${r.db_antes ?? "?"} → ${r.db_despues ?? "?"} bytes`,
                })
                return json(r)
            }
            case "/api/venta/reintentar": {
                const n = await retryErrors(client, body.lote ?? null)
                await logCall(client, { herramienta: "recalcular_reintentar (app)", ok: true, resumen: `${n} coche(s) con error vuelven a la cola` })
                return json({ reintentados: n })
            }
            case "/api/venta/cancelar": {
                if (!body.lote) return json({ error: "Falta el lote" }, 400)
                const { data } = await client.from("recalculos_cola").delete().eq("lote", body.lote).eq("estado", "pendiente").select("id")
                return json({ cancelados: data?.length ?? 0 })
            }
            case "/api/venta/precio": {
                if (!validId(body.id)) return json({ error: "Falta el id del coche" }, 400)
                if (body.accion !== "manual" && body.accion !== "aplicar" && body.accion !== "mantener") return json({ error: "Acción no válida" }, 400)
                const car = await setSalePrice(client, body.id, body.accion, typeof body.precio === "number" ? body.precio : null)
                return json({ car })
            }
            case "/api/venta/ajustes": {
                const neg = typeof body.negociacion === "number" && Number.isFinite(body.negociacion) ? body.negociacion : null
                const equipo = body.equipo && typeof body.equipo === "object" ? body.equipo as Record<string, unknown> : null
                const fotos = (body as { fotos?: unknown }).fotos
                if (fotos && typeof fotos === "object") return json(await savePhotoSettings(client, fotos as Record<string, unknown>))
                const ambito = (body as { wallapopAmbito?: unknown }).wallapopAmbito
                const wallapopAmbito = ambito === "espana" || ambito === "cataluna" ? ambito : null
                if (neg == null && !equipo && !wallapopAmbito) return json({ error: "Falta el descuento, la zona de Wallapop o los ajustes del equipamiento" }, 400)
                return json(await saveSaleSettings(client, neg, equipo, wallapopAmbito))
            }
            case "/api/coches/equipamiento": {
                // { id, manual?: {extra: true|false|null}, reset?: true, releer?: true, pegado?: {u, h, a} } → el coche
                if (!validId(body.id)) return json({ error: "Falta el id del coche" }, 400)
                const car = await updateCarEquipment(client, body.id, {
                    manual: body.manual && typeof body.manual === "object" ? body.manual : null,
                    reset: body.reset === true, releer: body.releer === true,
                    pegado: body.pegado && typeof body.pegado === "object" ? body.pegado : undefined,
                })
                return json({ car })
            }
        }
        return json({ error: "No encontrado" }, 404)
    } catch (e) {
        return json({ error: e instanceof Error ? e.message : String(e) }, 500)
    }
}

/** Cron de cada minuto: el siguiente coche de la cola (solo hay coches si los has mandado tú: botón o «Recalcular todos») */


/** La sesión de Supabase de la app ("Authorization: Bearer …") tiene que ser la de la cuenta dueña (mcp_config) */
async function ownerFromRequest(request: Request, env: Env, client: ReturnType<typeof db>): Promise<{ userId: string } | { error: string; status: number }> {
    const auth = request.headers.get("Authorization") ?? ""
    if (!auth.startsWith("Bearer ")) return { error: "Falta la sesión", status: 401 }
    const userRes = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: auth } })
    if (!userRes.ok) return { error: "Sesión no válida", status: 401 }
    const user = (await userRes.json()) as { id?: string }
    if (!user.id || user.id !== (await ownerId(client))) return { error: "Solo la cuenta dueña puede hacer esto", status: 403 }
    return { userId: user.id }
}

// --- Notificaciones push de la app (PWA) ---------------------------------------------------------------------------
//   GET  /api/push/clave                         → { publicKey } (clave VAPID pública, para suscribirse)
//   POST /api/push/suscribir { subscription, dispositivo }
//   POST /api/push/baja      { endpoint }
//   POST /api/push/prueba                        → { enviados, dispositivos }
// Todas con "Authorization: Bearer <sesión de Supabase>" de la cuenta dueña.

async function pushApi(request: Request, env: Env, path: string): Promise<Response> {
    const origin = request.headers.get("Origin") ?? ""
    const cors: Record<string, string> = {
        "Access-Control-Allow-Origin": APP_ORIGINS.includes(origin) ? origin : APP_ORIGINS[0],
        "Access-Control-Allow-Headers": "authorization, content-type",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        Vary: "Origin",
    }
    const json = (body: unknown, status = 200) => Response.json(body, { status, headers: cors })
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors })
    if (!pushConfigured(env)) return json({ error: "Faltan las claves VAPID en el Worker" }, 503)
    const client = db(env)
    const owner = await ownerFromRequest(request, env, client)
    if ("error" in owner) return json({ error: owner.error }, owner.status)
    const action = path.slice("/api/push/".length)
    try {
        if (action === "clave" && request.method === "GET") return json({ publicKey: env.VAPID_PUBLIC_KEY })
        if (action === "estado" && request.method === "GET") {
            const endpoint = new URL(request.url).searchParams.get("endpoint") ?? ""
            const { data, error } = await client.from(PUSH_TABLE).select("ultimo_envio, fallos, dispositivo").eq("user_id", owner.userId).eq("endpoint", endpoint).maybeSingle()
            if (error) return json({ error: error.message }, 500)
            return json({ registrado: !!data, ultimo_envio: data?.ultimo_envio ?? null, fallos: data?.fallos ?? 0, dispositivo: data?.dispositivo ?? null })
        }
        if (request.method !== "POST") return json({ error: "Método no permitido" }, 405)
        const body = (await request.json().catch(() => ({}))) as {
            subscription?: { endpoint?: string; keys?: { p256dh?: string; auth?: string } }; dispositivo?: string; endpoint?: string
        }
        if (action === "diagnostico") {
            // El móvil avisa de en qué paso ha fallado al activar las notificaciones (para poder verlo en mcp_logs)
            const info = body as Record<string, unknown>
            await logCall(client, { herramienta: "push_diagnostico", ok: false, resumen: `${String(info.paso ?? "?")} · ${String(info.dispositivo ?? "?")}`.slice(0, 200), error: JSON.stringify(info).slice(0, 1000) })
            return json({ ok: true })
        }
        if (action === "suscribir") {
            const s = body.subscription
            if (!s?.endpoint || !s.endpoint.startsWith("https://") || !s.keys?.p256dh || !s.keys?.auth) return json({ error: "Suscripción no válida" }, 400)
            await savePushSubscription(client, owner.userId, { endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth }, body.dispositivo ?? null)
            await logCall(client, { herramienta: "push_suscribir (app)", ok: true, resumen: body.dispositivo ?? "dispositivo" })
            return json({ ok: true })
        }
        if (action === "baja") {
            if (!body.endpoint) return json({ error: "Falta el endpoint" }, 400)
            await deletePushSubscription(client, owner.userId, body.endpoint)
            return json({ ok: true })
        }
        if (action === "prueba") {
            const r = await notifyUser(client, env, owner.userId, {
                title: "NorDrive", body: "✅ Las notificaciones funcionan en este dispositivo.", url: "/?tab=claude", tag: "prueba",
            })
            return json(r)
        }
        return json({ error: "No encontrado" }, 404)
    } catch (e) {
        return json({ error: e instanceof Error ? e.message : String(e) }, 500)
    }
}

const escape = (value: string) => value.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`)

function consentPage(d: ConsentDescription, handle: string): string {
    const name = escape(d.clientName || "Aplicación")
    const origin = d.clientDomain
        ? `Publicada por <strong>${escape(d.clientDomain)}</strong>.`
        : "Esta aplicación se ha registrado sola: su nombre no está verificado."
    return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Autorizar ${name} · NorDrive</title>
<style>
  :root{color-scheme:light dark;--bg:#f6f6f4;--card:#fff;--fg:#151515;--muted:#666;--line:#ddd;--accent:#0b5cff}
  @media (prefers-color-scheme:dark){:root{--bg:#111;--card:#1b1b1b;--fg:#eee;--muted:#999;--line:#333;--accent:#5b8cff}}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif;padding:16px}
  main{max-width:420px;width:100%;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:24px}
  h1{font-size:19px;margin:0 0 12px} p{margin:0 0 12px;color:var(--muted)} strong{color:var(--fg)}
  input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;font:inherit}
  .row{display:flex;gap:8px;margin-top:16px} button{flex:1;padding:10px;border-radius:8px;border:1px solid var(--line);background:transparent;color:inherit;font:inherit;cursor:pointer}
  button.primary{background:var(--accent);border-color:var(--accent);color:#fff} .warn{color:#c2410c}
</style></head><body><main>
<h1>¿Permitir que ${name} guarde coches en NorDrive?</h1>
<p>${origin} El acceso se enviará a <strong>${escape(d.redirectHost)}</strong>.</p>
${d.redirectIsLoopback ? '<p class="warn"><strong>Esto envía el acceso a una aplicación de tu ordenador.</strong> Sigue solo si acabas de iniciar la conexión desde ella.</p>' : ""}
<p>Podrá guardar, listar, cambiar y borrar coches <strong>solo</strong> en «Guardados por Claude». Nunca tus coches.</p>
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <label for="secret"><p>Clave del servidor (MCP_SECRET)</p></label>
  <input id="secret" name="secret" type="password" autocomplete="current-password" required>
  <div class="row"><button name="decision" value="deny" formnovalidate>Cancelar</button><button class="primary" name="decision" value="approve">Permitir</button></div>
</form></main></body></html>`
}

function text(body: string, status = 200) {
    return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } })
}

/** Comparación en tiempo constante (no revela por dónde falla la clave) */
function safeEqual(a: string, b: string): boolean {
    const enc = new TextEncoder()
    const x = enc.encode(a)
    const y = enc.encode(b)
    let diff = x.length ^ y.length
    for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
    return diff === 0
}

// POST /api/revision  { ids: [...], simular?: true }  con "Authorization: Bearer MCP_SECRET".
// Revisa esos anuncios ahora mismo (de uno en uno, con pausa). Por defecto en simulación: no guarda nada.
async function revisionApi(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") return text("Usa POST", 405)
    const token = (request.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "")
    if (!token || !safeEqual(token, env.MCP_SECRET)) return text("No autorizado", 401)
    const body = (await request.json().catch(() => ({}))) as { ids?: string[]; simular?: boolean }
    if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 10) return text("Pasa entre 1 y 10 ids", 400)
    const client = db(env)
    const [{ data, error }, settings] = await Promise.all([client.from(CARS_TABLE).select(CAR_WORK_SELECT).in("id", body.ids), costSettings(client)])
    if (error) return text(error.message, 500)
    const order = new Map(body.ids.map((id, i) => [id, i]))
    const cars = (data ?? []).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    const simular = body.simular !== false
    const results = await reviewCars(client, cars as never, settings, { simular, origen: "api" })
    return new Response(JSON.stringify({ simular, results }, null, 2), { headers: { "Content-Type": "application/json; charset=utf-8" } })
}

// --- Script del PC de casa: revisión de mobile.de (tools/revision-mobile) -------------------------------------------------
//   GET  /api/anuncios/mobile   → coches activos con anuncio de mobile.de (id, idMobile, precio) y si ya se revisó hoy
//   POST /api/anuncios/marcar   → { resultados: [{ id, estado: "activo"|"retirado", precio?, motivo?, http_status? }] }
//                                 misma lógica que marcar_anuncio (retirado 2 veces → "retirado"; cambio de precio → recalcula)
//   POST /api/anuncios/fin      → resumen de la pasada (tabla revisiones, origen "local")
//   Autenticación: "Authorization: Bearer LOCAL_REVIEW_TOKEN" (secreto del Worker; el mismo en tools/revision-mobile/.env)

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } })

async function localReviewApi(request: Request, env: Env, path: string): Promise<Response> {
    const token = (request.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "")
    if (!env.LOCAL_REVIEW_TOKEN || env.LOCAL_REVIEW_TOKEN.length < 32) return text("Falta el secreto LOCAL_REVIEW_TOKEN en el Worker", 500)
    if (!token || !safeEqual(token, env.LOCAL_REVIEW_TOKEN)) return text("No autorizado", 401)
    const client = db(env)
    const now = new Date()
    try {
        if (path === "/api/anuncios/mobile" && request.method === "GET") {
            const [cars, done] = await Promise.all([
                reviewableCars(client),
                client.from(SUMMARY_TABLE).select("id").eq("fecha", madridDate(now)).eq("origen", "local").eq("completa", true).limit(1),
            ])
            const mobile = cars.filter(c => listingPortal(c.url) === "mobile.de").sort(compareReviewPriority)
            return json({
                fecha: madridDate(now),
                ya_revisado_hoy: !done.error && (done.data?.length ?? 0) > 0,
                coches: mobile.map(c => ({
                    id: c.id, idMobile: mobileAdId(c.url), url: c.url, precio: c.precio_alemania ?? null,
                    nombre: [c.marca, c.modelo, c.anio ? `(${c.anio})` : null].filter(Boolean).join(" "),
                    // true = hoy no toca (ya revisado hoy, o guardado hace más de 15 días y revisado hace menos de 3)
                    revisado_hoy: !reviewDue(c, now),
                })),
            })
        }
        if (path === "/api/anuncios/marcar" && request.method === "POST") {
            const body = (await request.json().catch(() => ({}))) as { resultados?: { id: string; estado: string; precio?: number | null; motivo?: string; http_status?: number | null }[] }
            const items = (body.resultados ?? []).filter(r => r && typeof r.id === "string" && (r.estado === "activo" || r.estado === "retirado"))
            if (!items.length || items.length > 50) return text("Pasa entre 1 y 50 resultados (estado activo o retirado)", 400)
            const [{ data, error }, settings] = await Promise.all([client.from(CARS_TABLE).select(CAR_WORK_SELECT).in("id", items.map(r => r.id)), costSettings(client)])
            if (error) return text(error.message, 500)
            const byId = new Map((data ?? []).map(c => [c.id as string, c as CarRow]))
            const reviews = items.filter(r => byId.has(r.id)).map(r => planReview(byId.get(r.id)!, {
                resultado: r.estado as "activo" | "retirado",
                precio: r.estado === "activo" && r.precio && r.precio > 0 ? Math.round(r.precio) : null,
                http_status: r.http_status ?? null,
                motivo: `PC de casa (mobile.de)${r.motivo ? `: ${r.motivo}` : ""}`,
            }, settings, now, "local"))
            await saveReviews(client, reviews)
            await notifyAlerts(client, env, reviews)
            return json({ guardados: reviews.length, desconocidos: items.filter(r => !byId.has(r.id)).map(r => r.id), cambios: reviews.map(r => ({ id: r.id, nombre: r.nombre, cambios: r.cambios })) })
        }
        if (path === "/api/anuncios/fin" && request.method === "POST") {
            const b = (await request.json().catch(() => ({}))) as Record<string, unknown>
            const n = (k: string) => (typeof b[k] === "number" && Number.isFinite(b[k]) ? Math.max(0, Math.round(b[k] as number)) : 0)
            const inicio = typeof b.inicio === "string" && !Number.isNaN(Date.parse(b.inicio)) ? new Date(b.inicio) : now
            const row = {
                origen: "local" as const, inicio, completa: b.completa === true,
                revisados: n("revisados"), activos: n("activos"), retirados: n("retirados"), cambios_precio: n("cambios_precio"), errores: n("errores"),
                detalle: (b.detalle && typeof b.detalle === "object" ? b.detalle : {}) as Record<string, unknown>,
            }
            await saveSummary(client, row, now)
            await logCall(client, {
                herramienta: "revision_mobile", ok: row.completa,
                resumen: `PC de casa: ${row.revisados} revisados · ${row.activos} activos · ${row.retirados} retirados · ${row.cambios_precio} cambios de precio · ${row.errores} errores${row.completa ? "" : " · INCOMPLETA"}`,
                error: row.completa ? undefined : String(row.detalle.motivo ?? "revisión incompleta"),
            })
            // mobile.de ha bloqueado: aviso en la app (tarjeta «Última revisión») y al móvil; los anuncios quedan pendientes
            if (row.detalle.bloqueado === true) {
                await notifyOwner(client, env, {
                    title: "Revisión de mobile.de bloqueada hoy",
                    body: `mobile.de ha bloqueado la revisión desde el PC (${String(row.detalle.motivo ?? "bloqueo")}). ${row.revisados} revisados; el resto quedan pendientes.`,
                    url: "/?tab=claude", tag: "mobile-bloqueada",
                })
            }
            return json({ ok: true })
        }
        return text("No encontrado", 404)
    } catch (e) {
        return text(e instanceof Error ? e.message : String(e), 500)
    }
}
