"use client"

// Ajustes del equipamiento en el precio de venta (dentro del panel «Precio de venta en España»): factor de usados, límite del
// ajuste, peso de los comparables de equipamiento desconocido… y el precio nuevo de cada extra (tabla extras_precios, con
// precios propios por marca o por marca + modelo: el techo de un Porsche no vale lo mismo que el de un León).
import { useEffect, useState } from "react"
import { Loader2, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { supabase } from "@/lib/supabase"
import { Button } from "@/components/ui/button"
import { DEFAULT_EQUIPMENT_OPTIONS, EXTRA_BY_ID, EXTRAS, type EquipmentOptions, type ExtraId } from "@/lib/spain-prices/equipment"
import { ventaApi } from "@/components/spain-comparables"

interface PriceRow { id: number; extra: string; marca: string | null; modelo: string | null; precio_nuevo: number }

const FIELDS: { key: keyof EquipmentOptions; label: string; help: string; pct?: boolean; step: number }[] = [
  { key: "factorUsado", label: "Factor de usados", step: 0.05, help: "Lo que paga el mercado de usados por un extra respecto a su precio nuevo (0,6 = 60 %). Valor del extra = precio nuevo × coeficiente de antigüedad (Hacienda) × este factor." },
  { key: "limiteAjuste", label: "Límite del ajuste (%)", pct: true, step: 0.5, help: "Si el ajuste de un comparable pasa de este % de su precio, no se usa (es demasiado distinto)." },
  { key: "pesoDesconocidos", label: "Peso si casi no se sabe", step: 0.1, help: "Peso de un comparable con más de la mitad de los extras caros desconocidos (1 = igual que los demás)." },
  { key: "umbralCaro", label: "Extra «caro» desde (€)", step: 100, help: "Los extras con precio nuevo desde aquí deciden el nivel A (mismo equipamiento)." },
  { key: "ajusteMedioConfianza", label: "Baja la confianza si el ajuste medio pasa del (%)", pct: true, step: 0.5, help: "Si de media se ajustan mucho los comparables, el precio es menos fiable." },
  { key: "minNivelA", label: "Mínimo para el nivel A", step: 1, help: "Con este número de comparables con el mismo equipamiento (o más), se usan solo esos, sin ajustes." },
  { key: "minListaProbable", label: "«Probablemente no» desde (elementos)", step: 1, help: "Si la descripción de un comparable enumera al menos este número de elementos de equipamiento y no nombra un extra, se supone que probablemente no lo tiene (0 = no suponer nunca)." },
  { key: "factorProbable", label: "Ajuste si «probablemente no»", step: 0.1, help: "Parte del ajuste que se aplica cuando solo se supone que el comparable no tiene el extra (0,5 = la mitad)." },
]

export function EquipmentSettings() {
  const [opts, setOpts] = useState<Record<string, string>>({})
  const [rows, setRows] = useState<PriceRow[] | null>(null)
  const [tableMissing, setTableMissing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [draft, setDraft] = useState<{ extra: ExtraId; marca: string; modelo: string; precio: string }>({ extra: "techo_panoramico", marca: "", modelo: "", precio: "" })

  const show = (o: EquipmentOptions) => Object.fromEntries(FIELDS.map(f => [f.key, String(f.pct ? Math.round(o[f.key] * 1000) / 10 : o[f.key]).replace(".", ",")]))
  const loadRows = async () => {
    const { data, error } = await supabase.from("extras_precios").select("id, extra, marca, modelo, precio_nuevo").order("extra").order("marca", { nullsFirst: true })
    if (error) { setTableMissing(true); setRows([]); return }
    setRows((data as PriceRow[]) ?? [])
  }
  useEffect(() => {
    supabase.from("company_settings").select("value").eq("key", "venta_espana").maybeSingle().then(({ data }) => {
      const e = (data?.value as { equipo?: Partial<EquipmentOptions> } | null)?.equipo
      setOpts(show({ ...DEFAULT_EQUIPMENT_OPTIONS, ...(e ?? {}) }))
    })
    loadRows()
  }, [])

  const saveOpts = async () => {
    const equipo: Record<string, number> = {}
    for (const f of FIELDS) {
      const n = Number((opts[f.key] ?? "").replace(",", "."))
      if (!Number.isFinite(n)) { toast.error(`${f.label}: número no válido`); return }
      equipo[f.key] = f.pct ? n / 100 : n
    }
    setSaving(true)
    try {
      const saved = await ventaApi<{ equipo: EquipmentOptions }>("ajustes", { equipo })
      setOpts(show(saved.equipo))
      toast.success("Ajustes del equipamiento guardados (cuentan en los próximos recálculos)")
    } catch (e: any) {
      toast.error("No se pudo guardar: " + (e?.message ?? e))
    } finally {
      setSaving(false)
    }
  }

  const savePrice = async (row: PriceRow, value: string) => {
    const precio = Number(value.replace(/\./g, "").replace(",", "."))
    if (!(precio >= 0) || precio === row.precio_nuevo) return
    const { error } = await supabase.from("extras_precios").update({ precio_nuevo: precio, updated_at: new Date().toISOString() }).eq("id", row.id)
    if (error) toast.error(error.message)
    else { toast.success(`${EXTRA_BY_ID[row.extra as ExtraId]?.label ?? row.extra}: ${precio.toLocaleString("es-ES")} €`); loadRows() }
  }
  const addOverride = async () => {
    const precio = Number(draft.precio.replace(/\./g, "").replace(",", "."))
    if (!draft.marca.trim()) { toast.error("Indica la marca"); return }
    if (!(precio >= 0)) { toast.error("Indica el precio"); return }
    const { error } = await supabase.from("extras_precios").insert({ extra: draft.extra, marca: draft.marca.trim(), modelo: draft.modelo.trim() || null, precio_nuevo: precio })
    if (error) toast.error(/duplicate|unique/i.test(error.message) ? "Ya hay un precio para ese extra, marca y modelo" : error.message)
    else { setDraft(d => ({ ...d, marca: "", modelo: "", precio: "" })); loadRows() }
  }
  const remove = async (row: PriceRow) => {
    const { error } = await supabase.from("extras_precios").delete().eq("id", row.id)
    if (error) toast.error(error.message)
    else loadRows()
  }

  const general = rows?.filter(r => !r.marca && !r.modelo) ?? []
  const overrides = rows?.filter(r => r.marca || r.modelo) ?? []
  const input = "h-8 rounded-md border bg-background px-2 text-sm tabular outline-none focus-visible:ring-2 focus-visible:ring-ring/50"

  return (
    <div className="space-y-3 rounded-lg border px-3 py-2.5">
      <p className="text-xs font-medium">Equipamiento</p>
      <p className="text-xs text-muted-foreground">
        Nivel A: si hay {opts.minNivelA ?? 3} o más comparables con el mismo equipamiento caro (techo, cuero, asientos de cubo… y solo con valores conocidos), se usan solo esos.
        Si no, nivel B: se usan todos y a cada uno se le suma o resta el valor de los extras que tenga distintos (C si además hubo que ampliar año y km).
      </p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {FIELDS.map(f => (
          <label key={f.key} className="space-y-1 text-xs font-medium text-muted-foreground" title={f.help}>
            <span className="line-clamp-1">{f.label}</span>
            <input type="text" inputMode="decimal" value={opts[f.key] ?? ""} onChange={e => setOpts(o => ({ ...o, [f.key]: e.target.value }))} className={`${input} w-full`} />
          </label>
        ))}
      </div>
      <Button size="sm" variant="outline" className="h-8" onClick={saveOpts} disabled={saving}>{saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Guardar ajustes</Button>

      <div className="space-y-1.5 text-xs">
        <p className="font-medium">Precio nuevo de cada extra</p>
        {tableMissing ? (
          <p className="text-warning">Falta ejecutar supabase/2026-12_equipamiento.sql: mientras, se usan los precios por defecto.</p>
        ) : rows == null ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : (
          <>
            <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
              {general.map(r => (
                <label key={r.id} className="flex items-center justify-between gap-2">
                  <span className="truncate text-muted-foreground">{EXTRA_BY_ID[r.extra as ExtraId]?.label ?? r.extra}</span>
                  <input type="text" inputMode="numeric" defaultValue={r.precio_nuevo} onBlur={e => savePrice(r, e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur() }} className={`${input} h-7 w-20 text-right`} />
                </label>
              ))}
            </div>
            <p className="pt-1 font-medium">Precios por marca / modelo</p>
            {overrides.length ? overrides.map(r => (
              <div key={r.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{EXTRA_BY_ID[r.extra as ExtraId]?.label ?? r.extra} · {r.marca}{r.modelo ? ` ${r.modelo}` : ""}</span>
                <input type="text" inputMode="numeric" defaultValue={r.precio_nuevo} onBlur={e => savePrice(r, e.target.value)} className={`${input} h-7 w-20 text-right`} />
                <button type="button" onClick={() => remove(r)} className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-destructive" title="Quitar"><Trash2 className="h-3.5 w-3.5" /></button>
              </div>
            )) : <p className="text-muted-foreground">Ninguno: todos los coches usan los precios de arriba.</p>}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <select value={draft.extra} onChange={e => setDraft(d => ({ ...d, extra: e.target.value as ExtraId }))} className={`${input} h-7`}>
                {EXTRAS.map(e => <option key={e.id} value={e.id}>{e.label}</option>)}
              </select>
              <input placeholder="Marca" value={draft.marca} onChange={e => setDraft(d => ({ ...d, marca: e.target.value }))} className={`${input} h-7 w-24`} />
              <input placeholder="Modelo (opcional)" value={draft.modelo} onChange={e => setDraft(d => ({ ...d, modelo: e.target.value }))} className={`${input} h-7 w-32`} />
              <input placeholder="€" inputMode="numeric" value={draft.precio} onChange={e => setDraft(d => ({ ...d, precio: e.target.value }))} className={`${input} h-7 w-20 text-right`} />
              <Button size="sm" variant="outline" className="h-7 px-2" onClick={addOverride}><Plus className="h-3.5 w-3.5" /> Añadir</Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// --- Fotos con IA (fase 2) ----------------------------------------------------------------------------------------------

const PHOTO_DEFAULTS = { activo: true, maxFotosCoche: 6, maxFotosComparable: 3, maxComparables: 8, limiteMensualEur: 10, confianzaMin: 0.8, confianzaMinCaro: 0.85, minFotosCaro: 2 }
type PhotoOpts = typeof PHOTO_DEFAULTS
const PHOTO_FIELDS: { key: Exclude<keyof PhotoOpts, "activo">; label: string; help: string }[] = [
  { key: "maxFotosCoche", label: "Fotos del coche", help: "Fotos del coche alemán que se analizan (las más útiles por su posición en la galería)." },
  { key: "maxFotosComparable", label: "Fotos por comparable", help: "Fotos de cada comparable (lateral, techo, interior)." },
  { key: "maxComparables", label: "Comparables por recálculo", help: "Como mucho, cuántos comparables se analizan en cada recálculo (solo los que tienen algún extra sin saber)." },
  { key: "limiteMensualEur", label: "Tope al mes (€)", help: "Al llegar, se apaga solo y te avisa." },
  { key: "confianzaMin", label: "Confianza mínima", help: "Una foto solo cuenta si la IA está así de segura (0,8 = 80 %)." },
  { key: "confianzaMinCaro", label: "Confianza extras caros", help: "En los extras de 1.000 € o más (techo, cuero, asientos de cubo, Matrix, Performance), la foto cuenta con esta confianza…" },
  { key: "minFotosCaro", label: "…o visto en (fotos)", help: "…o si se ve en este número de fotos distintas con la confianza mínima normal." },
]

/** Interruptor «Analizar fotos con IA», sus límites y el gasto de este mes */
export function PhotoSettings() {
  const [opts, setOpts] = useState<PhotoOpts>(PHOTO_DEFAULTS)
  const [text, setText] = useState<Record<string, string>>({})
  const [spent, setSpent] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const show = (o: PhotoOpts) => Object.fromEntries(PHOTO_FIELDS.map(f => [f.key, String(o[f.key]).replace(".", ",")]))

  useEffect(() => {
    supabase.from("company_settings").select("value").eq("key", "venta_espana").maybeSingle().then(({ data }) => {
      const f = { ...PHOTO_DEFAULTS, ...((data?.value as { fotos?: Partial<PhotoOpts> } | null)?.fotos ?? {}) }
      setOpts(f); setText(show(f))
    })
    const start = new Date(); start.setDate(1); start.setHours(0, 0, 0, 0)
    supabase.from("ia_uso").select("coste_usd").like("motivo", "fotos%").gte("created_at", start.toISOString()).limit(10000)
      .then(({ data }) => setSpent((data ?? []).reduce((n, r) => n + Number(r.coste_usd || 0), 0) * 0.92))
  }, [])

  const save = async (changes: Partial<PhotoOpts>) => {
    setSaving(true)
    try {
      const out = await ventaApi<{ fotos: PhotoOpts; gastado_mes_eur: number }>("ajustes", { fotos: changes })
      setOpts(out.fotos); setText(show(out.fotos)); setSpent(out.gastado_mes_eur)
      toast.success(changes.activo === undefined ? "Ajustes de las fotos guardados" : out.fotos.activo ? "Análisis de fotos activado en los recálculos" : "Análisis de fotos apagado")
    } catch (e: any) {
      toast.error("No se pudo guardar: " + (e?.message ?? e))
    } finally {
      setSaving(false)
    }
  }
  const saveFields = () => {
    const changes: Partial<PhotoOpts> = {}
    for (const f of PHOTO_FIELDS) {
      const n = Number((text[f.key] ?? "").replace(",", "."))
      if (!Number.isFinite(n)) { toast.error(`${f.label}: número no válido`); return }
      ;(changes as Record<string, number>)[f.key] = n
    }
    save(changes)
  }
  const input = "h-8 w-full rounded-md border bg-background px-2 text-sm tabular outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
  const pct = spent != null && opts.limiteMensualEur > 0 ? Math.min(100, Math.round((spent / opts.limiteMensualEur) * 100)) : 0

  return (
    <div className="space-y-2.5 rounded-lg border px-3 py-2.5">
      <label className="flex items-center gap-2 text-xs font-medium">
        <input type="checkbox" checked={opts.activo} disabled={saving} onChange={e => save({ activo: e.target.checked })} className="h-4 w-4 accent-primary" />
        Analizar fotos con IA en los recálculos
      </label>
      <p className="text-xs text-muted-foreground">
        Mira las fotos (Claude Haiku) para ver el equipamiento que el anuncio no dice: techo, asientos de cubo, cuero, llantas… y en el coche alemán también el color y los daños visibles (solo como aviso).
        Una foto solo cambia lo que el texto no sabía y con confianza alta; si contradice al anuncio, te avisa. Apagado, puedes usarlo igual en un coche con «Analizar fotos» en su Equipamiento.
      </p>
      <div className="space-y-1 text-xs">
        <p className="tabular font-medium">Gastado este mes: {spent == null ? "…" : `${spent.toFixed(2)} €`} de {String(opts.limiteMensualEur).replace(".", ",")} €</p>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted"><div className={`h-full ${pct >= 100 ? "bg-destructive" : pct >= 80 ? "bg-warning" : "bg-primary"}`} style={{ width: `${pct}%` }} /></div>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {PHOTO_FIELDS.map(f => (
          <label key={f.key} className="space-y-1 text-xs font-medium text-muted-foreground" title={f.help}>
            <span className="line-clamp-1">{f.label}</span>
            <input type="text" inputMode="decimal" value={text[f.key] ?? ""} onChange={e => setText(t => ({ ...t, [f.key]: e.target.value }))} className={input} />
          </label>
        ))}
      </div>
      <Button size="sm" variant="outline" className="h-8" onClick={saveFields} disabled={saving}>{saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Guardar</Button>
    </div>
  )
}
