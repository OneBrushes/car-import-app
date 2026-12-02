"use client"

// Botón «Descartar coches» de Guardados por Claude: resumen de beneficios bajos y descarte en bloque por beneficio máximo
// y/o rentabilidad mínima (beneficio ÷ coste total en España). Solo coches activos; los reservados y comprados no se tocan.
import { useMemo, useState } from "react"
import { Loader2, XCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { formatEUR } from "@/lib/import-costs"
import { BULK_DISCARD_STATES, SALE_EASE_LABELS, discardCandidates, rentabilidad, type ClaudeCar, type SaleEase } from "@/lib/claude-cars"

const parseNum = (v: string) => {
  const n = Number(v.replace(/\./g, "").replace(",", "."))
  return v.trim() === "" || !Number.isFinite(n) ? null : n
}
const name = (c: ClaudeCar) => [c.marca, c.modelo, c.version].filter(Boolean).join(" ") || "Coche"

export function ClaudeDiscardDialog({ cars, onDiscard }: { cars: ClaudeCar[]; onDiscard: (list: ClaudeCar[]) => Promise<boolean> }) {
  const [open, setOpen] = useState(false)
  const [useBenefit, setUseBenefit] = useState(true)
  const [maxBeneficio, setMaxBeneficio] = useState("0")
  const [useRent, setUseRent] = useState(false)
  const [minRent, setMinRent] = useState("10")
  // Facilidad de venta a descartar (4 = bastante difícil, 5 = difícil); vacío = no usar
  const [eases, setEases] = useState<number[]>([])
  const toggleEase = (n: number) => setEases(prev => (prev.includes(n) ? prev.filter(x => x !== n) : [...prev, n].sort()))
  const [busy, setBusy] = useState(false)
  // Coches que NO quieres descartar aunque cumplan los criterios (casilla desmarcada)
  const [excluded, setExcluded] = useState<Set<string>>(new Set())
  const toggle = (id: string) => setExcluded(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const active = useMemo(() => cars.filter(c => (BULK_DISCARD_STATES as readonly string[]).includes(c.estado)), [cars])
  const count = (f: (c: ClaudeCar) => boolean) => active.filter(f).length
  const stats = useMemo(() => ({
    neg: count(c => c.beneficio != null && c.beneficio <= 0),
    lt1000: count(c => c.beneficio != null && c.beneficio < 1000),
    lt2000: count(c => c.beneficio != null && c.beneficio < 2000),
    rent5: count(c => (rentabilidad(c) ?? Infinity) < 5),
    rent10: count(c => (rentabilidad(c) ?? Infinity) < 10),
    ease: [1, 2, 3, 4, 5].map(n => count(c => c.facilidad_venta != null && Math.round(c.facilidad_venta) === n)),
  }), [active]) // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMemo(() => discardCandidates(active, {
    maxBeneficio: useBenefit ? parseNum(maxBeneficio) : null,
    minRentabilidad: useRent ? parseNum(minRent) : null,
    facilidades: eases,
  }).sort((a, b) => (rentabilidad(a) ?? 0) - (rentabilidad(b) ?? 0)), [active, useBenefit, maxBeneficio, useRent, minRent, eases])

  const selected = list.filter(c => !excluded.has(c.id))
  const run = async () => {
    setBusy(true)
    const ok = await onDiscard(selected)
    setBusy(false)
    if (ok) { setOpen(false); setExcluded(new Set()) }
  }

  const input = "h-8 w-28 rounded-md border bg-background px-2 text-right text-sm tabular outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
  const chip = (label: string, n: number, value: string, rent = false) => (
    <button type="button" onClick={() => rent ? (setUseRent(true), setMinRent(value)) : (setUseBenefit(true), setMaxBeneficio(value))}
      className="flex-1 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-accent">
      <span className="block text-xs text-muted-foreground">{label}</span>
      <span className="tabular text-lg font-semibold">{n}</span>
    </button>
  )

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <XCircle className="h-4 w-4" /> Descartar coches{stats.neg ? <span className="tabular opacity-60">{stats.neg} sin beneficio</span> : null}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogTitle>Descartar coches</DialogTitle>
          <DialogDescription>
            De tus {active.length} coches activos (candidato, nuevo, interesante, contactado o en negociación). Los reservados y comprados no se tocan.
          </DialogDescription>

          <div className="grid grid-cols-3 gap-2">
            {chip("Beneficio ≤ 0 €", stats.neg, "0")}
            {chip("Menos de 1.000 €", stats.lt1000, "999")}
            {chip("Menos de 2.000 €", stats.lt2000, "1999")}
            {chip("Rentabilidad < 5 %", stats.rent5, "5", true)}
            {chip("Rentabilidad < 10 %", stats.rent10, "10", true)}
          </div>

          <div className="space-y-2 rounded-lg border p-3 text-sm">
            <label className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2">
                <input type="checkbox" checked={useBenefit} onChange={e => setUseBenefit(e.target.checked)} className="h-4 w-4" />
                Beneficio igual o menor que
              </span>
              <span className="flex items-center gap-1"><input className={input} type="number" step={100} value={maxBeneficio} disabled={!useBenefit} onChange={e => setMaxBeneficio(e.target.value)} /> €</span>
            </label>
            <label className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2">
                <input type="checkbox" checked={useRent} onChange={e => setUseRent(e.target.checked)} className="h-4 w-4" />
                Rentabilidad menor que
              </span>
              <span className="flex items-center gap-1"><input className={input} type="number" step={1} value={minRent} disabled={!useRent} onChange={e => setMinRent(e.target.value)} /> %</span>
            </label>
            <div className="space-y-1.5 border-t pt-2">
              <span>Difíciles de vender (facilidad de venta)</span>
              <div className="flex flex-wrap gap-1.5">
                {([5, 4, 3] as SaleEase[]).map(n => (
                  <button key={n} type="button" onClick={() => toggleEase(n)}
                    className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${eases.includes(n) ? "border-destructive bg-destructive text-white" : "hover:bg-accent"}`}>
                    {SALE_EASE_LABELS[n]} ({n}/5) <span className="tabular opacity-70">{stats.ease[n - 1]}</span>
                  </button>
                ))}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Rentabilidad = beneficio ÷ lo que pones (coste total en España). Ej.: ganar 1.000 € con un coche de 5.000 € es un 20 % (bien);
              ganar 1.000 € con uno de 30.000 € es un 3,3 % (fuera si pides un 10 %). Si marcas varios criterios, se descartan los que cumplan cualquiera. En la lista puedes desmarcar los que no quieras descartar.
            </p>
          </div>

          <div className="max-h-56 divide-y overflow-y-auto rounded-lg border text-sm">
            {list.length === 0 ? (
              <p className="p-3 text-center text-muted-foreground">Ningún coche cumple estos criterios.</p>
            ) : list.map(c => (
              <label key={c.id} className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-1.5 hover:bg-accent/50 ${excluded.has(c.id) ? "opacity-50" : ""}`}>
                <input type="checkbox" checked={!excluded.has(c.id)} onChange={() => toggle(c.id)} className="h-4 w-4 shrink-0" title="Desmárcalo para no descartarlo" />
                <span className="min-w-0 flex-1 truncate">
                  {name(c)}{c.anio ? ` (${c.anio})` : ""}
                  {c.facilidad_venta != null && c.facilidad_venta >= 4 && <span className="ml-1.5 rounded bg-destructive/10 px-1 text-[10px] font-semibold text-destructive">difícil {Math.round(c.facilidad_venta)}/5</span>}
                </span>
                <span className="tabular shrink-0 text-right text-xs">
                  <span className={c.beneficio != null && c.beneficio <= 0 ? "font-semibold text-destructive" : "font-semibold"}>
                    {c.beneficio != null ? formatEUR(c.beneficio) : "—"}{rentabilidad(c) != null && ` · ${rentabilidad(c)!.toLocaleString("es-ES", { maximumFractionDigits: 1 })} %`}
                  </span>
                  <span className="block text-muted-foreground">pones {formatEUR(c.coste_total_espana ?? 0)}</span>
                </span>
              </label>
            ))}
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>Cancelar</Button>
            {excluded.size > 0 && list.some(c => excluded.has(c.id)) && (
              <button type="button" className="mr-auto text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => setExcluded(new Set())}>
                {list.filter(c => excluded.has(c.id)).length} fuera · volver a marcar todos
              </button>
            )}
            <Button size="sm" variant="destructive" onClick={run} disabled={busy || !selected.length}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <XCircle className="h-4 w-4" />} Descartar {selected.length} coche(s)
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
