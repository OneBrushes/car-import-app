"use client"
import { useState } from "react"
import { AlertTriangle, ClipboardPaste, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
    THICKNESS_LABELS, THICKNESS_PAIR_DIFF, THICKNESS_PARTS, formatKm, kmAlerts, parseKm, parseXtoolLine, thicknessLevel, thicknessPairDiffs,
    type Revision, type Thickness, type ThicknessPart, type XtoolReading,
} from "@/lib/revision-coche"
import { useDebouncedField } from "./point-row"

type Update = (patch: Partial<Pick<Revision, "km_cuadro" | "xtool_km" | "espesor">>) => void

const inputCls = "tabular h-11 w-full rounded-md border bg-background px-3 text-[15px] outline-none focus:ring-2 focus:ring-ring"

function KmField({ value, onSave, label, invalid }: { value: number | null; onSave: (v: number | null) => void; label: string; invalid?: boolean }) {
    const f = useDebouncedField(value != null ? value.toLocaleString("es-ES") : "", v => onSave(parseKm(v)))
    return (
        <input
            type="text"
            inputMode="numeric"
            aria-label={label}
            value={f.text}
            onChange={e => f.change(e.target.value.replace(/[^\d.\s]/g, ""))}
            onBlur={f.flush}
            placeholder="km"
            className={`${inputCls} text-right ${invalid ? "border-destructive bg-destructive/10 text-destructive font-semibold ring-1 ring-destructive" : ""}`}
        />
    )
}

function TextField({ value, onSave, label }: { value: string; onSave: (v: string) => void; label: string }) {
    const f = useDebouncedField(value, onSave)
    return <input type="text" aria-label={label} value={f.text} onChange={e => f.change(e.target.value)} onBlur={f.flush} placeholder="Centralita" className={inputCls} maxLength={80} />
}

export function MeasuresPanel({ revision, onUpdate }: { revision: Revision; onUpdate: Update }) {
    const [paste, setPaste] = useState("")
    const [pasteOpen, setPasteOpen] = useState(false)
    const lecturas = revision.xtool_km ?? []
    const malos = new Set(kmAlerts(revision.km_cuadro, lecturas))

    const setLecturas = (next: XtoolReading[]) => onUpdate({ xtool_km: next })
    const addPasted = () => {
        const parsed = paste.split(/\r?\n/).map(parseXtoolLine).filter((x): x is XtoolReading => !!x)
        if (parsed.length) setLecturas([...lecturas, ...parsed])
        setPaste("")
        setPasteOpen(false)
    }

    return (
        <div className="space-y-6 p-3">
            <section className="space-y-3">
                <h3 className="text-base font-semibold">Kilometraje</h3>
                <label className="block space-y-1">
                    <span className="text-sm text-muted-foreground">Km del cuadro</span>
                    <KmField value={revision.km_cuadro} onSave={v => onUpdate({ km_cuadro: v })} label="Km del cuadro" />
                </label>

                <div className="space-y-2">
                    <div className="flex items-baseline justify-between">
                        <span className="text-sm text-muted-foreground">Km leídos con la XTOOL D8S</span>
                        <span className="text-xs text-muted-foreground">p. ej. «17 Cuadro», «01 Motor»</span>
                    </div>
                    {lecturas.map((l, i) => {
                        const bad = malos.has(l)
                        return (
                            <div key={i} className="space-y-1">
                                <div className="grid grid-cols-[1fr_8rem_2.75rem] gap-2">
                                    <TextField value={l.centralita} label={`Centralita ${i + 1}`} onSave={v => setLecturas(lecturas.map((x, j) => (j === i ? { ...x, centralita: v } : x)))} />
                                    <KmField value={l.km} invalid={bad} label={`Km de ${l.centralita || "la centralita"}`} onSave={v => setLecturas(lecturas.map((x, j) => (j === i ? { ...x, km: v } : x)))} />
                                    <button type="button" onClick={() => setLecturas(lecturas.filter((_, j) => j !== i))} className="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent" aria-label="Quitar lectura">
                                        <Trash2 className="h-4 w-4" />
                                    </button>
                                </div>
                                {bad && (
                                    <p className="flex items-center gap-1.5 text-sm font-semibold text-destructive" role="alert" data-km-alerta>
                                        <AlertTriangle className="h-4 w-4" /> {formatKm(l.km)}: más que el cuadro ({formatKm(revision.km_cuadro)}). Km manipulados → no comprar.
                                    </p>
                                )}
                            </div>
                        )
                    })}
                    <div className="flex gap-2">
                        <Button type="button" variant="outline" className="h-11 flex-1" onClick={() => setLecturas([...lecturas, { centralita: "", km: null }])}>
                            <Plus className="h-4 w-4" /> Añadir centralita
                        </Button>
                        <Button type="button" variant="outline" className="h-11" onClick={() => setPasteOpen(v => !v)}>
                            <ClipboardPaste className="h-4 w-4" /> Pegar lista
                        </Button>
                    </div>
                    {pasteOpen && (
                        <div className="space-y-2 rounded-lg border p-2">
                            <textarea value={paste} onChange={e => setPaste(e.target.value)} rows={4} placeholder={"17 Cuadro 95.000\n01 Motor 95.200"} className="w-full rounded-md border bg-background px-3 py-2 text-[15px]" />
                            <Button type="button" className="h-11 w-full" onClick={addPasted} disabled={!paste.trim()}>Añadir</Button>
                        </div>
                    )}
                </div>
            </section>

            <ThicknessSection espesor={revision.espesor ?? {}} onChange={espesor => onUpdate({ espesor })} />
        </div>
    )
}

function UmField({ part, value, onSave }: { part: ThicknessPart; value: number | null | undefined; onSave: (v: number | null) => void }) {
    const f = useDebouncedField(value != null ? String(value) : "", v => {
        const n = v.trim() === "" ? null : Number(v)
        onSave(n != null && Number.isFinite(n) ? Math.round(n) : null)
    })
    const level = thicknessLevel(part, value)
    const cls = level === "rojo" ? "border-destructive bg-destructive/10 text-destructive font-semibold ring-1 ring-destructive"
        : level === "naranja" ? "border-orange-500 bg-orange-500/10 text-orange-700 dark:text-orange-400 font-semibold ring-1 ring-orange-500" : ""
    return (
        <label className="block space-y-1" data-pieza={part} data-nivel={level}>
            <span className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">{THICKNESS_LABELS[part]}</span>
                {level !== "ok" && <span className={`text-xs font-bold ${level === "rojo" ? "text-destructive" : "text-orange-600 dark:text-orange-400"}`}>{level === "rojo" ? "ROJO" : "NARANJA"}</span>}
            </span>
            <div className="relative">
                <input type="text" inputMode="numeric" value={f.text} onChange={e => f.change(e.target.value.replace(/[^\d]/g, ""))} onBlur={f.flush} placeholder="µm" aria-label={`${THICKNESS_LABELS[part]} en µm`} className={`${inputCls} pr-10 text-right ${cls}`} />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">µm</span>
            </div>
        </label>
    )
}

function ThicknessSection({ espesor, onChange }: { espesor: Thickness; onChange: (t: Thickness) => void }) {
    const set = (part: ThicknessPart, v: number | null) => {
        const next = { ...espesor }
        if (v == null) delete next[part]
        else next[part] = v
        onChange(next)
    }
    const diffs = new Map(thicknessPairDiffs(espesor).flatMap(d => [[d.izq, d], [d.der, d]]))
    const single: ThicknessPart[] = ["capo", "techo", "porton", "paragolpes_del", "paragolpes_tras"]
    return (
        <section className="space-y-3">
            <div>
                <h3 className="text-base font-semibold">Espesómetro</h3>
                <p className="text-xs text-muted-foreground">El valor más alto de cada pieza. Naranja &gt; 250 µm · rojo &gt; 500 µm o techo &gt; 250 µm (no comprar).</p>
            </div>
            <div className="grid grid-cols-2 gap-3">
                {single.slice(0, 3).map(p => <UmField key={p} part={p} value={espesor[p]} onSave={v => set(p, v)} />)}
            </div>
            {(["aleta_del_izq", "puerta_izq", "aleta_tras_izq"] as const).map(izq => {
                const d = diffs.get(izq)!
                return (
                    <div key={izq} className="space-y-1 rounded-lg border p-2">
                        <div className="grid grid-cols-2 gap-3">
                            <UmField part={d.izq} value={espesor[d.izq]} onSave={v => set(d.izq, v)} />
                            <UmField part={d.der} value={espesor[d.der]} onSave={v => set(d.der, v)} />
                        </div>
                        <p className={`tabular text-right text-sm ${d.alerta ? "font-semibold text-orange-600 dark:text-orange-400" : "text-muted-foreground"}`} data-diferencia={d.label}>
                            Diferencia izq. − der.: {d.diff == null ? "—" : `${d.diff > 0 ? "+" : ""}${d.diff} µm`}
                            {d.alerta && ` (≥ ${THICKNESS_PAIR_DIFF} µm)`}
                        </p>
                    </div>
                )
            })}
            <div className="grid grid-cols-2 gap-3">
                {single.slice(3).map(p => <UmField key={p} part={p} value={espesor[p]} onSave={v => set(p, v)} />)}
            </div>
            <p className="sr-only">{THICKNESS_PARTS.length} piezas</p>
        </section>
    )
}
