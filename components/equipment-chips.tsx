"use client"

// Equipamiento del coche (techo panorámico, cuero, asientos de cubo…) en su tarjeta: chips verde = lo tiene, gris = no lo tiene,
// «?» = no se sabe. Se corrigen con un toque (sí → no → ? → sí); lo corregido a mano manda sobre lo leído del anuncio.
// Sirve para comparar con anuncios del mismo equipamiento al recalcular el precio de venta (lib/spain-prices/equipment.ts).
import { useState } from "react"
import { AlertTriangle, Camera, ChevronDown, ChevronUp, Loader2, RotateCcw, ScanText, Sparkles } from "lucide-react"
import { toast } from "sonner"
import type { ClaudeCar } from "@/lib/claude-cars"
import { useCarDetails } from "@/lib/claude-car-columns"
import { EXTRA_BY_ID, EXTRA_IDS, EXTRAS, mergeEquipment, photoAccepted, photoRule, withPhotos, type ExtraId } from "@/lib/spain-prices/equipment"
import { ventaApi } from "@/components/spain-comparables"

const SOURCE_TEXT: Record<string, string> = {
  lista: "de la lista de equipamiento del anuncio",
  texto: "del texto del anuncio o de las notas",
  ausencia: "no sale en la lista completa de equipamiento del anuncio",
  foto: "visto en las fotos con IA",
}

export function EquipmentChips({ car, onPatch }: { car: ClaudeCar; onPatch: (changes: Partial<ClaudeCar>) => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  // La lista no trae el ajuste del equipamiento (solo su nivel): se pide al abrir
  useCarDetails(car, open, onPatch)
  const manual = car.equipamiento_manual ?? {}
  const fotos = car.equipamiento_fotos ?? null
  // Cuándo cuenta una foto: 0,8; en los extras caros (≥ 1.000 €), 0,85 o verse en 2 fotos
  const MIN_CONF = photoRule()
  const valores = mergeEquipment(withPhotos(car.equipamiento?.valores, fotos?.extras, MIN_CONF), car.equipamiento_manual)
  const fromPhoto = (id: ExtraId) => !(id in manual) && car.equipamiento?.valores?.[id] == null && photoAccepted(id, fotos?.extras?.[id], MIN_CONF)
  const si = EXTRA_IDS.filter(id => valores[id] === true).length
  const no = EXTRA_IDS.filter(id => valores[id] === false).length
  const nivel = car.ajuste_equipamiento?.nivel ?? car.nivel_equipamiento ?? undefined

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
  const analyzePhotos = async (reanalizar = false) => {
    setBusy(reanalizar ? "reanalizar" : "fotos")
    try {
      const out = await ventaApi<{ resumen: string; car: ClaudeCar }>("recalcular", { id: car.id, analizar_fotos: true, reanalizar_fotos: reanalizar })
      if (out.car) onPatch(out.car)
      toast.success(out.resumen, { duration: 8000 })
    } catch (e: any) {
      toast.error("No se pudieron analizar las fotos: " + (e?.message ?? e))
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
              const fuente = fromPhoto(e.id) ? "foto" : car.equipamiento?.fuente?.[e.id]
              const style = v === true
                ? "border-success/40 bg-success/15 text-success"
                : v === false ? "border-border bg-muted text-muted-foreground line-through decoration-1" : "border-dashed text-muted-foreground"
              return (
                <button key={e.id} type="button" onClick={() => cycle(e.id)} disabled={!!busy}
                  title={`${e.label}: ${v === true ? "lo tiene" : v === false ? "no lo tiene" : "no se sabe"}${isManual ? " (corregido a mano)" : fuente ? ` (${SOURCE_TEXT[fuente]})` : ""}. Precio nuevo ${e.precio.toLocaleString("es-ES")} € por defecto. Toca para cambiar: sí → no → ?`}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium transition-colors hover:opacity-80 ${style} ${isManual ? "ring-1 ring-primary/50" : ""}`}>
                  {busy === e.id ? <Loader2 className="h-3 w-3 animate-spin" /> : v == null ? <span className="font-bold">?</span> : fuente === "foto" ? <Camera className="h-3 w-3" /> : null}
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
          {fotos && (
            <div className="space-y-1 rounded-md bg-muted/50 px-2 py-1.5">
              <p className="flex items-center gap-1 font-medium"><Camera className="h-3 w-3" /> Fotos con IA ({fotos.fotos.length} fotos · {(fotos.coste_usd * 0.92).toFixed(4)} € · {new Date(fotos.fecha).toLocaleDateString("es-ES")})</p>
              <p className="text-muted-foreground">
                {EXTRA_IDS.filter(id => fotos.extras?.[id]?.valor != null).map(id => `${fotos.extras[id]!.valor ? "" : "sin "}${EXTRA_BY_ID[id].short} (${fotos.extras[id]!.confianza.toFixed(2)})`).join(" · ") || "No se ve claro ningún extra"}
                {fotos.color_exterior ? ` · color ${fotos.color_exterior}` : ""}{fotos.tapiceria ? ` · tapicería ${fotos.tapiceria}` : ""}
              </p>
              <p className="text-muted-foreground/80">Solo cuentan con confianza 0,8 o más (en los extras caros, 0,85 o visto en 2 fotos) y donde el anuncio no decía nada (📷 en el chip).</p>
              {fotos.danos?.length > 0 && (
                <p className="flex gap-1 text-warning"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> Daños visibles (no cambian el precio, revísalos): {fotos.danos.map(d => `${d.descripcion}${d.foto ? ` (foto ${d.foto})` : ""}`).join("; ")}</p>
              )}
              {fotos.avisos?.map(a => <p key={a} className="flex gap-1 text-warning"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {a}</p>)}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5">
            <button type="button" onClick={() => call("releer", { releer: true }, "Equipamiento leído otra vez del anuncio")} disabled={!!busy}
              className="inline-flex items-center gap-1 rounded-md border px-2 py-1 font-medium text-muted-foreground hover:bg-accent hover:text-foreground">
              {busy === "releer" ? <Loader2 className="h-3 w-3 animate-spin" /> : <ScanText className="h-3 w-3" />} Leer del anuncio
            </button>
            <button type="button" onClick={() => analyzePhotos()} disabled={!!busy} title="Analiza con IA hasta 6 fotos del coche y 3 de los comparables a los que les falta algún extra, y recalcula el precio (tiene tope de gasto al mes; lo ya analizado no se vuelve a pagar)"
              className="inline-flex items-center gap-1 rounded-md border px-2 py-1 font-medium text-muted-foreground hover:bg-accent hover:text-foreground">
              {busy === "fotos" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Camera className="h-3 w-3" />} {busy === "fotos" ? "Analizando…" : "Analizar fotos"}
            </button>
            {fotos && (
              <button type="button" onClick={() => analyzePhotos(true)} disabled={!!busy}
                title="Lo ya analizado es definitivo y no se vuelve a pagar. Esto vuelve a mirar las fotos del coche y de sus comparables (se paga otra vez, unos céntimos)"
                className="inline-flex items-center gap-1 rounded-md border px-2 py-1 font-medium text-muted-foreground hover:bg-accent hover:text-foreground">
                {busy === "reanalizar" ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />} Reanalizar fotos
              </button>
            )}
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
