"use client"
// «Plantilla de revisión»: secciones y puntos que se copian al crear una revisión nueva.
// Los cambios no afectan a las revisiones ya creadas (cada una guarda su copia).
import { useCallback, useEffect, useState } from "react"
import { ArrowDown, ArrowLeft, ArrowUp, ChevronDown, Loader2, Plus } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { newId, type RevisionBackend, type TemplatePoint, type TemplateSection } from "@/lib/revision-api"
import { setCachedTemplate } from "@/lib/revision-local"
import { useOnline } from "@/lib/revision-sync"
import { useDebouncedField } from "./point-row"

function Field({ value, onSave, placeholder, multiline, max, label }: { value: string; onSave: (v: string) => void; placeholder?: string; multiline?: boolean; max: number; label: string }) {
    const f = useDebouncedField(value, onSave, 900)
    const cls = "w-full rounded-md border bg-background px-3 py-2 text-[15px] outline-none focus:ring-2 focus:ring-ring"
    return multiline
        ? <textarea aria-label={label} value={f.text} onChange={e => f.change(e.target.value)} onBlur={f.flush} rows={1} maxLength={max} placeholder={placeholder} className={`${cls} resize-y text-sm`} />
        : <input aria-label={label} value={f.text} onChange={e => f.change(e.target.value)} onBlur={f.flush} maxLength={max} placeholder={placeholder} className={`${cls} min-h-11`} />
}

export function TemplateEditor({ backend, onBack }: { backend: RevisionBackend; onBack: () => void }) {
    const online = useOnline()
    const [sections, setSections] = useState<TemplateSection[] | null>(null)
    const [open, setOpen] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)

    const load = useCallback(async () => {
        try {
            const t = await backend.loadTemplate(true)
            setSections(t)
            setCachedTemplate(t.filter(s => s.activa).map(s => ({ ...s, puntos: s.puntos.filter(p => p.activo) })))
        } catch (e) { setError((e as Error).message) }
    }, [backend])
    useEffect(() => { load() }, [load])

    const run = async (fn: () => Promise<void>) => {
        try { await fn() } catch (e) { toast.error("No se pudo guardar: " + (e as Error).message); load() }
    }

    const saveSection = (s: TemplateSection) => run(async () => {
        if (!s.titulo.trim()) throw new Error("La sección necesita un título")
        const { puntos, ...row } = s
        await backend.saveTemplateSection({ ...row, titulo: row.titulo.trim() })
        setSections(prev => prev && prev.map(x => (x.id === s.id ? s : x)))
    })
    const savePoint = (p: TemplatePoint) => run(async () => {
        if (!p.texto.trim()) throw new Error("El punto necesita un texto")
        const row = { ...p, texto: p.texto.trim(), ayuda: p.ayuda?.trim() || null }
        await backend.saveTemplatePoint(row)
        setSections(prev => prev && prev.map(s => (s.id === p.seccion_id ? { ...s, puntos: s.puntos.map(x => (x.id === p.id ? row : x)) } : s)))
    })

    /** Sube o baja una sección o un punto (intercambia el orden con el vecino) */
    const moveSection = (i: number, dir: -1 | 1) => run(async () => {
        if (!sections) return
        const list = [...sections].sort((a, b) => a.orden - b.orden)
        const j = i + dir
        if (j < 0 || j >= list.length) return
        const renum = list.map((s, k) => ({ ...s, orden: k + 1 }))
        ;[renum[i], renum[j]] = [{ ...renum[j], orden: i + 1 }, { ...renum[i], orden: j + 1 }]
        for (const s of renum) { const { puntos, ...row } = s; if (sections.find(x => x.id === s.id)?.orden !== s.orden) await backend.saveTemplateSection(row) }
        setSections(renum)
    })
    const movePoint = (s: TemplateSection, i: number, dir: -1 | 1) => run(async () => {
        const list = [...s.puntos].sort((a, b) => a.orden - b.orden)
        const j = i + dir
        if (j < 0 || j >= list.length) return
        const renum = list.map((p, k) => ({ ...p, orden: k + 1 }))
        ;[renum[i], renum[j]] = [{ ...renum[j], orden: i + 1 }, { ...renum[i], orden: j + 1 }]
        for (const p of renum) if (s.puntos.find(x => x.id === p.id)?.orden !== p.orden) await backend.saveTemplatePoint(p)
        setSections(prev => prev && prev.map(x => (x.id === s.id ? { ...x, puntos: renum } : x)))
    })

    const addSection = () => run(async () => {
        const orden = (sections?.reduce((m, s) => Math.max(m, s.orden), 0) ?? 0) + 1
        const s: TemplateSection = { id: newId(), orden, titulo: "Sección nueva", activa: true, puntos: [] }
        await backend.saveTemplateSection({ id: s.id, orden, titulo: s.titulo, activa: true })
        setSections(prev => [...(prev ?? []), s])
        setOpen(s.id)
    })
    const addPoint = (s: TemplateSection) => run(async () => {
        const p: TemplatePoint = { id: newId(), seccion_id: s.id, orden: s.puntos.reduce((m, x) => Math.max(m, x.orden), 0) + 1, texto: "Punto nuevo", ayuda: null, clave: false, activo: true }
        await backend.saveTemplatePoint(p)
        setSections(prev => prev && prev.map(x => (x.id === s.id ? { ...x, puntos: [...x.puntos, p] } : x)))
    })

    return (
        <div className="pb-24">
            <header className="sticky top-0 z-20 flex items-center gap-1 border-b bg-background/95 px-1 py-1 backdrop-blur">
                <button type="button" onClick={onBack} className="inline-flex h-11 w-11 items-center justify-center rounded-md hover:bg-accent" aria-label="Volver"><ArrowLeft className="h-5 w-5" /></button>
                <div className="min-w-0 flex-1">
                    <h1 className="text-base font-semibold">Plantilla de revisión</h1>
                    <p className="text-xs text-muted-foreground">Se copia al crear cada revisión. Las ya creadas no cambian.</p>
                </div>
            </header>
            {!online && <p className="m-3 rounded-md bg-warning/10 p-3 text-sm text-warning">Sin conexión: la plantilla solo se puede editar con red.</p>}
            {error && <p className="m-3 rounded-md bg-destructive/10 p-3 text-sm text-destructive">No se pudo cargar: {error}</p>}
            {!sections && !error && <div className="flex justify-center p-10"><Loader2 className="h-6 w-6 animate-spin" /></div>}
            {sections && (
                <fieldset disabled={!online} className="space-y-2 p-3">
                    {[...sections].sort((a, b) => a.orden - b.orden).map((s, i, arr) => {
                        const isOpen = open === s.id
                        const pts = [...s.puntos].sort((a, b) => a.orden - b.orden)
                        return (
                            <div key={s.id} className={`rounded-lg border ${s.activa ? "" : "opacity-60"}`}>
                                <div className="flex items-center gap-1 p-1.5">
                                    <button type="button" onClick={() => setOpen(isOpen ? null : s.id)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-1 text-left" aria-expanded={isOpen}>
                                        <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${isOpen ? "" : "-rotate-90"}`} />
                                        <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{s.titulo}</span>
                                        <span className="tabular text-xs text-muted-foreground">{s.puntos.filter(p => p.activo).length}/{s.puntos.length}</span>
                                    </button>
                                    <button type="button" className="inline-flex h-11 w-9 items-center justify-center rounded-md hover:bg-accent disabled:opacity-30" disabled={i === 0} onClick={() => moveSection(i, -1)} aria-label="Subir sección"><ArrowUp className="h-4 w-4" /></button>
                                    <button type="button" className="inline-flex h-11 w-9 items-center justify-center rounded-md hover:bg-accent disabled:opacity-30" disabled={i === arr.length - 1} onClick={() => moveSection(i, 1)} aria-label="Bajar sección"><ArrowDown className="h-4 w-4" /></button>
                                </div>
                                {isOpen && (
                                    <div className="space-y-3 border-t p-3">
                                        <Field label="Título de la sección" value={s.titulo} max={200} onSave={v => saveSection({ ...s, titulo: v })} />
                                        <label className="flex min-h-11 items-center justify-between gap-2 text-sm">
                                            <span>Sección activa</span>
                                            <Switch checked={s.activa} onCheckedChange={v => saveSection({ ...s, activa: v })} />
                                        </label>
                                        <ul className="space-y-2">
                                            {pts.map((p, k) => (
                                                <li key={p.id} className={`space-y-2 rounded-md border p-2 ${p.activo ? "" : "opacity-60"}`}>
                                                    <Field label="Texto del punto" value={p.texto} max={500} onSave={v => savePoint({ ...p, texto: v })} />
                                                    <Field label="Ayuda" value={p.ayuda ?? ""} max={1000} multiline placeholder="Ayuda (opcional)" onSave={v => savePoint({ ...p, ayuda: v })} />
                                                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                                                        <label className="flex min-h-11 items-center gap-2 text-sm"><Switch checked={p.clave} onCheckedChange={v => savePoint({ ...p, clave: v })} /> Clave</label>
                                                        <label className="flex min-h-11 items-center gap-2 text-sm"><Switch checked={p.activo} onCheckedChange={v => savePoint({ ...p, activo: v })} /> Activo</label>
                                                        <span className="ml-auto flex">
                                                            <button type="button" className="inline-flex h-11 w-11 items-center justify-center rounded-md hover:bg-accent disabled:opacity-30" disabled={k === 0} onClick={() => movePoint(s, k, -1)} aria-label="Subir punto"><ArrowUp className="h-4 w-4" /></button>
                                                            <button type="button" className="inline-flex h-11 w-11 items-center justify-center rounded-md hover:bg-accent disabled:opacity-30" disabled={k === pts.length - 1} onClick={() => movePoint(s, k, 1)} aria-label="Bajar punto"><ArrowDown className="h-4 w-4" /></button>
                                                        </span>
                                                    </div>
                                                </li>
                                            ))}
                                        </ul>
                                        <Button type="button" variant="outline" className="h-11 w-full" onClick={() => addPoint(s)}><Plus className="h-4 w-4" /> Añadir punto</Button>
                                    </div>
                                )}
                            </div>
                        )
                    })}
                    <Button type="button" className="h-12 w-full" onClick={addSection}><Plus className="h-4 w-4" /> Añadir sección</Button>
                </fieldset>
            )}
        </div>
    )
}
