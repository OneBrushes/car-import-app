"use client"
// Revisión del coche: lista de revisiones de un coche, una revisión o la plantilla.
//   · RevisionModal: se abre desde Operaciones → Comprados (tarjetas de «Negociando» y «Reservado»). Lo normal.
//   · RevisionApp (página /revision): copia de seguridad sin red. Si el móvil recarga la app sin cobertura, desde
//     /revision (también enlazada en el aviso «Sin conexión») se abren las revisiones guardadas en el móvil.
//     ?demo=1 (solo en localhost) usa datos de ejemplo para las pruebas.
import { useCallback, useEffect, useMemo, useState } from "react"
import { ArrowLeft, ClipboardCheck, Loader2, Plus, Settings2, X } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import {
    INDICATOR_LABELS, VERDICT_LABELS, revisionIndicator, type Revision,
} from "@/lib/revision-coche"
import { bundleFromTemplate, todayIso, type CarRef, type RevisionBackend } from "@/lib/revision-api"
import { DemoBackend, DEMO_CLAUDE_ID, demoAllowed, supabaseBackend } from "@/lib/revision-backend"
import {
    allSnapshots, carKey, getCachedCar, getCachedTemplate, putSnapshot, requestPersistentStorage, setCachedCar, setCachedTemplate, snapshotsForCar, type CarInfo,
} from "@/lib/revision-local"
import { getOutbox, scheduleSync, startAutoSync, useOnline } from "@/lib/revision-sync"
import { RevisionScreen, SyncBadge } from "./revision-screen"
import { TemplateEditor } from "./template-editor"

export interface Route { coche: string | null; comprado: string | null; importado: string | null; id: string | null; plantilla: boolean; demo: boolean; modal?: boolean }

function readRoute(): Route {
    const p = new URLSearchParams(window.location.search)
    return {
        coche: p.get("coche"), comprado: p.get("comprado"), importado: p.get("importado"), id: p.get("id"),
        plantilla: p.get("plantilla") === "1", demo: p.get("demo") === "1" && demoAllowed(), modal: p.get("modal") === "1",
    }
}

function routeUrl(r: Route) {
    const p = new URLSearchParams()
    if (r.demo) p.set("demo", "1")
    if (r.plantilla) p.set("plantilla", "1")
    if (r.coche) p.set("coche", r.coche)
    if (r.comprado) p.set("comprado", r.comprado)
    if (r.importado) p.set("importado", r.importado)
    if (r.id) p.set("id", r.id)
    return `/revision?${p.toString()}`
}

const INDICATOR_STYLE: Record<string, string> = {
    sin_revision: "bg-muted text-muted-foreground",
    en_curso: "bg-primary/10 text-primary",
    ok: "bg-success text-success-foreground",
    revisar: "bg-warning text-warning-foreground",
    no_comprar: "bg-destructive text-white",
}

/** Sube al principio de lo que se esté desplazando (el modal o la página) */
export function scrollRevisionTop() {
    const box = document.querySelector("[data-revision-scroll]")
    if (box) box.scrollTo({ top: 0 })
    else window.scrollTo({ top: 0 })
}

/** Contenido compartido por el modal y la página */
function RevisionWorkspace({ route, go, backend, onExit, exitLabel }: {
    route: Route
    go: (patch: Partial<Route>, replace?: boolean) => void
    backend: RevisionBackend
    onExit: () => void
    exitLabel: string
}) {
    useEffect(() => {
        startAutoSync(backend)
        requestPersistentStorage()
    }, [backend])
    const hasCar = !!(route.coche || route.comprado || route.importado)
    return (
        <OwnerGate backend={backend}>
            {route.plantilla ? (
                <TemplateEditor backend={backend} onBack={() => (hasCar ? go({ plantilla: false }) : onExit())} />
            ) : route.id ? (
                <RevisionScreen
                    key={route.id}
                    id={route.id}
                    backend={backend}
                    compradoId={route.comprado}
                    onBack={() => go({ id: null })}
                    onDeleted={() => go({ id: null }, true)}
                />
            ) : hasCar ? (
                <CarRevisions route={route} backend={backend} onOpen={id => go({ id })} onTemplate={() => go({ plantilla: true })} onBack={onExit} backLabel={exitLabel} />
            ) : (
                <SavedRevisions demo={route.demo} onOpen={(r) => go({ id: r.id, coche: r.coche_claude_id, comprado: r.comprado_id, importado: r.importado_id ?? null })} onDemo={() => go({ coche: DEMO_CLAUDE_ID })} onExit={onExit} />
            )}
        </OwnerGate>
    )
}

/** Modal de la revisión de un coche (Operaciones → Comprados). Todo se guarda solo, también sin conexión. */
export function RevisionModal({ car, onClose, backend = supabaseBackend }: { car: (CarRef & { titulo?: string }) | null; onClose: () => void; backend?: RevisionBackend }) {
    const [route, setRoute] = useState<Route | null>(null)
    useEffect(() => {
        setRoute(car ? { coche: car.cocheClaudeId ?? null, comprado: car.compradoId ?? null, importado: car.importadoId ?? null, id: null, plantilla: false, demo: false } : null)
    }, [car])
    const go = useCallback((patch: Partial<Route>) => {
        setRoute(prev => (prev ? { ...prev, ...patch } : prev))
        setTimeout(scrollRevisionTop, 0)
    }, [])
    return (
        <Dialog open={!!car} onOpenChange={open => { if (!open) onClose() }}>
            <DialogContent
                showCloseButton={false}
                className="flex h-[100dvh] max-h-[100dvh] w-full max-w-full flex-col gap-0 overflow-hidden rounded-none p-0 sm:h-[92vh] sm:max-w-2xl sm:rounded-xl"
                onInteractOutside={e => e.preventDefault()}
            >
                <DialogTitle className="sr-only">Revisión del coche{car?.titulo ? ` · ${car.titulo}` : ""}</DialogTitle>
                <DialogDescription className="sr-only">Checklist de inspección del coche. Los cambios se guardan solos.</DialogDescription>
                <div data-revision-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                    {route && <RevisionWorkspace route={route} go={go} backend={backend} onExit={onClose} exitLabel="Cerrar" />}
                </div>
            </DialogContent>
        </Dialog>
    )
}

/** Página /revision (copia de seguridad sin red y pruebas) */
export function RevisionApp() {
    const [route, setRoute] = useState<Route | null>(null)
    useEffect(() => {
        setRoute(readRoute())
        const onPop = () => setRoute(readRoute())
        window.addEventListener("popstate", onPop)
        return () => window.removeEventListener("popstate", onPop)
    }, [])
    const backend: RevisionBackend | null = useMemo(() => (route ? (route.demo ? new DemoBackend(!!route.comprado) : supabaseBackend) : null), [route?.demo, route?.comprado])

    const go = useCallback((patch: Partial<Route>, replace = false) => {
        setRoute(prev => {
            const next = { ...(prev as Route), ...patch }
            const url = routeUrl(next)
            if (replace) window.history.replaceState(null, "", url)
            else window.history.pushState(null, "", url)
            window.scrollTo({ top: 0 })
            return next
        })
    }, [])

    if (!route || !backend) return <div className="flex min-h-screen items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>

    // Demo del modal (como desde Operaciones → Comprados): /revision?demo=1&modal=1
    if (route.demo && route.modal) return <DemoModal backend={backend} />

    const backToApp = () => {
        if (route.coche || route.comprado || route.importado) { go({ coche: null, comprado: null, importado: null, id: null }); return }
        window.location.href = "/?tab=management"
    }

    return (
        <main className="mx-auto min-h-screen max-w-2xl bg-background">
            <RevisionWorkspace route={route} go={go} backend={backend} onExit={backToApp} exitLabel="Volver" />
        </main>
    )
}

function DemoModal({ backend }: { backend: RevisionBackend }) {
    const [car, setCar] = useState<(CarRef & { titulo?: string }) | null>(null)
    return (
        <main className="space-y-3 p-4">
            <p className="text-sm text-muted-foreground">Demo del tablero de Comprados: tarjeta en «Negociando».</p>
            <button type="button" onClick={() => setCar({ importadoId: "00000000-0000-4000-8000-000000000d01", titulo: "Golf R (demo)" })} className="flex min-h-11 items-center gap-1.5 rounded-md border px-3 text-sm font-medium">
                <ClipboardCheck className="h-4 w-4" /> Revisión
            </button>
            <RevisionModal car={car} onClose={() => setCar(null)} backend={backend} />
        </main>
    )
}

/** Revisiones guardadas en este móvil (para abrirlas sin red si la app no carga) */
function SavedRevisions({ demo, onOpen, onDemo, onExit }: { demo: boolean; onOpen: (r: Revision) => void; onDemo: () => void; onExit: () => void }) {
    const [list, setList] = useState<Revision[] | null>(null)
    useEffect(() => {
        allSnapshots().then(s => setList(s.map(x => x.bundle.revision).sort((a, b) => (b.updated_at ?? b.fecha).localeCompare(a.updated_at ?? a.fecha))))
    }, [])
    return (
        <div className="pb-16">
            <header className="sticky top-0 z-20 flex items-center gap-1 border-b bg-background/95 px-1 py-1 backdrop-blur">
                <button type="button" onClick={onExit} className="inline-flex h-11 w-11 items-center justify-center rounded-md hover:bg-accent" aria-label="Volver a la app"><ArrowLeft className="h-5 w-5" /></button>
                <div className="min-w-0 flex-1">
                    <h1 className="text-base font-semibold">Revisiones guardadas en este móvil</h1>
                    <p className="text-xs text-muted-foreground">Funcionan sin conexión. Lo normal es abrirlas desde Comprados.</p>
                </div>
                <SyncBadge />
            </header>
            <div className="space-y-2 p-3">
                {list === null ? <div className="flex justify-center p-8"><Loader2 className="h-6 w-6 animate-spin" /></div>
                    : list.length === 0 ? <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">No hay revisiones guardadas en este móvil. Ábrelas una vez con conexión desde Operaciones → Comprados.</p>
                        : list.map(r => (
                            <button key={r.id} type="button" onClick={() => onOpen(r)} className="flex min-h-16 w-full items-center gap-3 rounded-lg border p-3 text-left hover:bg-accent">
                                <ClipboardCheck className="h-6 w-6 shrink-0 text-primary" />
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate font-medium">{r.titulo_coche ?? "Coche"}</span>
                                    <span className="block text-xs text-muted-foreground">{r.nombre} · {r.fecha.split("-").reverse().join("/")} · {r.porcentaje ?? 0} %</span>
                                </span>
                                {r.veredicto && <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold ${INDICATOR_STYLE[r.veredicto]}`}>{VERDICT_LABELS[r.veredicto]}</span>}
                            </button>
                        ))}
                {demo && <Button onClick={onDemo}>Abrir coche de ejemplo</Button>}
            </div>
        </div>
    )
}

/** Solo el dueño de «Guardados por Claude» (las tablas tienen las mismas reglas). Sin red se deja pasar: los datos son del móvil. */
function OwnerGate({ backend, children }: { backend: RevisionBackend; children: React.ReactNode }) {
    const online = useOnline()
    const [state, setState] = useState<"checking" | "ok" | "login" | "denied">("checking")
    useEffect(() => {
        let cancelled = false
        ;(async () => {
            const uid = await backend.userId().catch(() => null)
            if (!navigator.onLine) { if (!cancelled) setState("ok"); return }
            if (!uid) { if (!cancelled) setState("login"); return }
            try {
                const owner = await backend.isOwner()
                if (!cancelled) setState(owner ? "ok" : "denied")
            } catch { if (!cancelled) setState("ok") /* sin red de verdad: se usa la copia del móvil */ }
        })()
        return () => { cancelled = true }
    }, [backend, online])
    if (state === "checking") return <div className="flex min-h-screen items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
    if (state === "login") return <div className="space-y-3 p-6"><p>Inicia sesión para usar la revisión del coche.</p><Button onClick={() => { window.location.href = "/login" }}>Iniciar sesión</Button></div>
    if (state === "denied") return <div className="space-y-3 p-6"><p>La revisión del coche solo la puede usar el dueño de «Guardados por Claude».</p><Button variant="outline" onClick={() => { window.location.href = "/" }}>Volver</Button></div>
    return <>{children}</>
}

function CarRevisions({ route, backend, onOpen, onTemplate, onBack, backLabel }: { route: Route; backend: RevisionBackend; onOpen: (id: string) => void; onTemplate: () => void; onBack: () => void; backLabel: string }) {
    const online = useOnline()
    const ref: CarRef = useMemo(() => ({ cocheClaudeId: route.coche, compradoId: route.comprado, importadoId: route.importado }), [route.coche, route.comprado, route.importado])
    const key = carKey(ref)
    const [info, setInfo] = useState<CarInfo | null>(null)
    const [list, setList] = useState<Revision[] | null>(null)
    const [creating, setCreating] = useState(false)
    const [nombre, setNombre] = useState("Previa")
    const [fecha, setFecha] = useState(todayIso())
    const [error, setError] = useState<string | null>(null)

    const load = useCallback(async () => {
        setError(null)
        const cached = await getCachedCar(key)
        const local = await snapshotsForCar(ref)
        const merge = (server: Revision[]) => {
            const byId = new Map<string, Revision>(server.map(r => [r.id, r]))
            for (const r of local) if (!byId.has(r.id)) byId.set(r.id, r)
            // Lo del móvil va por delante (puede tener cambios aún sin enviar)
            for (const r of local) byId.set(r.id, { ...byId.get(r.id)!, ...r })
            return [...byId.values()].sort((a, b) => b.fecha.localeCompare(a.fecha) || (b.created_at ?? "").localeCompare(a.created_at ?? ""))
        }
        if (cached) { setInfo(cached.info); setList(merge(cached.revisiones)) }
        else if (local.length) setList(merge([]))
        if (!navigator.onLine) {
            if (!cached) { setInfo(prev => prev ?? { cocheClaudeId: ref.cocheClaudeId ?? null, compradoId: ref.compradoId ?? null, importadoId: ref.importadoId ?? null, titulo: local[0]?.titulo_coche ?? "Coche" }); setList(merge([])) }
            return
        }
        try {
            const car = await backend.carInfo(ref)
            if (!car) { setError("No se encuentra el coche (¿lo has borrado?)"); return }
            // Las de este coche en cualquiera de sus fases (Importación, Guardados, Comprados)
            const all = await backend.listRevisions({
                cocheClaudeId: car.cocheClaudeId ?? ref.cocheClaudeId, compradoId: car.compradoId ?? ref.compradoId, importadoId: car.importadoId ?? ref.importadoId,
            })
            setInfo(car)
            setList(merge(all))
            setCachedCar(key, { info: car, revisiones: all })
            // PDF de revisiones hechas antes de pasar a Comprados → a sus Documentos
            if (car.compradoId) backend.attachPendingPdfs(car.compradoId).then(n => { if (n) toast.success(`${n} informe(s) PDF copiados a los documentos del coche`) }).catch(() => { })
            // Plantilla al día en el móvil, para poder crear revisiones sin red
            backend.loadTemplate().then(setCachedTemplate).catch(() => { })
        } catch (e) {
            if (!cached && !local.length) setError((e as Error).message)
        }
    }, [backend, key, ref])
    useEffect(() => { load() }, [load, online])

    const create = async () => {
        if (!info) return
        setCreating(true)
        try {
            const uid = await backend.userId()
            if (!uid) throw new Error("Inicia sesión")
            let template = navigator.onLine ? await backend.loadTemplate().catch(() => null) : null
            if (template) setCachedTemplate(template)
            else template = await getCachedTemplate()
            if (!template?.length) throw new Error("No hay plantilla en este móvil: abre la revisión una vez con conexión")
            const bundle = bundleFromTemplate(template, { userId: uid, car: info, nombre, fecha })
            await putSnapshot({ id: bundle.revision.id, bundle, thumbs: {}, savedAt: new Date().toISOString() })
            await getOutbox().enqueue({ kind: "create", revisionId: bundle.revision.id, bundle })
            scheduleSync(100)
            onOpen(bundle.revision.id)
        } catch (e) {
            toast.error("No se pudo crear la revisión: " + (e as Error).message)
        } finally {
            setCreating(false)
        }
    }

    const indicator = revisionIndicator(list)

    return (
        <div className="pb-16">
            <header className="sticky top-0 z-20 flex items-center gap-1 border-b bg-background/95 px-1 py-1 backdrop-blur">
                <button type="button" onClick={onBack} className="inline-flex h-11 w-11 items-center justify-center rounded-md hover:bg-accent" aria-label={backLabel}>{backLabel === "Cerrar" ? <X className="h-5 w-5" /> : <ArrowLeft className="h-5 w-5" />}</button>
                <div className="min-w-0 flex-1">
                    <h1 className="truncate text-base font-semibold">Revisión del coche</h1>
                    <p className="truncate text-xs text-muted-foreground">{info?.titulo ?? "…"}</p>
                </div>
                <SyncBadge />
            </header>

            <div className="space-y-4 p-3">
                {error && <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
                {list && (
                    <p className="text-sm">
                        Estado: <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${INDICATOR_STYLE[indicator]}`} data-indicador={indicator}>{INDICATOR_LABELS[indicator]}</span>
                    </p>
                )}

                {list === null && !error ? <div className="flex justify-center p-8"><Loader2 className="h-6 w-6 animate-spin" /></div> : (
                    <ul className="space-y-2">
                        {(list ?? []).map(r => (
                            <li key={r.id}>
                                <button type="button" onClick={() => onOpen(r.id)} className="flex min-h-16 w-full items-center gap-3 rounded-lg border p-3 text-left hover:bg-accent" data-revision={r.id}>
                                    <ClipboardCheck className="h-6 w-6 shrink-0 text-primary" />
                                    <span className="min-w-0 flex-1">
                                        <span className="block font-medium">{r.nombre} · {r.fecha.split("-").reverse().join("/")}</span>
                                        <span className="block text-xs text-muted-foreground">{r.porcentaje ?? 0} % revisado{r.finalizada_en ? " · terminada" : ""}</span>
                                    </span>
                                    {r.veredicto && <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold ${INDICATOR_STYLE[r.veredicto]}`}>{VERDICT_LABELS[r.veredicto]}</span>}
                                </button>
                            </li>
                        ))}
                        {list?.length === 0 && <li className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Este coche aún no tiene revisiones.</li>}
                    </ul>
                )}

                <section className="space-y-3 rounded-lg border p-3">
                    <h2 className="font-semibold">Nueva revisión</h2>
                    <div className="grid grid-cols-2 gap-2">
                        {["Previa", "Entrega"].map(n => (
                            <button key={n} type="button" onClick={() => setNombre(n)} className={`min-h-11 rounded-md border-2 text-sm font-medium ${nombre === n ? "border-primary bg-primary/10" : "border-border"}`}>{n}</button>
                        ))}
                    </div>
                    <label className="block space-y-1 text-sm">
                        <span className="text-muted-foreground">Nombre</span>
                        <input value={nombre} onChange={e => setNombre(e.target.value)} maxLength={80} className="h-11 w-full rounded-md border bg-background px-3 text-[15px]" />
                    </label>
                    <label className="block space-y-1 text-sm">
                        <span className="text-muted-foreground">Fecha</span>
                        <input type="date" value={fecha} onChange={e => setFecha(e.target.value || todayIso())} className="h-11 w-full rounded-md border bg-background px-3 text-[15px]" />
                    </label>
                    <Button type="button" className="h-12 w-full" onClick={create} disabled={creating || !info || !nombre.trim()}>
                        {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Crear revisión
                    </Button>
                    {!online && <p className="text-xs text-muted-foreground">Sin conexión: se crea con la plantilla guardada en el móvil y se envía al volver la red.</p>}
                </section>

                <button type="button" onClick={onTemplate} className="inline-flex min-h-11 items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
                    <Settings2 className="h-4 w-4" /> Editar la plantilla de revisión
                </button>
            </div>
        </div>
    )
}
