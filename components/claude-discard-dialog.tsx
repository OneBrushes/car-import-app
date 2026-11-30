"use client"

// Botón «Descartar coches» de Guardados por Claude: resumen de beneficios bajos y descarte en bloque por beneficio máximo
// y/o capital inicial (coste total en España). Solo coches activos; los reservados y comprados no se tocan.
import { useMemo, useState } from "react"
import { Loader2, XCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { formatEUR } from "@/lib/import-costs"
import { BULK_DISCARD_STATES, discardCandidates, type ClaudeCar } from "@/lib/claude-cars"

const parseNum = (v: string) => {
  const n = Number(v.replace(/\./g, "").replace(",", "."))
  return v.trim() === "" || !Number.isFinite(n) ? null : n
}
const name = (c: ClaudeCar) => [c.marca, c.modelo, c.version].filter(Boolean).join(" ") || "Coche"

export function ClaudeDiscardDialog({ cars, onDiscard }: { cars: ClaudeCar[]; onDiscard: (list: ClaudeCar[]) => Promise<boolean> }) {
  const [open, setOpen] = useState(false)
  const [useBenefit, setUseBenefit] = useState(true)
  const [maxBeneficio, setMaxBeneficio] = useState("0")
  const [useCapital, setUseCapital] = useState(false)
  const [minCapital, setMinCapital] = useState("30000")
  const [busy, setBusy] = useState(false)

  const active = useMemo(() => cars.filter(c => (BULK_DISCARD_STATES as readonly string[]).includes(c.estado)), [cars])
  const count = (f: (c: ClaudeCar) => boolean) => active.filter(f).length
  const stats = useMemo(() => ({
    neg: count(c => c.beneficio != null && c.beneficio <= 0),
    lt1000: count(c => c.beneficio != null && c.beneficio < 1000),
    lt2000: count(c => c.beneficio != null && c.beneficio < 2000),
  }), [active]) // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMemo(() => discardCandidates(active, {
    maxBeneficio: useBenefit ? parseNum(maxBeneficio) : null,
    minCapital: useCapital ? parseNum(minCapital) : null,
  }).sort((a, b) => (a.beneficio ?? 0) - (b.beneficio ?? 0)), [active, useBenefit, maxBeneficio, useCapital, minCapital])

  const run = async () => {
    setBusy(true)
    const ok = await onDiscard(list)
    setBusy(false)
    if (ok) setOpen(false)
  }

  const input = "h-8 w-28 rounded-md border bg-background px-2 text-right text-sm tabular outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
  const chip = (label: string, n: number, value: string) => (
    <button type="button" onClick={() => { setUseBenefit(true); setMaxBeneficio(value) }}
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
            De tus {active.length} coches activos (candidato, nuevo, interesante o contactado). Los reservados y comprados no se tocan.
          </DialogDescription>

          <div className="flex gap-2">
            {chip("Beneficio ≤ 0 €", stats.neg, "0")}
            {chip("Menos de 1.000 €", stats.lt1000, "999")}
            {chip("Menos de 2.000 €", stats.lt2000, "1999")}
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
                <input type="checkbox" checked={useCapital} onChange={e => setUseCapital(e.target.checked)} className="h-4 w-4" />
                Capital inicial mayor que
              </span>
              <span className="flex items-center gap-1"><input className={input} type="number" step={1000} value={minCapital} disabled={!useCapital} onChange={e => setMinCapital(e.target.value)} /> €</span>
            </label>
            <p className="text-xs text-muted-foreground">Capital inicial = coste total en España (compra + impuesto + transporte + gastos). Si marcas los dos, se descartan los que cumplan cualquiera.</p>
          </div>

          <div className="max-h-56 divide-y overflow-y-auto rounded-lg border text-sm">
            {list.length === 0 ? (
              <p className="p-3 text-center text-muted-foreground">Ningún coche cumple estos criterios.</p>
            ) : list.map(c => (
              <div key={c.id} className="flex items-center justify-between gap-3 px-3 py-1.5">
                <span className="min-w-0 truncate">{name(c)}{c.anio ? ` (${c.anio})` : ""}</span>
                <span className="tabular shrink-0 text-right text-xs">
                  <span className={c.beneficio != null && c.beneficio <= 0 ? "font-semibold text-destructive" : "font-semibold"}>{c.beneficio != null ? formatEUR(c.beneficio) : "—"}</span>
                  <span className="block text-muted-foreground">capital {formatEUR(c.coste_total_espana ?? 0)}</span>
                </span>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>Cancelar</Button>
            <Button size="sm" variant="destructive" onClick={run} disabled={busy || !list.length}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <XCircle className="h-4 w-4" />} Descartar {list.length} coche(s)
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
