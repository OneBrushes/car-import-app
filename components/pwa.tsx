"use client"

// App instalable (ordenador y móvil) y notificaciones push.
//   - Ordenador (Chrome/Edge) y Android: botón "Instalar app" con el aviso nativo del navegador.
//   - iPhone/iPad: Safari no tiene botón de instalar → se explican los pasos (Compartir → Añadir a pantalla de inicio).
//     Las notificaciones en iPhone solo funcionan con la app abierta DESDE el icono de la pantalla de inicio (iOS 16.4+).
// La ventana «Notificaciones» comprueba cada requisito en este dispositivo y dice cuál falla. Si algo falla al activarlas,
// se apunta en el servidor (mcp_logs, herramienta push_diagnostico) para poder ver qué ha pasado.
import { useCallback, useEffect, useState } from "react"
import { toast } from "sonner"
import { Bell, CheckCircle2, CircleAlert, CircleX, Loader2, Share, SquarePlus } from "lucide-react"
import { supabase } from "@/lib/supabase"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

const API = process.env.NEXT_PUBLIC_MCP_WORKER || "https://nordrive-mcp.infonordrive.workers.dev"
/** Clave pública VAPID (es pública por diseño; la misma que VAPID_PUBLIC_KEY del Worker). Va aquí para no tener que pedirla
 *  por red entre el permiso y la suscripción: Safari en iPhone es muy estricto con eso */
const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || "BNNC4zvxH0BTeTZ0OanZJ3Fe5hyE44mVEPBwVda0-z4vdWrj0cOgn_EnFmWAjsqQpkjQump-Vzl4NdppCRFCeXA"

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>
}

export type PushState = "cargando" | "no-soportado" | "instalar-primero" | "bloqueado" | "desactivado" | "activado"

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
/** Versión de iOS (p. ej. 17.4) o null si no es un iPhone/iPad */
function iosVersion(): number | null {
  const m = /OS (\d+)_(\d+)/.exec(navigator.userAgent)
  return m && isIos() ? Number(`${m[1]}.${m[2].padStart(2, "0")}`) : null
}

function deviceName() {
  const ua = navigator.userAgent
  const os = /iphone/i.test(ua) ? "iPhone" : /ipad/i.test(ua) || isIos() ? "iPad" : /android/i.test(ua) ? "Android" : /windows/i.test(ua) ? "Windows" : /mac os/i.test(ua) ? "Mac" : "Otro"
  const browser = /edg\//i.test(ua) ? "Edge" : /chrome|crios/i.test(ua) ? "Chrome" : /firefox|fxios/i.test(ua) ? "Firefox" : /safari/i.test(ua) ? "Safari" : ""
  const v = iosVersion()
  return `${os}${v ? ` ${Math.floor(v)}.${Math.round((v % 1) * 100)}` : ""}${browser ? ` · ${browser}` : ""}${isStandalone() ? " (app)" : ""}`
}

function keyBytes(b64url: string) {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64url.length % 4)) % 4)
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0))
}

async function api(path: string, body?: unknown) {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error("Inicia sesión de nuevo")
  const res = await fetch(`${API}/api/push/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || `Error ${res.status}`)
  return json
}

/** Apunta en el servidor en qué paso ha fallado (no molesta si tampoco puede) */
function report(paso: string, error: unknown) {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  api("diagnostico", {
    paso, error: message.slice(0, 500), dispositivo: deviceName(),
    permiso: "Notification" in window ? Notification.permission : "sin Notification",
    standalone: isStandalone(), sw: "serviceWorker" in navigator, push: "PushManager" in window,
  }).catch(() => { })
}

async function swRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration()
  if (existing?.active) return existing
  const reg = existing ?? (await navigator.serviceWorker.register("/sw.js"))
  // Espera a que el service worker esté activo (como mucho 10 s)
  return await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<ServiceWorkerRegistration>((_, reject) => setTimeout(() => reject(new Error("El service worker no se activa")), 10000)),
  ]).catch(() => reg)
}

export function usePwa(pushEnabled: boolean) {
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null)
  const [installed, setInstalled] = useState(false)
  const [ios, setIos] = useState(false)
  const [iosHelpOpen, setIosHelpOpen] = useState(false)
  const [pushOpen, setPushOpen] = useState(false)
  const [push, setPush] = useState<PushState>("cargando")
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setIos(isIos())
    setInstalled(isStandalone())
    const onPrompt = (e: Event) => { e.preventDefault(); setInstallEvent(e as BeforeInstallPromptEvent) }
    const onInstalled = () => { setInstalled(true); setInstallEvent(null); toast.success("NorDrive instalada") }
    window.addEventListener("beforeinstallprompt", onPrompt)
    window.addEventListener("appinstalled", onInstalled)
    return () => { window.removeEventListener("beforeinstallprompt", onPrompt); window.removeEventListener("appinstalled", onInstalled) }
  }, [])

  const refreshPush = useCallback(async () => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setPush(isIos() && !isStandalone() ? "instalar-primero" : "no-soportado")
      return
    }
    if (Notification.permission === "denied") { setPush("bloqueado"); return }
    const reg = await navigator.serviceWorker.getRegistration()
    const sub = await reg?.pushManager.getSubscription()
    setPush(sub && Notification.permission === "granted" ? "activado" : "desactivado")
  }, [])

  useEffect(() => { if (pushEnabled) refreshPush().catch(() => setPush("no-soportado")) }, [pushEnabled, refreshPush])

  /** Instalar: aviso nativo (Chrome/Edge/Android) o instrucciones (iPhone/iPad y Safari) */
  const install = useCallback(async () => {
    if (installEvent) {
      await installEvent.prompt()
      const { outcome } = await installEvent.userChoice
      if (outcome === "accepted") setInstallEvent(null)
      return
    }
    setIosHelpOpen(true)
  }, [installEvent])

  const enablePush = useCallback(async () => {
    if (push === "instalar-primero") { setIosHelpOpen(true); return }
    setBusy(true)
    let paso = "permiso"
    try {
      // 1) Permiso: lo primero, directamente con el toque (en iPhone no vale después de esperar a otra cosa)
      const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission()
      if (permission !== "granted") {
        setPush(permission === "denied" ? "bloqueado" : "desactivado")
        toast.error(permission === "denied" ? "Has bloqueado las notificaciones: actívalas en Ajustes" : "No has dado permiso para las notificaciones")
        report(paso, `permiso = ${permission}`)
        return
      }
      // 2) Suscripción en este dispositivo (sin pedir nada por red antes)
      paso = "service worker"
      const reg = await swRegistration()
      paso = "suscripción"
      let sub = await reg.pushManager.getSubscription()
      if (sub && sub.options?.applicationServerKey) {
        // Si se creó con otra clave, se rehace
        const current = new Uint8Array(sub.options.applicationServerKey as ArrayBuffer)
        const expected = keyBytes(VAPID_PUBLIC_KEY)
        if (current.length !== expected.length || current.some((b, i) => b !== expected[i])) { await sub.unsubscribe(); sub = null }
      }
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) })
      // 3) Registrarla en el servidor
      paso = "registro en el servidor"
      await api("suscribir", { subscription: sub.toJSON(), dispositivo: deviceName() })
      setPush("activado")
      toast.success("Notificaciones activadas en este dispositivo")
    } catch (e) {
      report(paso, e)
      toast.error(`No se pudieron activar (${paso}): ${e instanceof Error ? e.message : String(e)}`)
      refreshPush().catch(() => { })
    } finally { setBusy(false) }
  }, [push, refreshPush])

  const disablePush = useCallback(async () => {
    setBusy(true)
    try {
      const reg = await navigator.serviceWorker.getRegistration()
      const sub = await reg?.pushManager.getSubscription()
      if (sub) { await api("baja", { endpoint: sub.endpoint }).catch(() => { }); await sub.unsubscribe() }
      setPush("desactivado")
      toast.success("Notificaciones desactivadas en este dispositivo")
    } finally { setBusy(false) }
  }, [])

  const testPush = useCallback(async () => {
    setBusy(true)
    try {
      const r = await api("prueba", {})
      if (r.enviados > 0) toast.success(`Prueba enviada a ${r.enviados} de ${r.dispositivos} dispositivo(s). Debería llegarte en unos segundos.`)
      else toast.error(r.dispositivos ? "El servidor no ha podido entregarla. Desactiva y vuelve a activar." : "No hay ningún dispositivo registrado: actívalas primero.")
    } catch (e) {
      report("prueba", e)
      toast.error(e instanceof Error ? e.message : String(e))
    } finally { setBusy(false) }
  }, [])

  return {
    /** Se puede ofrecer "Instalar app" (no está ya instalada en este dispositivo) */
    canInstall: !installed && (Boolean(installEvent) || ios),
    ios, installed, install, iosHelpOpen, setIosHelpOpen, pushOpen, setPushOpen,
    push, busy, enablePush, disablePush, testPush, refreshPush,
  }
}

export type Pwa = ReturnType<typeof usePwa>

// --- Ventana «Notificaciones»: comprueba cada requisito en este dispositivo -----------------------------------------------

type CheckState = "ok" | "fail" | "warn" | "wait"
interface Check { label: string; state: CheckState; detail?: string }

export function PushDialog({ pwa }: { pwa: Pwa }) {
  const [checks, setChecks] = useState<Check[] | null>(null)

  const run = useCallback(async () => {
    setChecks(null)
    const ios = isIos()
    const v = iosVersion()
    const standalone = isStandalone()
    const list: Check[] = []
    if (ios) {
      list.push(v == null ? { label: "Versión de iOS", state: "warn", detail: "No se ha podido saber" }
        : v >= 16.4 ? { label: `iOS ${Math.floor(v)}.${Math.round((v % 1) * 100)}`, state: "ok" }
          : { label: `iOS ${Math.floor(v)}.${Math.round((v % 1) * 100)}`, state: "fail", detail: "Hace falta iOS 16.4 o posterior: actualiza el iPhone en Ajustes → General → Actualización de software." })
      list.push(standalone ? { label: "Abierta desde el icono de la pantalla de inicio", state: "ok" }
        : { label: "Abierta desde el icono de la pantalla de inicio", state: "fail", detail: "Ahora estás en Safari. Añádela a la pantalla de inicio y ábrela desde ese icono (si ya tenías un icono antiguo, bórralo y vuelve a añadirla)." })
    }
    const swOk = "serviceWorker" in navigator
    const pushOk = "PushManager" in window && "Notification" in window
    list.push(pushOk && swOk ? { label: "El navegador admite notificaciones", state: "ok" }
      : { label: "El navegador admite notificaciones", state: "fail", detail: ios ? "Solo en la app abierta desde el icono (iOS 16.4+)." : "Este navegador no las admite." })
    let reg: ServiceWorkerRegistration | undefined
    if (swOk) {
      reg = await navigator.serviceWorker.getRegistration().catch(() => undefined)
      list.push(reg?.active ? { label: "Service worker activo", state: "ok" } : { label: "Service worker activo", state: "warn", detail: "Se activa al pulsar «Activar»." })
    }
    if (pushOk) {
      const p = Notification.permission
      list.push(p === "granted" ? { label: "Permiso de notificaciones", state: "ok" }
        : p === "denied" ? { label: "Permiso de notificaciones", state: "fail", detail: ios ? "Bloqueadas: Ajustes del iPhone → Notificaciones → NorDrive → Permitir notificaciones." : "Bloqueadas en el navegador: permítelas en los ajustes del sitio." }
          : { label: "Permiso de notificaciones", state: "warn", detail: "Aún no lo has dado: pulsa «Activar notificaciones»." })
      const sub = await reg?.pushManager.getSubscription().catch(() => null)
      list.push(sub ? { label: "Suscrito en este dispositivo", state: "ok" } : { label: "Suscrito en este dispositivo", state: "warn", detail: "Pulsa «Activar notificaciones»." })
      if (sub) {
        const server = await api(`estado?endpoint=${encodeURIComponent(sub.endpoint)}`).catch((e: Error) => ({ error: e.message }))
        list.push("error" in server ? { label: "Registrado en NorDrive", state: "fail", detail: server.error }
          : server.registrado ? { label: "Registrado en NorDrive", state: "ok", detail: server.ultimo_envio ? `Última notificación: ${new Date(server.ultimo_envio).toLocaleString("es-ES")}` : undefined }
            : { label: "Registrado en NorDrive", state: "fail", detail: "Este dispositivo no está en el servidor: pulsa «Activar notificaciones»." })
      }
    }
    setChecks(list)
  }, [])

  useEffect(() => { if (pwa.pushOpen) run() }, [pwa.pushOpen, run, pwa.push])

  const allOk = !!checks?.length && checks.every(c => c.state === "ok")
  const Icon = ({ s }: { s: CheckState }) =>
    s === "ok" ? <CheckCircle2 className="h-4 w-4 shrink-0 text-success" /> : s === "fail" ? <CircleX className="h-4 w-4 shrink-0 text-destructive" />
      : s === "warn" ? <CircleAlert className="h-4 w-4 shrink-0 text-warning" /> : <Loader2 className="h-4 w-4 shrink-0 animate-spin" />

  return (
    <Dialog open={pwa.pushOpen} onOpenChange={pwa.setPushOpen}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Bell className="h-5 w-5" /> Notificaciones</DialogTitle>
          <DialogDescription>Avisos de coches nuevos, solicitudes de la web y la revisión diaria en este dispositivo.</DialogDescription>
        </DialogHeader>

        {checks === null ? (
          <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : (
          <ul className="space-y-2.5">
            {checks.map(c => (
              <li key={c.label} className="flex gap-2.5 text-sm">
                <Icon s={c.state} />
                <div className="min-w-0">
                  <p className={cn(c.state === "fail" && "font-medium")}>{c.label}</p>
                  {c.detail && <p className="text-xs text-muted-foreground">{c.detail}</p>}
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-col gap-2 pt-2">
          {pwa.push === "instalar-primero" ? (
            <button onClick={() => { pwa.setPushOpen(false); pwa.setIosHelpOpen(true) }} className="rounded-md bg-primary px-3 py-2.5 text-sm font-medium text-primary-foreground">
              Cómo añadirla a la pantalla de inicio
            </button>
          ) : pwa.push === "activado" && allOk ? (
            <>
              <button onClick={pwa.testPush} disabled={pwa.busy} className="flex items-center justify-center gap-2 rounded-md bg-primary px-3 py-2.5 text-sm font-medium text-primary-foreground disabled:opacity-60">
                {pwa.busy && <Loader2 className="h-4 w-4 animate-spin" />} Enviar notificación de prueba
              </button>
              <button onClick={pwa.disablePush} disabled={pwa.busy} className="rounded-md border px-3 py-2 text-sm">Desactivar en este dispositivo</button>
            </>
          ) : (
            <button onClick={pwa.enablePush} disabled={pwa.busy || pwa.push === "no-soportado"}
              className="flex items-center justify-center gap-2 rounded-md bg-primary px-3 py-2.5 text-sm font-medium text-primary-foreground disabled:opacity-60">
              {pwa.busy && <Loader2 className="h-4 w-4 animate-spin" />} {pwa.push === "activado" ? "Volver a activar" : "Activar notificaciones"}
            </button>
          )}
          <button onClick={run} className="text-xs text-muted-foreground hover:underline">Volver a comprobar</button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function IosInstallDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Añadir NorDrive a la pantalla de inicio</DialogTitle>
          <DialogDescription>En el iPhone o iPad, desde Safari:</DialogDescription>
        </DialogHeader>
        <ol className="space-y-3 text-sm">
          <li className="flex gap-3"><Share className="h-5 w-5 shrink-0 text-primary" /><span>Toca el botón <b>Compartir</b> (el cuadrado con la flecha hacia arriba, abajo en el iPhone).</span></li>
          <li className="flex gap-3"><SquarePlus className="h-5 w-5 shrink-0 text-primary" /><span>Baja y toca <b>Añadir a pantalla de inicio</b> → <b>Añadir</b>. Si ya tenías un icono de NorDrive de antes, bórralo primero.</span></li>
          <li className="flex gap-3"><Bell className="h-5 w-5 shrink-0 text-primary" /><span>Abre NorDrive <b>desde el icono nuevo</b>, entra en tu cuenta y, en el menú de tu avatar, toca <b>Notificaciones</b> → <b>Activar</b>.</span></li>
        </ol>
        <p className="text-xs text-muted-foreground">Las notificaciones en iPhone necesitan iOS 16.4 o posterior y solo funcionan en la app abierta desde la pantalla de inicio, no en Safari.</p>
        <p className="text-xs text-muted-foreground">En un ordenador con Safari: menú <b>Archivo → Añadir al Dock</b>. Con Chrome o Edge: el icono de instalar de la barra de direcciones.</p>
      </DialogContent>
    </Dialog>
  )
}

// --- Aviso en el móvil para activar las notificaciones ------------------------------------------------------------------
// Sale abajo en iPhone/Android mientras no estén activadas. En iPhone el permiso solo se puede pedir con un toque del
// usuario (no se puede pedir solo), por eso es un aviso con botón. «Ahora no» lo esconde unos días.

// Clave nueva: así vuelve a salir aunque antes se pulsara «Ahora no»
const PROMPT_KEY = "nordrive-push-prompt-v2"
let reported = false

export function PushPrompt({ pwa, enabled }: { pwa: Pwa; enabled: boolean }) {
  const [hidden, setHidden] = useState(true)

  useEffect(() => {
    if (!enabled) { setHidden(true); return }
    let until = 0
    try { until = Number(localStorage.getItem(PROMPT_KEY) || 0) } catch { /* sin almacenamiento */ }
    setHidden(Date.now() < until)
  }, [enabled, pwa.push])

  // Una vez por sesión: cómo ve este dispositivo las notificaciones (para poder ayudar si no se activan)
  useEffect(() => {
    if (!enabled || reported || pwa.push === "cargando" || pwa.push === "activado") return
    reported = true
    report("aviso mostrado", `estado = ${pwa.push}`)
  }, [enabled, pwa.push])

  const later = (days: number) => {
    try { localStorage.setItem(PROMPT_KEY, String(Date.now() + days * 86400000)) } catch { /* sin almacenamiento */ }
    setHidden(true)
  }

  if (!enabled || hidden || pwa.push === "cargando" || pwa.push === "activado") return null

  const ios = isIos()
  const v = iosVersion()
  const content =
    pwa.push === "instalar-primero"
      ? { title: "Recibe los avisos en el iPhone", text: "Añade NorDrive a la pantalla de inicio y ábrela desde ese icono: así te llegan las solicitudes y los coches nuevos.", action: "Cómo hacerlo", onAction: () => pwa.setIosHelpOpen(true) }
      : pwa.push === "bloqueado"
        ? { title: "Las notificaciones están bloqueadas", text: ios ? "Ajustes del iPhone → Notificaciones → NorDrive → Permitir notificaciones. Luego vuelve aquí." : "Permítelas en los ajustes del navegador para este sitio.", action: "Comprobar", onAction: () => pwa.setPushOpen(true) }
        : pwa.push === "no-soportado"
          ? ios
            ? v != null && v < 16.4
              ? { title: "Actualiza el iPhone", text: "Las notificaciones necesitan iOS 16.4 o posterior: Ajustes → General → Actualización de software.", action: "Entendido", onAction: () => later(14) }
              : { title: "Este icono de NorDrive es antiguo", text: "Se añadió antes de que NorDrive fuera una app y con él el iPhone no deja recibir avisos. Bórralo, vuelve a añadirla desde Safari y ábrela desde el icono nuevo.", action: "Cómo hacerlo", onAction: () => pwa.setIosHelpOpen(true) }
            : { title: "Este navegador no admite avisos", text: "Ábrela en Chrome, Edge o Safari actualizados, o instálala como app.", action: "Entendido", onAction: () => later(14) }
          : { title: "Activa las notificaciones", text: "Te avisamos al momento de solicitudes de la web, coches nuevos y cambios de precio.", action: "Activar", onAction: () => pwa.enablePush() }

  return (
    <div className="fixed inset-x-3 z-50 animate-in slide-in-from-bottom-6 fade-in duration-300 md:left-auto md:right-6 md:w-96"
      style={{ bottom: "max(0.75rem, env(safe-area-inset-bottom))" }} role="dialog" aria-label={content.title}>
      <div className="rounded-2xl border bg-background/95 p-4 shadow-2xl backdrop-blur">
        <div className="flex gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Bell className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold leading-tight">{content.title}</p>
            <p className="mt-1 text-sm text-muted-foreground">{content.text}</p>
          </div>
        </div>
        <div className="mt-3 flex gap-2">
          <button onClick={() => later(1)} className="flex-1 rounded-xl border px-3 py-2.5 text-sm font-medium">Ahora no</button>
          <button onClick={content.onAction} disabled={pwa.busy}
            className="flex flex-[1.4] items-center justify-center gap-2 rounded-xl bg-primary px-3 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60">
            {pwa.busy && <Loader2 className="h-4 w-4 animate-spin" />} {content.action}
          </button>
        </div>
      </div>
    </div>
  )
}
