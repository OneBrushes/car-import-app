"use client"
import { memo, useEffect, useRef, useState } from "react"
import { Camera, Check, Loader2, MessageSquarePlus, Minus, X } from "lucide-react"
import { toast } from "sonner"
import type { PointState, RevisionPoint } from "@/lib/revision-coche"

const STATE_BUTTONS: { state: Exclude<PointState, "pendiente">; label: string; on: string; icon: typeof Check }[] = [
    { state: "ok", label: "OK", on: "bg-success text-success-foreground border-success", icon: Check },
    { state: "fallo", label: "Fallo", on: "bg-destructive text-white border-destructive", icon: X },
    { state: "na", label: "N/A", on: "bg-slate-500 text-white border-slate-500", icon: Minus },
]

export interface PointRowProps {
    point: RevisionPoint
    thumbs: Record<string, string>
    onState: (id: string, estado: PointState) => void
    onNote: (id: string, nota: string) => void
    onCost: (id: string, coste: number | null) => void
    onPhotos: (id: string, files: File[]) => Promise<unknown>
    onOpenPhoto: (point: RevisionPoint, path: string) => void
}

/** Texto que se guarda solo al dejar de escribir (no en cada tecla) */
export function useDebouncedField(value: string, save: (v: string) => void, ms = 700) {
    const [text, setText] = useState(value)
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const latest = useRef(value)
    const dirty = useRef(false)
    // Siempre la última función de guardar (la del último render), no la del momento en que se empezó a escribir
    const saveRef = useRef(save)
    useEffect(() => { saveRef.current = save })
    useEffect(() => { if (!dirty.current) setText(value) }, [value])
    const flush = () => {
        if (timer.current) { clearTimeout(timer.current); timer.current = null }
        if (dirty.current) { dirty.current = false; saveRef.current(latest.current) }
    }
    const change = (v: string) => {
        setText(v)
        latest.current = v
        dirty.current = true
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(flush, ms)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => () => flush(), [])
    return { text, change, flush }
}

function PointRowInner({ point, thumbs, onState, onNote, onCost, onPhotos, onOpenPhoto }: PointRowProps) {
    const [open, setOpen] = useState(false)
    const [busy, setBusy] = useState(false)
    const fileRef = useRef<HTMLInputElement>(null)
    const note = useDebouncedField(point.nota ?? "", v => onNote(point.id, v))
    const showDetails = open || !!point.nota || point.fotos.length > 0 || point.estado === "fallo"

    const pick = async (files: FileList | null) => {
        if (!files?.length) return
        setBusy(true)
        try {
            await onPhotos(point.id, Array.from(files))
        } catch (e) {
            toast.error("No se pudo guardar la foto: " + ((e as Error).message ?? e))
        } finally {
            setBusy(false)
            if (fileRef.current) fileRef.current.value = ""
        }
    }

    const tone = point.estado === "fallo" ? "border-l-destructive bg-destructive/5" : point.estado === "ok" ? "border-l-success" : point.estado === "na" ? "border-l-slate-400" : point.clave ? "border-l-destructive/40" : "border-l-transparent"

    return (
        <li className={`border-b border-l-4 px-3 py-3 ${tone}`} data-point={point.id} data-estado={point.estado}>
            <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                    <p className="text-[15px] leading-snug">
                        {point.clave && <span className="mr-1.5 inline-block rounded bg-destructive px-1.5 py-px align-[1px] text-[10px] font-bold uppercase tracking-wide text-white">Clave</span>}
                        {point.texto}
                    </p>
                    {point.ayuda && <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{point.ayuda}</p>}
                </div>
                <button
                    type="button"
                    onClick={() => setOpen(v => !v)}
                    className={`-mr-1 -mt-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md hover:bg-accent ${point.nota || point.fotos.length ? "text-primary" : "text-muted-foreground"}`}
                    aria-label="Nota y fotos"
                    title="Nota y fotos"
                >
                    <MessageSquarePlus className="h-5 w-5" />
                </button>
            </div>

            <div className="mt-2 grid grid-cols-3 gap-2" role="group" aria-label="Estado del punto">
                {STATE_BUTTONS.map(b => {
                    const active = point.estado === b.state
                    const Icon = b.icon
                    return (
                        <button
                            key={b.state}
                            type="button"
                            aria-pressed={active}
                            onClick={() => onState(point.id, active ? "pendiente" : b.state)}
                            className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border-2 text-sm font-semibold transition-colors active:scale-[0.98] ${active ? b.on : "border-border bg-background text-foreground hover:bg-accent"}`}
                        >
                            <Icon className="h-4 w-4" /> {b.label}
                        </button>
                    )
                })}
            </div>

            {showDetails && (
                <div className="mt-2 space-y-2">
                    <textarea
                        value={note.text}
                        onChange={e => note.change(e.target.value)}
                        onBlur={note.flush}
                        rows={point.nota ? 2 : 1}
                        maxLength={2000}
                        placeholder={point.estado === "fallo" ? "Qué le pasa (para negociar)…" : "Nota (opcional)"}
                        className="w-full resize-y rounded-md border bg-background px-3 py-2 text-[15px] outline-none focus:ring-2 focus:ring-ring"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                        {point.fotos.map(path => (
                            <button key={path} type="button" onClick={() => onOpenPhoto(point, path)} className="h-14 w-14 overflow-hidden rounded-md border bg-muted" aria-label="Ver foto">
                                {thumbs[path] ? <img src={thumbs[path]} alt="" className="h-full w-full object-cover" /> : <span className="text-[10px] text-muted-foreground">foto</span>}
                            </button>
                        ))}
                        <button
                            type="button"
                            onClick={() => fileRef.current?.click()}
                            disabled={busy}
                            className="inline-flex h-14 min-w-14 items-center justify-center gap-1.5 rounded-md border-2 border-dashed px-3 text-sm text-muted-foreground hover:bg-accent disabled:opacity-60"
                        >
                            {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Camera className="h-5 w-5" />} {point.fotos.length ? "" : "Foto"}
                        </button>
                        <input ref={fileRef} type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={e => pick(e.target.files)} />
                    </div>
                    {point.estado === "fallo" && (
                        <CostInput value={point.coste_estimado} onChange={v => onCost(point.id, v)} />
                    )}
                </div>
            )}
        </li>
    )
}

export function CostInput({ value, onChange, compact }: { value: number | null; onChange: (v: number | null) => void; compact?: boolean }) {
    const field = useDebouncedField(value != null ? String(value) : "", v => {
        const n = v.trim() === "" ? null : Number(v.replace(/\./g, "").replace(",", "."))
        onChange(n != null && Number.isFinite(n) && n >= 0 ? Math.round(n) : null)
    })
    return (
        <label className={`flex items-center gap-2 text-sm ${compact ? "" : "text-muted-foreground"}`}>
            {!compact && <span>Coste estimado</span>}
            <input
                type="text"
                inputMode="numeric"
                value={field.text}
                onChange={e => field.change(e.target.value.replace(/[^\d.,]/g, ""))}
                onBlur={field.flush}
                placeholder="0"
                aria-label="Coste estimado en euros"
                className="tabular h-11 w-28 rounded-md border bg-background px-3 text-right text-[15px] text-foreground outline-none focus:ring-2 focus:ring-ring"
            />
            <span>€</span>
        </label>
    )
}

export const PointRow = memo(PointRowInner)
