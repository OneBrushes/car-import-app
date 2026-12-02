"use client"
import { useCallback, useMemo, useState } from "react"
import { ArrowLeft, ChevronDown, CloudOff, CloudUpload, Loader2, RefreshCw, Trash2, TriangleAlert, Wifi, X } from "lucide-react"
import { toast } from "sonner"
import {
    VERDICT_LABELS, computeVerdict, revisionStats, sortPoints, type PointState, type RevisionPoint,
} from "@/lib/revision-coche"
import { OUTBOX_WARN_BYTES } from "@/lib/revision-offline"
import { formatBytes } from "@/lib/car-documents"
import type { RevisionBackend } from "@/lib/revision-api"
import { getOutbox, scheduleSync, useSyncStatus } from "@/lib/revision-sync"
import { PointRow, useDebouncedField } from "./point-row"
import { MeasuresPanel } from "./measures-panel"
import { ResultPanel } from "./result-panel"
import { useRevision } from "./use-revision"

type Filter = "todos" | "pendientes" | "fallos" | "clave"
type Tab = "checklist" | "mediciones" | "resultado"
const FILTERS: { id: Filter; label: string }[] = [
    { id: "todos", label: "Todos" },
    { id: "pendientes", label: "Pendientes" },
    { id: "fallos", label: "Fallos" },
    { id: "clave", label: "Clave" },
]
const VERDICT_PILL = { ok: "bg-success text-success-foreground", revisar: "bg-warning text-warning-foreground", no_comprar: "bg-destructive text-white" }

export function SyncBadge() {
    const s = useSyncStatus()
    const [open, setOpen] = useState(false)
    const big = s.bytes > OUTBOX_WARN_BYTES
    let content
    if (s.failed) content = <span className="inline-flex items-center gap-1 text-destructive"><TriangleAlert className="h-4 w-4" /> Error al guardar</span>
    else if (!s.online) content = <span className="inline-flex items-center gap-1 text-warning"><CloudOff className="h-4 w-4" /> Sin red{s.pending ? ` · ${s.pending} sin sincronizar` : ""}</span>
    else if (s.syncing) content = <span className="inline-flex items-center gap-1 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Sincronizando…</span>
    else if (s.pending) content = <span className="inline-flex items-center gap-1 text-warning"><CloudUpload className="h-4 w-4" /> {s.pending} sin sincronizar</span>
    else content = <span className="inline-flex items-center gap-1 text-success"><Wifi className="h-4 w-4" /> Guardado</span>
    return (
        <div className="relative">
            <button type="button" onClick={() => setOpen(v => !v)} className="min-h-11 rounded-md px-2 text-xs font-medium" data-sync={s.pending ? "pendiente" : "ok"} aria-live="polite">
                {content}
            </button>
            {big && <p className="absolute right-0 top-full z-30 w-64 rounded-md bg-destructive px-2 py-1 text-xs text-white shadow">Hay {formatBytes(s.bytes)} de fotos sin subir. Busca cobertura o wifi antes de seguir haciendo fotos.</p>}
            {open && (
                <div className="absolute right-0 top-full z-40 mt-1 w-72 space-y-2 rounded-lg border bg-popover p-3 text-sm shadow-lg">
                    <p>{s.pending ? `${s.pending} cambio(s) guardados en el móvil pendientes de enviar${s.bytes ? ` (${formatBytes(s.bytes)} de fotos)` : ""}.` : "Todo enviado al servidor."}</p>
                    {!s.online && <p className="text-muted-foreground">Se enviarán solos al volver la conexión. Puedes cerrar la app: no se pierde nada.</p>}
                    {s.lastError && <p className="text-destructive">Último error: {s.lastError}</p>}
                    <div className="flex gap-2">
                        <button type="button" className="min-h-11 flex-1 rounded-md border px-2" onClick={async () => { await getOutbox().retryFailed(); scheduleSync(0) }}>
                            <RefreshCw className="mr-1 inline h-4 w-4" /> Reintentar
                        </button>
                        <button type="button" className="min-h-11 rounded-md border px-3" onClick={() => setOpen(false)}>Cerrar</button>
                    </div>
                </div>
            )}
        </div>
    )
}

function SectionNotes({ value, onSave }: { value: string; onSave: (v: string) => void }) {
    const f = useDebouncedField(value, onSave)
    return (
        <textarea
            value={f.text}
            onChange={e => f.change(e.target.value)}
            onBlur={f.flush}
            rows={2}
            maxLength={4000}
            placeholder="Notas de la sección"
            className="w-full resize-y rounded-md border bg-background px-3 py-2 text-[15px] outline-none focus:ring-2 focus:ring-ring"
        />
    )
}

export function RevisionScreen({ id, backend, compradoId, onBack, onDeleted }: {
    id: string
    backend: RevisionBackend
    compradoId: string | null
    onBack: () => void
    onDeleted: () => void
}) {
    const rev = useRevision(id, backend)
    const sync = useSyncStatus()
    const [tab, setTab] = useState<Tab>("checklist")
    const [filter, setFilter] = useState<Filter>("todos")
    const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
    const [viewer, setViewer] = useState<{ point: RevisionPoint; path: string; url: string } | null>(null)
    const { bundle } = rev

    const onState = useCallback((pid: string, estado: PointState) => { rev.updatePoint(pid, { estado }) }, [rev.updatePoint])
    const onNote = useCallback((pid: string, nota: string) => { rev.updatePoint(pid, { nota }) }, [rev.updatePoint])
    const onCost = useCallback((pid: string, coste: number | null) => { rev.updatePoint(pid, { coste_estimado: coste }) }, [rev.updatePoint])
    const onPhotos = useCallback(async (pid: string, files: File[]) => {
        // La miniatura que aparece ya confirma la foto (sin avisos que tapen los puntos)
        await rev.addPhotos(pid, files)
    }, [rev.addPhotos])
    const onOpenPhoto = useCallback(async (point: RevisionPoint, path: string) => {
        setViewer({ point, path, url: rev.thumbs[path] ?? "" })
        const url = await rev.photoUrl(path)
        setViewer(v => (v && v.path === path ? { ...v, url } : v))
    }, [rev.photoUrl, rev.thumbs])

    const stats = useMemo(() => (bundle ? revisionStats(bundle.puntos) : null), [bundle])
    const verdict = useMemo(() => (bundle ? computeVerdict(bundle.revision, bundle.puntos) : null), [bundle])
    const grouped = useMemo(() => {
        if (!bundle) return []
        const pts = sortPoints(bundle)
        return [...bundle.secciones].sort((a, b) => a.orden - b.orden).map(s => {
            const all = pts.filter(p => p.seccion_id === s.id)
            const visible = all.filter(p =>
                filter === "todos" ? true : filter === "pendientes" ? p.estado === "pendiente" : filter === "fallos" ? p.estado === "fallo" : p.clave)
            return { s, all, visible, done: all.filter(p => p.estado !== "pendiente").length, fails: all.filter(p => p.estado === "fallo").length }
        })
    }, [bundle, filter])

    if (rev.state === "loading") return <div className="flex min-h-[60vh] items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
    if (rev.state !== "ready" || !bundle || !stats || !verdict) {
        return (
            <div className="space-y-4 p-4">
                <button type="button" onClick={onBack} className="inline-flex min-h-11 items-center gap-1 text-sm"><ArrowLeft className="h-4 w-4" /> Volver</button>
                <p className="rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm">
                    {rev.state === "missing"
                        ? (sync.online ? "Esta revisión no existe o se ha borrado." : "Esta revisión no está guardada en este móvil y no hay conexión. Ábrela una vez con conexión para poder usarla sin red.")
                        : `No se pudo cargar la revisión: ${rev.error}`}
                </p>
                <button type="button" className="min-h-11 rounded-md border px-4" onClick={() => rev.reload()}>Reintentar</button>
            </div>
        )
    }

    const r = bundle.revision
    const del = async () => {
        if (!sync.online) { toast.error("Para borrar una revisión hace falta conexión"); return }
        if (!confirm(`¿Borrar la revisión «${r.nombre}» del ${r.fecha}? Se borran sus puntos, notas y fotos.`)) return
        try {
            await backend.deleteRevision(r.id)
            await getOutbox().discard(r.id)
            const { STORE_SNAPSHOTS, idbRequest } = await import("@/lib/revision-offline")
            await idbRequest(STORE_SNAPSHOTS, "readwrite", s => s.delete(r.id)).catch(() => { })
            toast.success("Revisión borrada")
            onDeleted()
        } catch (e) {
            toast.error("No se pudo borrar: " + (e as Error).message)
        }
    }

    return (
        <div className="pb-24">
            {/* Cabecera fija: progreso y puntos clave */}
            <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/85">
                <div className="flex items-center gap-1 px-1 pt-1">
                    <button type="button" onClick={onBack} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md hover:bg-accent" aria-label="Volver"><ArrowLeft className="h-5 w-5" /></button>
                    <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold leading-tight">{r.titulo_coche}</p>
                        <p className="truncate text-xs text-muted-foreground">{r.nombre} · {r.fecha.split("-").reverse().join("/")}</p>
                    </div>
                    <SyncBadge />
                </div>
                <div className="px-3 pb-2">
                    <div className="flex items-center gap-2 text-xs">
                        <span className="tabular font-semibold" data-porcentaje={stats.porcentaje}>{stats.porcentaje} % revisado</span>
                        <span className={`tabular rounded-full px-2 py-0.5 font-semibold ${stats.clavesPendientes ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground"}`} data-claves-pendientes={stats.clavesPendientes}>
                            {stats.clavesPendientes} clave sin revisar
                        </span>
                        <span className={`tabular rounded-full px-2 py-0.5 font-semibold ${stats.clavesFallo ? "bg-destructive text-white" : "bg-muted text-muted-foreground"}`} data-claves-fallo={stats.clavesFallo}>
                            {stats.clavesFallo} clave en Fallo
                        </span>
                        <span className={`ml-auto shrink-0 rounded-full px-2 py-0.5 font-bold ${VERDICT_PILL[verdict.veredicto]}`}>{VERDICT_LABELS[verdict.veredicto]}</span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary transition-all" style={{ width: `${stats.porcentaje}%` }} /></div>
                </div>
                <nav className="grid grid-cols-3 border-t text-sm font-medium" aria-label="Partes de la revisión">
                    {(["checklist", "mediciones", "resultado"] as Tab[]).map(t => (
                        <button key={t} type="button" onClick={() => { setTab(t); const box = document.querySelector("[data-revision-scroll]"); if (box) box.scrollTo({ top: 0 }); else window.scrollTo({ top: 0 }) }}
                            className={`min-h-11 border-b-2 ${tab === t ? "border-primary text-foreground" : "border-transparent text-muted-foreground"}`}>
                            {t === "checklist" ? `Checklist` : t === "mediciones" ? "Km y pintura" : `Resultado${stats.fallos ? ` (${stats.fallos})` : ""}`}
                        </button>
                    ))}
                </nav>
                {tab === "checklist" && (
                    <div className="flex gap-1.5 overflow-x-auto border-t px-2 py-1.5" role="tablist" aria-label="Filtro">
                        {FILTERS.map(f => (
                            <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}
                                className={`min-h-11 shrink-0 rounded-full px-4 text-sm font-medium ${filter === f.id ? "bg-foreground text-background" : "bg-muted text-foreground"}`}>
                                {f.label}{f.id === "pendientes" ? ` (${stats.total - stats.revisados})` : f.id === "fallos" ? ` (${stats.fallos})` : ""}
                            </button>
                        ))}
                    </div>
                )}
            </header>

            {rev.source === "local" && sync.online === false && (
                <p className="mx-3 mt-2 rounded-md bg-warning/10 px-3 py-2 text-xs text-warning">Sin conexión: trabajas con la copia del móvil. Los cambios se envían solos al volver la red.</p>
            )}

            {tab === "checklist" && (
                <div>
                    {grouped.map(({ s, all, visible, done, fails }) => {
                        if (filter !== "todos" && !visible.length) return null
                        const isCollapsed = collapsed[s.id] ?? false
                        return (
                            <section key={s.id} className="border-b" data-seccion={s.titulo}>
                                <button type="button" onClick={() => setCollapsed(c => ({ ...c, [s.id]: !isCollapsed }))}
                                    className="flex min-h-12 w-full items-center gap-2 bg-muted/60 px-3 py-2 text-left" aria-expanded={!isCollapsed}>
                                    <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${isCollapsed ? "-rotate-90" : ""}`} />
                                    <span className="min-w-0 flex-1 text-[15px] font-semibold leading-tight">{s.titulo}</span>
                                    {fails > 0 && <span className="rounded-full bg-destructive px-2 py-0.5 text-xs font-bold text-white">{fails} fallo{fails > 1 ? "s" : ""}</span>}
                                    <span className={`tabular text-xs ${done === all.length ? "font-semibold text-success" : "text-muted-foreground"}`}>{done}/{all.length}</span>
                                </button>
                                {!isCollapsed && (
                                    <>
                                        <ul>
                                            {visible.map(p => (
                                                <PointRow key={p.id} point={p} thumbs={rev.thumbs} onState={onState} onNote={onNote} onCost={onCost} onPhotos={onPhotos} onOpenPhoto={onOpenPhoto} />
                                            ))}
                                        </ul>
                                        {filter === "todos" && (
                                            <div className="px-3 py-3"><SectionNotes value={s.notas ?? ""} onSave={v => rev.updateSection(s.id, { notas: v })} /></div>
                                        )}
                                    </>
                                )}
                            </section>
                        )
                    })}
                    {filter !== "todos" && grouped.every(g => !g.visible.length) && (
                        <p className="p-6 text-center text-sm text-muted-foreground">No hay puntos con este filtro.</p>
                    )}
                </div>
            )}

            {tab === "mediciones" && <MeasuresPanel revision={r} onUpdate={rev.updateRevision} />}
            {tab === "resultado" && (
                <>
                    <ResultPanel bundle={bundle} rev={rev} backend={backend} online={sync.online} compradoId={compradoId} />
                    <div className="px-3 pt-6">
                        <button type="button" onClick={del} className="inline-flex min-h-11 items-center gap-1.5 text-sm text-destructive"><Trash2 className="h-4 w-4" /> Borrar esta revisión</button>
                    </div>
                </>
            )}

            {viewer && (
                <div className="fixed inset-0 z-50 flex flex-col bg-black/95" role="dialog" aria-label="Foto">
                    <div className="flex items-center justify-between p-2 text-white">
                        <p className="min-w-0 flex-1 truncate px-2 text-sm">{viewer.point.texto}</p>
                        <button type="button" className="inline-flex h-11 items-center gap-1 rounded-md px-3 text-sm text-red-300" onClick={async () => {
                            if (!confirm("¿Quitar esta foto?")) return
                            await rev.removePhoto(viewer.point.id, viewer.path)
                            setViewer(null)
                        }}><Trash2 className="h-4 w-4" /> Quitar</button>
                        <button type="button" className="inline-flex h-11 w-11 items-center justify-center" onClick={() => setViewer(null)} aria-label="Cerrar"><X className="h-6 w-6" /></button>
                    </div>
                    <div className="flex flex-1 items-center justify-center overflow-auto p-2">
                        {viewer.url ? <img src={viewer.url} alt="" className="max-h-full max-w-full object-contain" /> : <Loader2 className="h-8 w-8 animate-spin text-white" />}
                    </div>
                </div>
            )}
        </div>
    )
}
