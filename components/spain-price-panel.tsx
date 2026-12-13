"use client"

// Panel «Precio de venta en España» de la pestaña Guardados por Claude: «Recalcular todos» con su progreso,
// descuento de negociación y gasto de IA del mes. Los recálculos los hace el Worker (cola + cron cada minuto).
import { useCallback, useEffect, useRef, useState } from "react"
import { ChevronDown, ChevronUp, Loader2, RefreshCw, Scale, X } from "lucide-react"
import { toast } from "sonner"
import { supabase } from "@/lib/supabase"
import { Button } from "@/components/ui/button"
import type { ClaudeCar } from "@/lib/claude-cars"
import { ventaApi } from "@/components/spain-comparables"
import { EquipmentSettings, PhotoSettings } from "@/components/equipment-settings"

const LOTE_KEY = "nordrive.venta.lote"
/** Pausa entre coches en «Recalcular todos» (uno cada vez): sin picos de escrituras en la base de datos */
const RECALC_PAUSE_MS = 10_000

interface Progress { total: number; hechos: number; errores: number; esperando: number }

export function SpainPricePanel({ cars }: { cars: ClaudeCar[] }) {
  const [open, setOpen] = useState(false)
  const [lote, setLote] = useState<string | null>(null)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [queued, setQueued] = useState<number>(0)
  const [starting, setStarting] = useState(false)
  const [negociacion, setNegociacion] = useState<string>("5")
  const [ambito, setAmbito] = useState<"espana" | "cataluna">("espana")
  const [spend, setSpend] = useState<{ modelo: string; llamadas: number; usd: number }[] | null>(null)

  const toReview = cars.filter(c => c.revisar_precio).length
  const recalculated = cars.filter(c => c.fecha_recalculo).length

  useEffect(() => {
    try { setLote(localStorage.getItem(LOTE_KEY)) } catch {}
    supabase.from("company_settings").select("value").eq("key", "venta_espana").maybeSingle().then(({ data }) => {
      const value = data?.value as { negociacion?: number; wallapopAmbito?: string } | null
      const v = value?.negociacion
      if (typeof v === "number") setNegociacion(String(Math.round(v * 1000) / 10))
      if (value?.wallapopAmbito === "cataluna") setAmbito("cataluna")
    })
  }, [])

  const loadProgress = useCallback(async () => {
    const pending = await supabase.from("recalculos_cola").select("id", { count: "exact", head: true }).in("estado", ["pendiente", "procesando", "esperando_ia"])
    setQueued(pending.count ?? 0)
    // El «Recalcular todos» en marcha se busca en la cola (no solo en este navegador): así cualquier dispositivo con la app
    // abierta lo ve y lo sigue procesando, aunque se lanzara desde otro
    const { data: act } = await supabase.from("recalculos_cola").select("lote").not("lote", "is", null).in("estado", ["pendiente", "procesando"]).order("id", { ascending: false }).limit(1)
    const current = act?.[0]?.lote ?? lote
    if (current && current !== lote) {
      setLote(current)
      try { localStorage.setItem(LOTE_KEY, current) } catch {}
    }
    if (!current) { setProgress(null); return }
    const { data } = await supabase.from("recalculos_cola").select("estado").eq("lote", current)
    const rows = data ?? []
    setProgress({
      total: rows.length,
      hechos: rows.filter(r => r.estado === "hecho").length,
      errores: rows.filter(r => r.estado === "error").length,
      esperando: rows.filter(r => r.estado === "esperando_ia").length,
    })
  }, [lote])

  useEffect(() => {
    loadProgress()
    const t = setInterval(loadProgress, 8000)
    return () => clearInterval(t)
  }, [loadProgress])

  const loadSpend = useCallback(async () => {
    const start = new Date(); start.setDate(1); start.setHours(0, 0, 0, 0)
    const { data } = await supabase.from("ia_uso").select("modelo, coste_usd").gte("created_at", start.toISOString()).limit(10000)
    const by = new Map<string, { llamadas: number; usd: number }>()
    for (const r of data ?? []) {
      const m = by.get(r.modelo) ?? { llamadas: 0, usd: 0 }
      m.llamadas++; m.usd += Number(r.coste_usd) || 0
      by.set(r.modelo, m)
    }
    setSpend([...by.entries()].map(([modelo, v]) => ({ modelo, ...v })))
  }, [])
  useEffect(() => { if (open) loadSpend() }, [open, loadSpend])

  // Mientras haya un «Recalcular todos» en marcha y la app esté abierta, se van pidiendo coches al servidor
  // (uno detrás de otro; el cron de cada minuto sigue a la vez): unos 3 coches por minuto en vez de 1
  const drivingRef = useRef(false)
  const running = !!(progress && progress.total > 0 && progress.hechos + progress.errores < progress.total)
  // También se procesan los coches sueltos que haya en la cola (aunque no sean de un «Recalcular todos»)
  const shouldDrive = running || queued > 0
  useEffect(() => {
    if (!shouldDrive || drivingRef.current) return
    drivingRef.current = true
    let stop = false
    ;(async () => {
      try {
        // Un coche cada vez y 10 s de pausa entre coches: sin picos de escrituras en Supabase. Solo mientras la app está abierta
        // (el servidor ya no procesa la cola por su cuenta)
        await Promise.all([0].map(async () => {
          // Un error (corte del servidor, red, móvil en segundo plano…) no para la fila: espera y sigue. Antes paraba tras 5
          // seguidos y el resto quedaba al cron (1 por minuto); ahora solo se rinde tras 30 seguidos (~10 min sin respuesta)
          let fallos = 0
          for (let i = 0; i < 1000 && !stop; i++) {
            const r = await ventaApi<{ procesado: string | null; quedan: number }>("siguiente").catch(() => null)
            if (!r) {
              if (++fallos >= 30) break
              await new Promise(res => setTimeout(res, Math.min(5000 * fallos, 20_000)))
              continue
            }
            fallos = 0
            if (!r.procesado && !r.quedan) break
            await new Promise(res => setTimeout(res, r.procesado ? RECALC_PAUSE_MS : 5000))
            loadProgress()
          }
        }))
      } finally {
        drivingRef.current = false
      }
    })()
    return () => { stop = true }
  }, [shouldDrive, loadProgress])

  // Coches activos (los que entran en «Recalcular todos») y cuántos aún no tienen precio con comparables
  const active = cars.filter(c => ["candidato", "nuevo", "interesante", "contactado", "negociacion"].includes(c.estado))
  const pendingNew = active.filter(c => !c.fecha_recalculo).length
  const anyDone = active.some(c => c.fecha_recalculo)

  const startAll = async (soloNuevos = false) => {
    const n = soloNuevos ? pendingNew : active.length
    if (!window.confirm(`Se recalculará el precio de venta de ${n} coche(s)${soloNuevos ? " que aún no tienen precio con comparables" : " activos (también los ya calculados)"} con anuncios de Wallapop y AutoScout24.es (con la app abierta van 2 a la vez; si la cierras, sigue el servidor a 1 por minuto). Los precios puestos a mano no se tocan. ¿Empezar?`)) return
    setStarting(true)
    try {
      const { lote: id, total } = await ventaApi<{ lote: string; total: number }>("todos", { solo_nuevos: soloNuevos })
      setLote(id)
      try { localStorage.setItem(LOTE_KEY, id) } catch {}
      toast.success(total ? `${total} coche(s) en cola` : "No hay coches nuevos que meter en la cola")
    } catch (e: any) {
      toast.error("No se pudo empezar: " + (e?.message ?? e))
    } finally {
      setStarting(false)
    }
  }

  const retry = async () => {
    try {
      const { reintentados } = await ventaApi<{ reintentados: number }>("reintentar", { lote })
      toast.success(`${reintentados} coche(s) vuelven a la cola`)
      loadProgress()
    } catch (e: any) {
      toast.error("No se pudo reintentar: " + (e?.message ?? e))
    }
  }

  const cancel = async () => {
    if (!lote) return
    try {
      const { cancelados } = await ventaApi<{ cancelados: number }>("cancelar", { lote })
      toast.success(`${cancelados} coche(s) sacados de la cola`)
      loadProgress()
    } catch (e: any) {
      toast.error(e?.message ?? String(e))
    }
  }

  const saveNegotiation = async () => {
    const pct = Number(negociacion.replace(",", "."))
    if (!(pct >= 0 && pct <= 30)) { toast.error("El descuento tiene que estar entre 0 y 30 %"); return }
    try {
      await ventaApi("ajustes", { negociacion: pct / 100 })
      toast.success(`Descuento de negociación: ${pct} % (se aplica en los próximos recálculos)`)
    } catch (e: any) {
      toast.error("No se pudo guardar: " + (e?.message ?? e))
    }
  }

  const saveAmbito = async (v: "espana" | "cataluna") => {
    const antes = ambito
    setAmbito(v)
    try {
      await ventaApi("ajustes", { wallapopAmbito: v })
      toast.success(`Wallapop: ${v === "cataluna" ? "solo Cataluña" : "toda España"} (en los próximos recálculos)`)
    } catch (e: any) {
      setAmbito(antes)
      toast.error("No se pudo guardar: " + (e?.message ?? e))
    }
  }

  const pct = progress?.total ? Math.round(((progress.hechos + progress.errores) / progress.total) * 100) : 0
  const totalUsd = spend?.reduce((n, s) => n + s.usd, 0) ?? 0

  return (
    <div className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <button type="button" onClick={() => setOpen(v => !v)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <Scale className="h-5 w-5 shrink-0 text-primary" />
          <span className="font-medium">Precio de venta en España</span>
          <span className="hidden text-sm text-muted-foreground sm:inline">
            · {recalculated} con comparables{toReview ? ` · ${toReview} para revisar` : ""}{queued ? ` · ${queued} en cola` : ""}{progress?.errores && !running ? ` · ${progress.errores} con error` : ""}
          </span>
          {open ? <ChevronUp className="h-4 w-4 shrink-0" /> : <ChevronDown className="h-4 w-4 shrink-0" />}
        </button>
        {running ? (
          <div className="flex items-center gap-2 text-sm">
            <div className="h-2 w-28 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} /></div>
            <span className="tabular text-muted-foreground">{progress!.hechos + progress!.errores}/{progress!.total}</span>
            <Button size="sm" variant="ghost" className="h-7 px-2" onClick={cancel} title="Sacar de la cola los que aún no han empezado"><X className="h-3.5 w-3.5" /></Button>
          </div>
        ) : anyDone ? (
          // Ya se pasaron: elegir entre los nuevos (sin calcular) o todos otra vez
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" onClick={() => startAll(true)} disabled={starting || !pendingNew} title={pendingNew ? "Solo los coches que aún no tienen precio con comparables" : "Todos los coches activos ya tienen precio con comparables"}>
              {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Solo los nuevos <span className="tabular opacity-70">{pendingNew}</span>
            </Button>
            <Button size="sm" variant="outline" onClick={() => startAll(false)} disabled={starting} title="Volver a calcular todos los coches activos, también los ya calculados">
              Todos de nuevo <span className="tabular opacity-60">{active.length}</span>
            </Button>
          </div>
        ) : (
          <Button size="sm" variant="outline" onClick={() => startAll(false)} disabled={starting}>
            {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Recalcular todos
          </Button>
        )}
      </div>
      {open && (
        <div className="space-y-3 border-t px-4 py-3 text-sm">
          <p className="text-muted-foreground">
            Busca anuncios parecidos en Wallapop y AutoScout24.es, y también en coches.net cuando recalculas un coche con su botón (coches.net bloquea si se le piden muchos) (mismo modelo, combustible, carrocería y acabado; año, km y potencia parecidos),
            calcula el precio entre el p25 y la mediana ajustado por km y le resta la negociación. Solo se recalcula cuando tú lo pides: con «Recalcular» en un coche o con «Recalcular todos».
            Si pones un precio a mano, no se cambia: te aparece la propuesta para que decidas.
          </p>
          {progress && progress.total > 0 && (
            <p className="text-muted-foreground">
              Último «Recalcular todos»: {progress.hechos} hechos{progress.errores ? `, ${progress.errores} con error` : ""}{progress.esperando ? `, ${progress.esperando} esperando a la IA` : ""} de {progress.total}.
              {progress.errores > 0 && !running && (
                <Button size="sm" variant="outline" className="ml-2 h-7" onClick={retry}><RefreshCw className="h-3.5 w-3.5" /> Reintentar {progress.errores} con error</Button>
              )}
            </p>
          )}
          <div className="flex flex-wrap items-end gap-4">
            <label className="space-y-1 text-xs font-medium text-muted-foreground">
              <span>Descuento de negociación (%)</span>
              <div className="flex gap-1.5">
                <input type="number" min={0} max={30} step={0.5} value={negociacion} onChange={e => setNegociacion(e.target.value)}
                  className="h-8 w-20 rounded-md border bg-background px-2 text-sm tabular outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />
                <Button size="sm" variant="outline" className="h-8" onClick={saveNegotiation}>Guardar</Button>
              </div>
            </label>
            <label className="space-y-1 text-xs font-medium text-muted-foreground">
              <span>Buscar en Wallapop</span>
              <select value={ambito} onChange={e => saveAmbito(e.target.value as "espana" | "cataluna")}
                className="block h-8 rounded-md border bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                <option value="espana">Toda España</option>
                <option value="cataluna">Solo Cataluña</option>
              </select>
            </label>
            <div className="text-xs text-muted-foreground">
              <p className="font-medium">Gasto de IA este mes{spend ? `: ${totalUsd.toFixed(3)} $` : ""}</p>
              {spend?.length ? spend.map(s => (
                <p key={s.modelo} className="tabular">{s.modelo.replace("claude-", "")}: {s.llamadas} llamadas · {s.usd.toFixed(4)} $</p>
              )) : spend ? <p>Ninguna llamada todavía</p> : null}
            </div>
          </div>
          <EquipmentSettings />
          <PhotoSettings />
        </div>
      )}
    </div>
  )
}
