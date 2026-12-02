"use client"
// Indicador de la revisión en las listas de coches (Guardados por Claude y Comprados) y botón «Revisión del coche».
import { useCallback, useEffect, useState } from "react"
import { ClipboardCheck } from "lucide-react"
import { supabase } from "@/lib/supabase"
import { INDICATOR_LABELS, REVISIONS_TABLE, revisionIndicator, type Revision, type RevisionIndicator } from "@/lib/revision-coche"

type Row = Pick<Revision, "coche_claude_id" | "comprado_id" | "importado_id" | "fecha" | "created_at" | "veredicto" | "finalizada_en">

export interface RevisionIndicators {
    /** El usuario puede usar las revisiones (dueño de Claude y tablas creadas) */
    available: boolean
    forCar: (ref: { cocheClaudeId?: string | null; compradoId?: string | null; importadoId?: string | null }) => RevisionIndicator
    reload: () => void
}

/** Una sola consulta para toda la lista. Si no es el dueño o aún no se ha ejecutado el SQL, no enseña nada. */
export function useRevisionIndicators(enabled = true): RevisionIndicators {
    const [rows, setRows] = useState<Row[]>([])
    const [available, setAvailable] = useState(false)
    const load = useCallback(async () => {
        if (!enabled) return
        const owner = await supabase.rpc("is_claude_owner")
        if (owner.error || owner.data !== true) { setAvailable(false); return }
        const { data, error } = await supabase.from(REVISIONS_TABLE).select("coche_claude_id, comprado_id, importado_id, fecha, created_at, veredicto, finalizada_en")
        if (error) { setAvailable(false); return }
        setRows((data ?? []) as Row[])
        setAvailable(true)
    }, [enabled])
    useEffect(() => { load() }, [load])
    // Al volver a la pestaña (p. ej. desde la página de revisión) se actualiza
    useEffect(() => {
        const on = () => { if (document.visibilityState === "visible") load() }
        document.addEventListener("visibilitychange", on)
        window.addEventListener("pageshow", on)
        return () => { document.removeEventListener("visibilitychange", on); window.removeEventListener("pageshow", on) }
    }, [load])
    const forCar = useCallback((ref: { cocheClaudeId?: string | null; compradoId?: string | null; importadoId?: string | null }) =>
        revisionIndicator(rows.filter(r => (ref.cocheClaudeId && r.coche_claude_id === ref.cocheClaudeId) || (ref.compradoId && r.comprado_id === ref.compradoId)
            || (ref.importadoId && r.importado_id === ref.importadoId))), [rows])
    return { available, forCar, reload: load }
}

const STYLE: Record<RevisionIndicator, string> = {
    sin_revision: "bg-background/90 text-muted-foreground border border-border",
    en_curso: "bg-primary text-primary-foreground",
    ok: "bg-success text-success-foreground",
    revisar: "bg-warning text-warning-foreground",
    no_comprar: "bg-destructive text-white",
}
const ICON: Record<RevisionIndicator, string> = { sin_revision: "○", en_curso: "◐", ok: "✓", revisar: "!", no_comprar: "✕" }

export function RevisionBadge({ indicator, className = "" }: { indicator: RevisionIndicator; className?: string }) {
    return (
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold shadow-sm ${STYLE[indicator]} ${className}`} title="Revisión del coche" data-indicador-revision={indicator}>
            <span aria-hidden>{ICON[indicator]}</span> {INDICATOR_LABELS[indicator]}
        </span>
    )
}

export const revisionHref = (ref: { cocheClaudeId?: string | null; compradoId?: string | null }) => {
    const p = new URLSearchParams()
    if (ref.cocheClaudeId) p.set("coche", ref.cocheClaudeId)
    if (ref.compradoId) p.set("comprado", ref.compradoId)
    return `/revision?${p.toString()}`
}

/** Enlace normal (carga la página entera): así la página de revisión queda en la caché para usarla sin red */
export function RevisionButton({ cocheClaudeId, compradoId, indicator, className = "" }: { cocheClaudeId?: string | null; compradoId?: string | null; indicator: RevisionIndicator; className?: string }) {
    return (
        <a
            href={revisionHref({ cocheClaudeId, compradoId })}
            className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md border bg-background px-3 text-sm font-medium transition-colors hover:bg-accent ${className}`}
        >
            <ClipboardCheck className="h-4 w-4" /> Revisión del coche
            {indicator !== "sin_revision" && <RevisionBadge indicator={indicator} className="ml-1 shadow-none" />}
        </a>
    )
}
