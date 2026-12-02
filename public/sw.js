// Service worker de NorDrive: instalar la app, notificaciones push y abrirla SIN CONEXIÓN (revisión del coche en el
// concesionario con mala cobertura).
//
// Caché:
//   · Páginas (navegación): RED PRIMERO. Solo si no hay red (o tarda más de 6 s) se usa la copia guardada.
//     Sin red y sin copia → /offline.html (aviso claro en vez de pantalla en blanco).
//   · /_next/static/…: archivos con huella en el nombre (cambian en cada versión) → de la caché si ya están.
//   · Nada de Supabase ni de otros dominios: los datos van por la cola de la app (IndexedDB), no por aquí.
// Versión: scripts/stamp-sw.mjs pone la de cada compilación en VERSION. Al publicar una versión nueva el navegador
// instala este archivo nuevo, se guarda la app nueva y se BORRAN las cachés viejas (nunca te quedas con una vieja).
const VERSION = "__BUILD_ID__"
const CACHE = `nordrive-${VERSION}`
const PAGES = ["/", "/revision"]
const EXTRA = ["/offline.html", "/manifest.webmanifest", "/icons/icon-negro-192.png", "/icons/badge-96.png"]
const NAV_TIMEOUT_MS = 6000

/** "/revision/", "/revision.html" y "/revision?id=…" se guardan como "/revision" */
function pageKey(url) {
    const u = new URL(url, self.location.origin)
    let path = u.pathname.replace(/\.html$/, "").replace(/\/index$/, "/")
    if (path.length > 1) path = path.replace(/\/$/, "")
    return new URL(path, self.location.origin).href
}

/** Guarda una página y todos los /_next/static que usa (así abre sin red aunque no se haya visitado entera) */
async function cachePage(cache, path) {
    // "/revision.html" (no "/revision"): funciona igual en cualquier hosting estático
    const res = await fetch(path === "/" ? "/" : `${path}.html`, { cache: "reload", credentials: "same-origin" })
    if (!res.ok) throw new Error(`${path}: ${res.status}`)
    const html = await res.clone().text()
    await cache.put(pageKey(path), res)
    const assets = new Set()
    for (const m of html.matchAll(/["'(](\/_next\/static\/[^"'()\s\\]+)/g)) assets.add(m[1])
    await cache.addAll([...assets])
}

self.addEventListener("install", event => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE)
        // Si falla (sin red a mitad), la instalación se repite más tarde y se sigue usando la versión anterior entera
        for (const p of PAGES) await cachePage(cache, p)
        await Promise.all(EXTRA.map(u => cache.add(new Request(u, { cache: "reload" })).catch(() => { })))
        await self.skipWaiting()
    })())
})

// Al activarse esta versión se borran las cachés de las anteriores
self.addEventListener("activate", event => {
    event.waitUntil((async () => {
        const keys = await caches.keys()
        await Promise.all(keys.filter(k => k.startsWith("nordrive-") && k !== CACHE).map(k => caches.delete(k)))
        await self.clients.claim()
    })())
})

async function offlineResponse() {
    const cache = await caches.open(CACHE)
    return (await cache.match("/offline.html")) ||
        new Response("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><h1>Sin conexión</h1><p>Esta página no está guardada en el móvil. Vuelve a intentarlo con conexión.</p>", { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } })
}

async function navigate(event) {
    const cache = await caches.open(CACHE)
    const key = pageKey(event.request.url)
    const cached = (await cache.match(key)) || (await cache.match(event.request, { ignoreSearch: true }))
    const network = fetch(event.request).then(res => {
        if (res.ok && res.type === "basic") cache.put(key, res.clone()).catch(() => { })
        return res
    })
    if (!cached) {
        try { return await network } catch { return offlineResponse() }
    }
    // Con mala cobertura la red puede tardar mucho: pasado el tiempo se enseña la copia (y la red la actualiza después)
    const slow = new Promise(resolve => setTimeout(() => resolve(cached), NAV_TIMEOUT_MS))
    event.waitUntil(network.catch(() => { }))
    try { return await Promise.race([network, slow]) } catch { return cached }
}

async function staticAsset(request) {
    const cache = await caches.open(CACHE)
    const hit = await cache.match(request)
    if (hit) return hit
    const res = await fetch(request)
    if (res.ok && res.type === "basic") cache.put(request, res.clone()).catch(() => { })
    return res
}

async function networkFirst(request) {
    const cache = await caches.open(CACHE)
    try {
        const res = await fetch(request)
        if (res.ok && res.type === "basic") cache.put(request, res.clone()).catch(() => { })
        return res
    } catch (e) {
        const hit = await cache.match(request)
        if (hit) return hit
        throw e
    }
}

self.addEventListener("fetch", event => {
    const req = event.request
    if (req.method !== "GET") return
    const url = new URL(req.url)
    if (url.origin !== self.location.origin) return
    if (req.mode === "navigate") { event.respondWith(navigate(event)); return }
    if (url.pathname.startsWith("/_next/static/")) { event.respondWith(staticAsset(req)); return }
    // Datos de navegación interna de Next (?_rsc=…): siempre a la red; si falla, Next recarga la página (y entra navigate)
    if (url.searchParams.has("_rsc") || req.headers.get("RSC")) return
    if (/\.(png|svg|ico|webmanifest|woff2?|css|js)$/.test(url.pathname)) event.respondWith(networkFirst(req))
})

self.addEventListener("message", event => {
    if (event.data === "version") event.source?.postMessage({ version: VERSION })
})

self.addEventListener("push", event => {
    let msg = { title: "NorDrive", body: "" }
    try { if (event.data) msg = { ...msg, ...event.data.json() } } catch { if (event.data) msg.body = event.data.text() }
    event.waitUntil(self.registration.showNotification(msg.title, {
        body: msg.body,
        icon: "/icons/icon-negro-192.png",
        badge: "/icons/badge-96.png",
        tag: msg.tag || undefined,
        renotify: Boolean(msg.tag),
        data: { url: msg.url || "/?tab=claude" },
    }))
})

self.addEventListener("notificationclick", event => {
    event.notification.close()
    const url = new URL(event.notification.data?.url || "/", self.location.origin).href
    event.waitUntil((async () => {
        const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
        for (const win of wins) {
            if (new URL(win.url).origin !== self.location.origin) continue
            await win.focus()
            try { await win.navigate(url) } catch { }
            return
        }
        await self.clients.openWindow(url)
    })())
})
