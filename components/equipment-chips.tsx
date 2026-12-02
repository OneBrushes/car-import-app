"use client"

// Equipamiento del coche (techo panorámico, cuero, asientos de cubo…) en su tarjeta: chips verde = lo tiene, gris = no lo tiene,
// «?» = no se sabe. Se corrigen con un toque (sí → no → ? → sí); lo corregido a mano manda sobre lo leído del anuncio.
// Sirve para comparar con anuncios del mismo equipamiento al recalcular el precio de venta (lib/spain-prices/equipment.ts).
import { useState } from "react"
import { ChevronDown, ChevronUp, Loader2, RotateCcw, ScanText, Sparkles } from "lucide-react"
import { toast } from "sonner"
import type { ClaudeCar } from "@/lib/claude-cars"
import { EXTRA_IDS, EXTRAS, mergeEquipment, type ExtraId } from "@/lib/spain-prices/equipment"
import { ventaApi } from "@/components/spain-comparables"

const SOURCE_TEXT: Record<string, string> = {
  lista: "de la lista de equipamiento del anuncio",
  texto: "del texto del anuncio o de las notas",
  ausencia: "no sale en la lista completa de equipamiento del anuncio",
}

export function EquipmentChips({ car, onPatch }: { car: ClaudeCar; onPatch: (changes: Partial<ClaudeCar>) => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const manual = car.equipamiento_manual ?? {}
  const valores = mergeEquipment(car.equipamiento?.valores, car.equipamiento_manual)
  const si = EXTRA_IDS.filter(id => valores[id] === true).length
  const no = EXTRA_IDS.filter(id => valores[id] === false).length
  const nivel = car.ajuste_equipamiento?.nivel

  const call = async (key: string, body: Record<string, unknown>, ok?: string) => {
    setBusy(key)
    try {
      const { car: saved } = await ventaApi<{ car: ClaudeCar }>("/api/coches/equipamiento", { id: car.id, ...body })
      onPatch(saved)
      if (ok) toast.success(ok)
    } catch (e: any) {
      toast.error("No se pudo guardar: " + (e?.message ?? e))
    } finally {
      setBusy(null)
    }
  }
  const cycle = (id: ExtraId) => {
    const v = valores[id]
    const next = v === true ? false : v === false ? null : true
    call(id, { manual: { [id]: next } })
  }

  return (
    <div className="rounded-lg border">
      <button type="button" onClick={() => setOpen(v => !v)} className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-sm font-medium">
        <Sparkles className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="truncate">Equipamiento</span>
        <span className="tabular text-xs font-normal text-muted-foreground">
          {si} sí · {no} no · {EXTRA_IDS.length - si - no} ?{nivel ? ` · nivel ${nivel}` : ""}
        </span>
        {open ? <ChevronUp className="ml-auto h-3.5 w-3.5 shrink-0" /> : <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0" />}
      </button>
      {open && (
        <div className="space-y-2 border-t px-3 py-2 text-xs">
          <div className="flex flex-wrap gap-1.5">
            {EXTRAS.map(e => {
              const v = valores[e.id]
              const isManual = e.id in manual
              const fuente = car.equipamiento?.fuente?.[e.id]
              const style = v === true
                ? "border-success/40 bg-success/15 text-success"
                : v === false ? "border-border bg-muted text-muted-foreground line-through decoration-1" : "border-dashed text-muted-foreground"
              return (
                <button key={e.id} type="button" onClick={() => cycle(e.id)} disabled={!!busy}
                  title={`${e.label}: ${v === true ? "lo tiene" : v === false ? "no lo tiene" : "no se sabe"}${isManual ? " (corregido a mano)" : fuente ? ` (${SOURCE_TEXT[fuente]})` : ""}. Precio nuevo ${e.precio.toLocaleString("es-ES")} € por defecto. Toca para cambiar: sí → no → ?`}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium transition-colors hover:opacity-80 ${style} ${isManual ? "ring-1 ring-primary/50" : ""}`}>
                  {busy === e.id ? <Loader2 className="h-3 w-3 animate-spin" /> : v == null ? <span className="font-bold">?</span> : null}
                  {e.short}
                </button>
              )
            })}
          </div>
          <p className="text-muted-foreground">
            {car.equipamiento?.origen ? `Leído de ${car.equipamiento.origen}. ` : "Aún no se ha leído del anuncio (se lee al recalcular). "}
            Los de borde azul los has corregido tú. Si cambias algo, pulsa «Recalcular» en Comparables para que cuente.
          </p>
          {car.ajuste_equipamiento?.linea && <p className="text-muted-foreground">{car.ajuste_equipamiento.linea}</p>}
          <div className="flex flex-wrap gap-1.5">
            <button type="button" onClick={() => call("releer", { releer: true }, "Equipamiento leído otra vez del anuncio")} disabled={!!busy}
              className="inline-flex items-center gap-1 rounded-md border px-2 py-1 font-medium text-muted-foreground hover:bg-accent hover:text-foreground">
              {busy === "releer" ? <Loader2 className="h-3 w-3 animate-spin" /> : <ScanText className="h-3 w-3" />} Leer del anuncio
            </button>
            {Object.keys(manual).length > 0 && (
              <button type="button" onClick={() => call("reset", { reset: true }, "Quitadas tus correcciones")} disabled={!!busy}
                className="inline-flex items-center gap-1 rounded-md border px-2 py-1 font-medium text-muted-foreground hover:bg-accent hover:text-foreground">
                {busy === "reset" ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />} Quitar mis correcciones
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
