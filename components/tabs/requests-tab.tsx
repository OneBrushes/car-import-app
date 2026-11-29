"use client"

// Pestaña «Solicitudes»: lo que llega desde la web www.nordrivecars.com
//   - «Pide tu coche»: el formulario de la web (antes Tally) → tabla solicitudes_importacion
//   - «Coches en venta»: «Solicitar información» de un coche publicado → tabla solicitudes_coche
//   - «Estadísticas»: cuánta gente ve el formulario, lo empieza, hasta dónde llega y lo envía
//   - «Reseñas web»: las reseñas de la portada de la web (crear, editar, ocultar, ordenar)
import { useCallback, useEffect, useMemo, useState } from "react"
import { Inbox, Loader2, RefreshCw } from "lucide-react"
import { toast } from "sonner"
import { supabase } from "@/lib/supabase"
import { CAR_REQUEST_FIELDS, CAR_REQUEST_LABELS, whatsappLink } from "@/lib/web-listings"
import { OPEN_CAR_EVENT, type OpenCarDetail } from "@/components/command-palette"
import { cn } from "@/lib/utils"
import { FormStatsView } from "@/components/requests/form-stats"
import { WebReviewsEditor } from "@/components/requests/web-reviews-editor"

type ImportState = "nueva" | "contactada" | "cliente" | "descartada"
type CarLeadState = "nueva" | "atendida" | "descartada"

interface ImportRequest extends Record<(typeof CAR_REQUEST_FIELDS)[number], string | null> {
  id: string; nombre: string; email: string; telefono: string; estado: ImportState; notas: string | null; creado_en: string
}
interface CarLead {
  id: string; comprado_id: string; nombre: string; email: string | null; telefono: string | null; mensaje: string | null
  estado: CarLeadState; creado_en: string; car?: { brand: string; model: string } | null
}

const IMPORT_STATES: { id: ImportState; label: string; cls: string }[] = [
  { id: "nueva", label: "Nueva", cls: "bg-primary text-primary-foreground" },
  { id: "contactada", label: "Contactada", cls: "bg-warning text-warning-foreground" },
  { id: "cliente", label: "Cliente", cls: "bg-success text-success-foreground" },
  { id: "descartada", label: "Descartada", cls: "bg-muted text-muted-foreground" },
]
const CAR_STATES: { id: CarLeadState; label: string; cls: string }[] = [
  { id: "nueva", label: "Nueva", cls: "bg-primary text-primary-foreground" },
  { id: "atendida", label: "Atendida", cls: "bg-success text-success-foreground" },
  { id: "descartada", label: "Descartada", cls: "bg-muted text-muted-foreground" },
]

function ago(iso: string) {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 60) return mins <= 1 ? "ahora" : `hace ${mins} min`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `hace ${hours} h`
  const days = Math.floor(hours / 24)
  return days === 1 ? "ayer" : days < 30 ? `hace ${days} días` : new Date(iso).toLocaleDateString("es-ES")
}

const missingTable = (msg: string, table: string) => new RegExp(`${table}|PGRST205|42P01`).test(msg)

export function RequestsTab({ isActive }: { isActive: boolean }) {
  const [view, setView] = useState<"import" | "cars" | "stats" | "reviews">("import")
  const [onlyOpen, setOnlyOpen] = useState(true)
  const [imports, setImports] = useState<ImportRequest[] | null>(null)
  const [carLeads, setCarLeads] = useState<CarLead[] | null>(null)
  const [missing, setMissing] = useState<{ import?: boolean; cars?: boolean }>({})
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const [a, b] = await Promise.all([
      supabase.from("solicitudes_importacion").select("*").order("creado_en", { ascending: false }).limit(300),
      supabase.from("solicitudes_coche").select("*, car:inventory_cars(brand, model)").order("creado_en", { ascending: false }).limit(300),
    ])
    setMissing({
      import: !!a.error && missingTable(`${a.error.message} ${a.error.code}`, "solicitudes_importacion"),
      cars: !!b.error && missingTable(`${b.error.message} ${b.error.code}`, "solicitudes_coche"),
    })
    if (a.error && !missingTable(`${a.error.message} ${a.error.code}`, "solicitudes_importacion")) toast.error(a.error.message)
    setImports((a.data ?? []) as ImportRequest[])
    setCarLeads((b.data ?? []) as CarLead[])
    setLoading(false)
  }, [])

  useEffect(() => { if (isActive) load() }, [isActive, load])

  const newImports = (imports ?? []).filter(r => r.estado === "nueva").length
  const newCars = (carLeads ?? []).filter(r => r.estado === "nueva").length
  const shownImports = useMemo(() => (imports ?? []).filter(r => !onlyOpen || r.estado === "nueva" || r.estado === "contactada"), [imports, onlyOpen])
  const shownCars = useMemo(() => (carLeads ?? []).filter(r => !onlyOpen || r.estado === "nueva"), [carLeads, onlyOpen])

  const updateImport = async (id: string, patch: Partial<ImportRequest>) => {
    setImports(list => (list ?? []).map(r => (r.id === id ? { ...r, ...patch } : r)))
    const { error } = await supabase.from("solicitudes_importacion").update(patch).eq("id", id)
    if (error) { toast.error(error.message); load() }
  }
  const updateCarLead = async (id: string, estado: CarLeadState) => {
    setCarLeads(list => (list ?? []).map(r => (r.id === id ? { ...r, estado } : r)))
    const { error } = await supabase.from("solicitudes_coche").update({ estado }).eq("id", id)
    if (error) { toast.error(error.message); load() }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="mb-1 text-2xl font-semibold tracking-tight">Solicitudes</h2>
          <p className="text-muted-foreground">Lo que te llega desde la web: el formulario «Pide tu coche», las preguntas de los coches en venta, sus estadísticas y las reseñas.</p>
        </div>
        <button onClick={load} disabled={loading} className="inline-flex items-center gap-2 self-start rounded-md border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-60">
          <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} /> Actualizar
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap rounded-lg bg-muted p-1">
          {([["import", "Pide tu coche", newImports], ["cars", "Coches en venta", newCars], ["stats", "Estadísticas", 0], ["reviews", "Reseñas web", 0]] as const).map(([id, label, n]) => (
            <button key={id} onClick={() => setView(id)}
              className={cn("flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-all", view === id ? "bg-background text-foreground shadow-xs" : "text-muted-foreground")}>
              {label}
              {n > 0 && <span className="rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground">{n}</span>}
            </button>
          ))}
        </div>
        {(view === "import" || view === "cars") && <label className="ml-auto flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={onlyOpen} onChange={e => setOnlyOpen(e.target.checked)} className="h-4 w-4 accent-primary" />
          Solo pendientes
        </label>}
      </div>

      {view === "stats" ? (
        <FormStatsView recent={imports ?? []} />
      ) : view === "reviews" ? (
        <WebReviewsEditor />
      ) : imports === null ? (
        <div className="flex justify-center p-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : view === "import" ? (
        missing.import ? <Missing file="supabase/2026-11_pide_tu_coche.sql" /> : shownImports.length === 0 ? (
          <Empty text={onlyOpen ? "No hay solicitudes pendientes." : "Aún no ha llegado ninguna solicitud del formulario."} />
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {shownImports.map(r => <ImportCard key={r.id} r={r} onUpdate={patch => updateImport(r.id, patch)} />)}
          </div>
        )
      ) : missing.cars ? <Missing file="supabase/2026-11_web_coches.sql" /> : shownCars.length === 0 ? (
        <Empty text={onlyOpen ? "No hay preguntas pendientes de coches en venta." : "Aún nadie ha preguntado por un coche en venta."} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {shownCars.map(l => <CarLeadCard key={l.id} l={l} onState={s => updateCarLead(l.id, s)} />)}
        </div>
      )}
    </div>
  )
}

function Missing({ file }: { file: string }) {
  return <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">Falta ejecutar <code>{file}</code> en Supabase.</div>
}

function Empty({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-dashed p-12 text-center">
      <Inbox className="mx-auto mb-3 h-8 w-8 text-muted-foreground/60" />
      <p className="text-muted-foreground">{text}</p>
    </div>
  )
}

function ContactButtons({ nombre, telefono, email, subject, greeting }: { nombre: string; telefono?: string | null; email?: string | null; subject: string; greeting: string }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {telefono && <a href={`tel:${telefono.replace(/\s/g, "")}`} className="rounded-full border px-3 py-1 text-xs font-medium hover:bg-accent">📞 Llamar</a>}
      {telefono && <a href={whatsappLink(telefono, greeting)} target="_blank" rel="noopener noreferrer" className="rounded-full border px-3 py-1 text-xs font-medium hover:bg-accent">💬 WhatsApp</a>}
      {email && <a href={`mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(greeting)}`} className="rounded-full border px-3 py-1 text-xs font-medium hover:bg-accent">✉️ Email</a>}
      <span className="sr-only">{nombre}</span>
    </div>
  )
}

function ImportCard({ r, onUpdate }: { r: ImportRequest; onUpdate: (patch: Partial<ImportRequest>) => void }) {
  const [notas, setNotas] = useState(r.notas ?? "")
  const first = r.nombre.split(" ")[0]
  const greeting = `Hola ${first}, soy de NorDrive. Hemos recibido tu solicitud para importar ${r.coche_buscado ? `un ${r.coche_buscado.split(/[.\n]/)[0].slice(0, 60)}` : "tu coche"}. ¿Cuándo te viene bien que hablemos?`
  const state = IMPORT_STATES.find(s => s.id === r.estado) ?? IMPORT_STATES[0]
  return (
    <article className={cn("rounded-xl border bg-card p-4 shadow-xs", r.estado === "nueva" && "border-primary/40")}>
      <header className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate font-semibold">{r.nombre}</h3>
          <p className="truncate text-xs text-muted-foreground">{[r.telefono, r.email].join(" · ")}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", state.cls)}>{state.label}</span>
          <span className="text-xs text-muted-foreground">{ago(r.creado_en)}</span>
        </div>
      </header>

      {r.coche_buscado && <p className="mb-3 whitespace-pre-line rounded-lg bg-muted/60 px-3 py-2 text-sm"><span className="text-xs text-muted-foreground">Busca: </span>{r.coche_buscado}</p>}
      <dl className="mb-3 grid grid-cols-1 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-2">
        {CAR_REQUEST_FIELDS.filter(f => f !== "coche_buscado" && r[f]).map(f => (
          <div key={f} className={cn("min-w-0", f === "freno" && "sm:col-span-2")}>
            <dt className="text-xs text-muted-foreground">{CAR_REQUEST_LABELS[f]}</dt>
            <dd className="whitespace-pre-line break-words">{r[f]}</dd>
          </div>
        ))}
      </dl>

      <ContactButtons nombre={r.nombre} telefono={r.telefono} email={r.email} subject="Tu coche con NorDrive" greeting={greeting} />

      <div className="mt-3 flex flex-wrap gap-1.5 border-t pt-3">
        {IMPORT_STATES.map(s => (
          <button key={s.id} onClick={() => s.id !== r.estado && onUpdate({ estado: s.id })}
            className={cn("rounded-full border px-3 py-1 text-xs font-medium transition-colors", s.id === r.estado ? `${s.cls} border-transparent` : "hover:bg-accent")}>
            {s.label}
          </button>
        ))}
      </div>
      <div className="mt-2 flex gap-2">
        <input value={notas} onChange={e => setNotas(e.target.value)} onKeyDown={e => { if (e.key === "Enter") onUpdate({ notas: notas.trim() || null }) }}
          placeholder="Notas (p. ej. «le llamo el lunes»)"
          className="min-w-0 flex-1 rounded-md border bg-background px-3 py-1.5 text-base outline-none focus:ring-2 focus:ring-ring sm:text-sm" />
        {notas !== (r.notas ?? "") && (
          <button onClick={() => onUpdate({ notas: notas.trim() || null })} className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground">Guardar</button>
        )}
      </div>
    </article>
  )
}

function CarLeadCard({ l, onState }: { l: CarLead; onState: (s: CarLeadState) => void }) {
  const title = l.car ? `${l.car.brand} ${l.car.model}` : "coche"
  const greeting = `Hola ${l.nombre.split(" ")[0]}, te escribo de NorDrive por el ${title} que viste en nuestra web.`
  const state = CAR_STATES.find(s => s.id === l.estado) ?? CAR_STATES[0]
  const openCar = () => {
    window.dispatchEvent(new CustomEvent("changeTab", { detail: { tab: "management" } }))
    setTimeout(() => window.dispatchEvent(new CustomEvent<OpenCarDetail>(OPEN_CAR_EVENT, { detail: { table: "inventory_cars", id: l.comprado_id } })), 120)
  }
  return (
    <article className={cn("rounded-xl border bg-card p-4 shadow-xs", l.estado === "nueva" && "border-primary/40")}>
      <header className="mb-2 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate font-semibold">{l.nombre}</h3>
          <p className="truncate text-xs text-muted-foreground">{[l.telefono, l.email].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", state.cls)}>{state.label}</span>
          <span className="text-xs text-muted-foreground">{ago(l.creado_en)}</span>
        </div>
      </header>
      <button onClick={openCar} className="mb-2 text-sm font-medium text-primary hover:underline">🚗 {title}</button>
      {l.mensaje && <p className="mb-3 whitespace-pre-line rounded-lg bg-muted/60 px-3 py-2 text-sm">{l.mensaje}</p>}
      <ContactButtons nombre={l.nombre} telefono={l.telefono} email={l.email} subject={title} greeting={greeting} />
      <div className="mt-3 flex flex-wrap gap-1.5 border-t pt-3">
        {CAR_STATES.map(s => (
          <button key={s.id} onClick={() => s.id !== l.estado && onState(s.id)}
            className={cn("rounded-full border px-3 py-1 text-xs font-medium transition-colors", s.id === l.estado ? `${s.cls} border-transparent` : "hover:bg-accent")}>
            {s.label}
          </button>
        ))}
      </div>
    </article>
  )
}
