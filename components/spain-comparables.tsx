"use client"

// Precio de venta en España con comparables (Wallapop + AutoScout24.es): sección de la tarjeta de cada coche de Claude.
// Lo calcula el Worker (workers/nordrive-mcp/src/venta.ts); aquí se ve, se fuerza con «Recalcular» y se decide sobre las propuestas.
import { useEffect, useState } from "react"
import { AlertTriangle, ChevronDown, ChevronUp, ExternalLink, Loader2, Pencil, RefreshCw, Scale } from "lucide-react"
import { toast } from "sonner"
import { supabase } from "@/lib/supabase"
import { formatEUR } from "@/lib/import-costs"
import { Button } from "@/components/ui/button"
import type { ClaudeCar } from "@/lib/claude-cars"
import { useCarDetails } from "@/lib/claude-car-columns"
import { BODY_LABELS, type BodyType } from "@/lib/spain-prices/classify"
import { EXTRA_BY_ID, EXTRA_IDS, type ComparableEquipment } from "@/lib/spain-prices/equipment"

const MCP_WORKER_URL = process.env.NEXT_PUBLIC_MCP_WORKER || "https://nordrive-mcp.infonordrive.workers.dev"

/** Llamada a /api/venta/* del Worker con la sesión de la cuenta dueña */
export async function ventaApi<T = any>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error("Tu sesión ha caducado")
  // path relativo a /api/venta/, o absoluto si empieza por «/» (p. ej. /api/coches/borrar-descartados)
  const res = await fetch(`${MCP_WORKER_URL}${path.startsWith("/") ? path : `/api/venta/${path}`}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || json.resumen || `Error ${res.status}`)
  return json as T
}

export const CONFIDENCE_STYLES: Record<string, string> = {
  alta: "bg-success/15 text-success",
  media: "bg-warning/15 text-warning",
  baja: "bg-destructive/15 text-destructive",
}

const SOURCE_LABELS: Record<string, string> = { claude: "de Claude", comparables: "comparables", manual: "a mano" }

/** Qué quiere decir la confianza del precio (se ve al pasar el ratón o mantener pulsado) */
export const CONFIDENCE_HELP: Record<string, string> = {
  alta: "Confianza alta: 8 o más anuncios muy parecidos en España (mismo acabado, año ±1, km ±35.000). El precio es fiable.",
  media: "Confianza media: entre 4 y 7 anuncios parecidos, o anuncios que no dicen el acabado, o hubo que ampliar a año ±2 y km ±50.000. Orientativo pero razonable.",
  baja: "Confianza baja: menos de 4 anuncios parecidos en España, o solo se encontraron con otros acabados. Tómalo solo como orientación y compruébalo en «Comparables en España».",
}

interface ComparableRow {
  id: number
  fuente: string
  url: string
  titulo: string | null
  precio: number
  anio: number | null
  km: number | null
  cv: number | null
  carroceria: string | null
  acabado: string | null
  dias_publicado: number | null
  clasificacion: string | null
  usado: boolean
  peso: number | null
  motivo: string | null
  equipamiento?: ComparableEquipment | null
  ajuste_equipamiento?: number | null
  /** Vendedor profesional / particular (null = no se sabe); sin el SQL 2026-12_vendedor_duplicados.sql no viene */
  profesional?: boolean | null
  vendedor?: string | null
}

/** Motivo de descarte con el enlace del anuncio con el que coincide (duplicados) como enlace */
function MotivoText({ motivo }: { motivo: string }) {
  const parts = motivo.split(/(https?:\/\/[^\s)]+)/)
  return <>{parts.map((p, i) => (/^https?:\/\//.test(p) ? <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="underline">ver anuncio</a> : p))}</>
}

/** Fila «Venta estimada» de la tarjeta: precio, de dónde sale, confianza y lápiz para ponerlo a mano */
export function SalePriceValue({ car, onPatch }: { car: ClaudeCar; onPatch: (changes: Partial<ClaudeCar>) => void }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState("")
  const [saving, setSaving] = useState(false)
  const save = async () => {
    const precio = Number(value.replace(/\./g, "").replace(",", "."))
    if (!(precio > 0)) { toast.error("Escribe un precio válido"); return }
    setSaving(true)
    try {
      const { car: saved } = await ventaApi<{ car: ClaudeCar }>("precio", { id: car.id, accion: "manual", precio })
      onPatch(saved)
      setEditing(false)
      toast.success("Precio de venta puesto a mano: los recálculos ya no lo cambiarán (te propondrán otro si lo ven distinto)")
    } catch (e: any) {
      toast.error("No se pudo guardar: " + (e?.message ?? e))
    } finally {
      setSaving(false)
    }
  }
  if (editing) {
    return (
      <span className="flex items-center justify-end gap-1">
        <input autoFocus type="number" inputMode="numeric" step={100} value={value} onChange={e => setValue(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false) }}
          className="h-7 w-24 rounded-md border bg-background px-2 text-right text-sm tabular outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />
        <Button size="sm" className="h-7 px-2" onClick={save} disabled={saving}>{saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "OK"}</Button>
      </span>
    )
  }
  return (
    <span className="inline-flex flex-col items-end">
      <span className="inline-flex items-center gap-1">
        {car.precio_venta_estimado_espana ? formatEUR(car.precio_venta_estimado_espana) : "—"}
        <button type="button" title="Poner el precio a mano" className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => { setValue(String(car.precio_venta_estimado_espana ?? "")); setEditing(true) }}>
          <Pencil className="h-3 w-3" />
        </button>
      </span>
      {(car.precio_venta_fuente || car.confianza_precio) && (
        <span className="flex items-center gap-1 text-xs font-normal text-muted-foreground">
          {car.precio_venta_fuente && SOURCE_LABELS[car.precio_venta_fuente]}{car.precio_venta_fuente === "comparables" && car.n_comparables != null ? ` (${car.n_comparables})` : ""}
          {car.precio_venta_fuente === "comparables" && car.confianza_precio && (
            <span title={CONFIDENCE_HELP[car.confianza_precio]} className={`cursor-help rounded px-1 text-[10px] font-semibold uppercase ${CONFIDENCE_STYLES[car.confianza_precio]}`}>{car.confianza_precio}</span>
          )}
        </span>
      )}
    </span>
  )
}

/** Aviso de propuesta pendiente (precio manual distinto de lo que dicen los comparables) */
export function SalePriceReview({ car, onPatch }: { car: ClaudeCar; onPatch: (changes: Partial<ClaudeCar>) => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  if (!car.revisar_precio || car.precio_venta_propuesto == null) return null
  const act = async (accion: "aplicar" | "mantener") => {
    setBusy(accion)
    try {
      const { car: saved } = await ventaApi<{ car: ClaudeCar }>("precio", { id: car.id, accion })
      onPatch(saved)
      toast.success(accion === "aplicar" ? "Aplicado el precio de los comparables" : "Te quedas con tu precio")
    } catch (e: any) {
      toast.error("No se pudo guardar: " + (e?.message ?? e))
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
      <p className="flex gap-1.5 text-warning">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          {car.precio_venta_fuente === "manual" ? "Tu precio a mano es " : "El precio actual es "}<b>{formatEUR(car.precio_venta_estimado_espana ?? 0)}</b>;
          {" "}los comparables proponen <b>{formatEUR(car.precio_venta_propuesto)}</b>
          {car.beneficio_propuesto != null && <> (beneficio {formatEUR(car.beneficio_propuesto)})</>}
          {car.precio_venta_fuente !== "manual" && car.n_comparables != null && car.n_comparables < 3 && <>, pero con solo {car.n_comparables} comparable(s): compruébalos antes de aplicarlo</>}.
        </span>
      </p>
      <div className="flex gap-1.5">
        <Button size="sm" className="h-7" onClick={() => act("aplicar")} disabled={!!busy}>{busy === "aplicar" && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Aplicar propuesta</Button>
        <Button size="sm" variant="outline" className="h-7" onClick={() => act("mantener")} disabled={!!busy}>{busy === "mantener" && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Mantener el mío</Button>
      </div>
    </div>
  )
}

/** Sección plegable «Comparables en España»: estadísticas, anuncios usados (con enlace) y descartados con el motivo */
export function SpainComparables({ car, onPatch }: { car: ClaudeCar; onPatch: (changes: Partial<ClaudeCar>) => void }) {
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<ComparableRow[] | null>(null)
  const [showRejected, setShowRejected] = useState(false)
  const [recalculating, setRecalculating] = useState(false)
  // Resumen y avisos del recálculo: la lista no los trae, se piden al abrir
  useCarDetails(car, open, onPatch)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    supabase.from("comparables_espana").select("*").eq("coche_id", car.id).order("usado", { ascending: false }).order("precio").then(({ data, error }) => {
      if (cancelled) return
      if (error) { setRows([]); if (!/comparables_espana/.test(error.message)) toast.error(error.message) }
      else setRows((data as ComparableRow[]) ?? [])
    })
    return () => { cancelled = true }
  }, [open, car.id, car.fecha_recalculo])

  const recalc = async () => {
    setRecalculating(true)
    try {
      const out = await ventaApi<{ resumen: string; car: ClaudeCar }>("recalcular", { id: car.id })
      if (out.car) onPatch(out.car)
      toast.success(out.resumen, { duration: 8000 })
      setOpen(true)
    } catch (e: any) {
      toast.error("No se pudo recalcular: " + (e?.message ?? e))
    } finally {
      setRecalculating(false)
    }
  }

  const used = rows?.filter(r => r.usado) ?? []
  const rejected = rows?.filter(r => !r.usado) ?? []
  const when = car.fecha_recalculo ? new Date(car.fecha_recalculo).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : null

  return (
    <div className="rounded-lg border">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button type="button" onClick={() => setOpen(v => !v)} className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm font-medium">
          <Scale className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="truncate">Comparables en España</span>
          {car.n_comparables != null && car.fecha_recalculo && <span className="tabular text-xs text-muted-foreground">{car.n_comparables}</span>}
          {car.confianza_precio && <span title={CONFIDENCE_HELP[car.confianza_precio]} className={`cursor-help rounded px-1 text-[10px] font-semibold uppercase ${CONFIDENCE_STYLES[car.confianza_precio]}`}>{car.confianza_precio}</span>}
          {open ? <ChevronUp className="ml-auto h-3.5 w-3.5 shrink-0" /> : <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0" />}
        </button>
        <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={recalc} disabled={recalculating} title="Buscar comparables ahora (tarda unos 20 s)">
          {recalculating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} {recalculating ? "Buscando…" : "Recalcular"}
        </Button>
      </div>

      {open && (
        <div className="space-y-2 border-t px-3 py-2 text-xs">
          {!car.fecha_recalculo ? (
            <p className="text-muted-foreground">Aún no se ha calculado. Pulsa «Recalcular» para buscar anuncios parecidos en coches.net, Wallapop y AutoScout24.es.</p>
          ) : (
            <>
              <dl className="grid grid-cols-3 gap-2 text-center">
                {([["p25", car.comparables_p25], ["Mediana", car.comparables_mediana], ["p75", car.comparables_p75]] as const).map(([label, v]) => (
                  <div key={label} className="rounded-md bg-muted/60 px-1 py-1.5">
                    <dt className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</dt>
                    <dd className="tabular font-semibold">{v != null ? formatEUR(v) : "—"}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-muted-foreground">
                {[
                  car.carroceria ? BODY_LABELS[car.carroceria as BodyType] ?? car.carroceria : null,
                  car.acabado ? `acabado ${car.acabado}` : null,
                  when ? `calculado el ${when}` : null,
                ].filter(Boolean).join(" · ")}
              </p>
              {car.portales_faltan?.length ? (
                <p className="flex gap-1 rounded-md bg-destructive/10 px-2 py-1 font-medium text-destructive" data-portales-faltan>
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> Resultado incompleto: faltó {car.portales_faltan.join(" y ")}. La confianza queda en «baja».
                </p>
              ) : null}
              <p className="text-muted-foreground" data-dias-publicado>
                <span className="font-medium text-foreground">Días publicado (mediana): </span>
                {car.dias_publicado_mediana != null
                  ? `${car.dias_publicado_mediana} días${car.dias_publicado_n != null ? ` (${car.dias_publicado_n} anuncios)` : ""}`
                  : "sin datos suficientes"}
                <span className="block text-[11px]">Solo anuncios activos de Wallapop; los que llevan más tiempo suelen estar caros.</span>
              </p>
              {car.resumen_comparables && <p className="whitespace-pre-line text-muted-foreground">{car.resumen_comparables}</p>}
              {car.avisos_recalculo && <p className="flex gap-1 text-warning"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {car.avisos_recalculo}</p>}

              {rows == null ? (
                <div className="flex justify-center py-2"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
              ) : (
                <>
                  {used.length > 0 && <ComparableList rows={used} />}
                  {rejected.length > 0 && (
                    <>
                      <button type="button" onClick={() => setShowRejected(v => !v)} className="font-medium text-muted-foreground hover:text-foreground">
                        {showRejected ? "Ocultar" : "Ver"} {rejected.length} descartado(s)
                      </button>
                      {showRejected && <ComparableList rows={rejected} rejected />}
                    </>
                  )}
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

function ComparableList({ rows, rejected }: { rows: ComparableRow[]; rejected?: boolean }) {
  return (
    <ul className="max-h-72 divide-y overflow-y-auto rounded-md border">
      {rows.map(r => (
        <li key={r.id} className={`flex items-start gap-2 px-2 py-1.5 ${rejected ? "opacity-70" : ""}`}>
          <div className="min-w-0 flex-1">
            <a href={r.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 font-medium hover:underline">
              <span className="truncate">{r.titulo || "Anuncio"}</span> <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
            </a>
            <p className="tabular text-muted-foreground">
              {[r.anio, r.km != null ? `${r.km.toLocaleString("es-ES")} km` : null, r.cv ? `${r.cv} CV` : null, r.acabado ?? "acabado sin indicar",
                r.dias_publicado != null ? `${r.dias_publicado} d` : null, r.fuente === "autoscout24" ? "AutoScout24" : r.fuente === "cochesnet" ? "coches.net" : "Wallapop",
                r.profesional === true ? (r.vendedor ? `profesional (${r.vendedor})` : "profesional") : r.profesional === false ? "particular" : null].filter(Boolean).join(" · ")}
              {r.peso != null && r.peso < 1 && r.peso > 0 && " · pesa la mitad"}
            </p>
            {r.equipamiento && (EXTRA_IDS.some(id => r.equipamiento?.[id] != null) || r.equipamiento.probable_no?.length) && (
              <p className="text-muted-foreground/80" title="«¿sin …?» = probablemente no lo tiene (enumera su equipamiento y no lo nombra) · 📷 = visto en las fotos">
                {[
                  ...EXTRA_IDS.filter(id => r.equipamiento?.[id] != null).map(id => `${r.equipamiento![id] ? "" : "sin "}${EXTRA_BY_ID[id].short}${r.equipamiento!.por_foto?.includes(id) ? " 📷" : ""}`),
                  ...(r.equipamiento.probable_no ?? []).filter(id => r.equipamiento?.[id] == null).map(id => `¿sin ${EXTRA_BY_ID[id].short}?`),
                ].join(" · ")}
              </p>
            )}
            {rejected && r.motivo && <p className="text-destructive/80"><MotivoText motivo={r.motivo} /></p>}
          </div>
          <span className="flex shrink-0 flex-col items-end">
            <span className="tabular font-semibold">{formatEUR(r.precio)}</span>
            {!!r.ajuste_equipamiento && (
              <span className="tabular text-[10px] text-muted-foreground" title="Ajuste por equipamiento: el precio con el que cuenta para el cálculo">
                {r.ajuste_equipamiento > 0 ? "+" : "−"}{formatEUR(Math.abs(r.ajuste_equipamiento))} → {formatEUR(r.precio + r.ajuste_equipamiento)}
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  )
}
