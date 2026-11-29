"use client"

// Estadísticas del formulario «Pide tu coche» de la web: cuánta gente lo ve, lo empieza, hasta qué pregunta llega y lo envía.
// Datos: función form_stats (supabase/2026-11_formulario_y_resenas.sql), eventos anónimos que apunta la web.
import { useCallback, useEffect, useState } from "react"
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { Loader2 } from "lucide-react"
import { supabase } from "@/lib/supabase"
import { cn } from "@/lib/utils"

interface FormStats {
  web_visitors: number
  opens: number; people_open: number
  started: number; people_started: number
  sent: number; people_sent: number
  by_step: { step: number; sessions: number }[]
  by_day: { day: string; opens: number; started: number; sent: number }[]
  by_source: { source: string; opens: number; sent: number }[]
  by_hour: { hour: number; opens: number; sent: number }[]
}

const STEP_LABELS = ["Nombre", "Email", "De dónde es", "Uso", "Presupuesto", "Marca o modelo", "Cuándo lo quiere", "Qué quiere conseguir", "Qué le frena", "Teléfono", "Cómo nos conoció"]
const PERIODS = [{ days: 7, label: "7 días" }, { days: 30, label: "30 días" }, { days: 90, label: "90 días" }, { days: 0, label: "Todo" }]
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)} %` : "—")

export function FormStatsView({ recent }: { recent: { nombre: string; creado_en: string; coche_buscado: string | null }[] }) {
  const [days, setDays] = useState(30)
  const [stats, setStats] = useState<FormStats | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setStats(null); setError(null)
    const { data, error } = await supabase.rpc("form_stats", { days })
    if (error) { setError(/form_stats|PGRST202|42883/.test(`${error.message} ${error.code}`) ? "missing" : error.message); return }
    setStats(data as FormStats)
  }, [days])
  useEffect(() => { load() }, [load])

  if (error === "missing") {
    return <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">Falta ejecutar <code>supabase/2026-11_formulario_y_resenas.sql</code> en Supabase.</div>
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg bg-muted p-1">
          {PERIODS.map(p => (
            <button key={p.days} onClick={() => setDays(p.days)}
              className={cn("rounded-md px-3 py-1.5 text-sm font-medium transition-all", days === p.days ? "bg-background text-foreground shadow-xs" : "text-muted-foreground")}>
              {p.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">Se cuenta desde que se activó la medición. Anónimo: sin cookies ni datos personales.</p>
      </div>

      {error ? <p className="text-sm text-destructive">{error}</p> : !stats ? (
        <div className="flex justify-center p-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : (
        <>
          {/* Embudo principal */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Kpi label="Visitantes de la web" value={stats.web_visitors} hint="Personas distintas" />
            <Kpi label="Abrieron el formulario" value={stats.people_open} hint={`${stats.opens} veces · ${pct(stats.people_open, stats.web_visitors)} de las visitas`} />
            <Kpi label="Empezaron" value={stats.people_started} hint={`${pct(stats.started, stats.opens)} de los que lo abren`} />
            <Kpi label="Lo enviaron" value={stats.people_sent} hint={`${pct(stats.sent, stats.started)} de los que empiezan`} strong />
            <Kpi label="Conversión total" value={pct(stats.people_sent, stats.web_visitors)} hint="Visitantes que acaban enviándolo" />
          </div>

          <div className="grid gap-6 xl:grid-cols-2">
            {/* Hasta dónde llegan */}
            <Card title="Hasta qué pregunta llegan" hint="De las veces que se empezó el formulario">
              <StepFunnel stats={stats} />
            </Card>

            {/* Por día */}
            <Card title="Por día" hint="Aperturas, empezados y enviados">
              {stats.by_day.length === 0 ? <Empty /> : (
                <div className="h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={stats.by_day.map(d => ({ ...d, label: new Date(d.day).toLocaleDateString("es-ES", { day: "numeric", month: "short" }) }))}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border" />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={28} />
                      <Tooltip cursor={{ fill: "hsl(var(--muted))", opacity: 0.4 }} contentStyle={{ borderRadius: 8, fontSize: 12 }} />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Bar dataKey="opens" name="Abiertos" fill="#94a3b8" radius={[3, 3, 0, 0]} />
                      <Bar dataKey="started" name="Empezados" fill="#64748b" radius={[3, 3, 0, 0]} />
                      <Bar dataKey="sent" name="Enviados" fill="#16a34a" radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Card>

            {/* Desde dónde */}
            <Card title="Desde qué botón lo abren">
              {stats.by_source.length === 0 ? <Empty /> : (
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-xs text-muted-foreground"><th className="pb-2 font-medium">Botón · página</th><th className="pb-2 text-right font-medium">Abiertos</th><th className="pb-2 text-right font-medium">Enviados</th><th className="pb-2 text-right font-medium">Conv.</th></tr></thead>
                  <tbody className="divide-y">
                    {stats.by_source.map(s => (
                      <tr key={s.source}><td className="py-1.5 pr-2">{s.source}</td><td className="py-1.5 text-right tabular">{s.opens}</td><td className="py-1.5 text-right tabular">{s.sent}</td><td className="py-1.5 text-right tabular text-muted-foreground">{pct(s.sent, s.opens)}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>

            {/* A qué hora */}
            <Card title="A qué hora lo abren" hint="Hora de España">
              {stats.by_hour.length === 0 ? <Empty /> : <HourBars data={stats.by_hour} />}
            </Card>
          </div>

          {/* Cuándo llegaron las últimas */}
          <Card title="Últimas solicitudes recibidas">
            {recent.length === 0 ? <Empty text="Aún no ha llegado ninguna." /> : (
              <ul className="divide-y text-sm">
                {recent.slice(0, 10).map((r, i) => (
                  <li key={i} className="flex items-baseline justify-between gap-3 py-1.5">
                    <span className="min-w-0 truncate"><span className="font-medium">{r.nombre}</span>{r.coche_buscado && <span className="text-muted-foreground"> · {r.coche_buscado.replace(/\s+/g, " ").slice(0, 60)}</span>}</span>
                    <span className="shrink-0 tabular text-xs text-muted-foreground">{new Date(r.creado_en).toLocaleString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  )
}

function Kpi({ label, value, hint, strong }: { label: string; value: number | string; hint?: string; strong?: boolean }) {
  return (
    <div className={cn("rounded-xl border bg-card p-4 shadow-xs", strong && "border-success/40 bg-success/5")}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("mt-1 text-2xl font-bold tabular", strong && "text-success")}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

function Card({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-4 shadow-xs">
      <div className="mb-3"><h3 className="font-semibold">{title}</h3>{hint && <p className="text-xs text-muted-foreground">{hint}</p>}</div>
      {children}
    </section>
  )
}

function Empty({ text = "Aún no hay datos en este periodo." }: { text?: string }) {
  return <p className="py-6 text-center text-sm text-muted-foreground">{text}</p>
}

/** Barras por pregunta: cuántos llegan y dónde se pierde más gente */
function StepFunnel({ stats }: { stats: FormStats }) {
  const base = Math.max(stats.started, 1)
  const drops = stats.by_step.map((s, i) => (i === 0 ? stats.started - s.sessions : stats.by_step[i - 1].sessions - s.sessions))
  const worst = Math.max(...drops.slice(1), 0)
  if (!stats.started) return <Empty />
  return (
    <div className="space-y-1.5">
      {stats.by_step.map((s, i) => {
        const drop = drops[i]
        return (
          <div key={s.step} className="grid grid-cols-[8.5rem_1fr_4.5rem] items-center gap-2 text-sm">
            <span className="truncate text-muted-foreground"><span className="tabular">{s.step}.</span> {STEP_LABELS[i]}</span>
            <div className="h-5 overflow-hidden rounded bg-muted">
              <div className="h-full rounded bg-primary/80 transition-all" style={{ width: `${(s.sessions / base) * 100}%` }} />
            </div>
            <span className="text-right tabular">
              {s.sessions}
              {i > 0 && drop > 0 && <span className={cn("ml-1 text-xs", drop === worst ? "font-semibold text-destructive" : "text-muted-foreground")}>−{drop}</span>}
            </span>
          </div>
        )
      })}
      <div className="grid grid-cols-[8.5rem_1fr_4.5rem] items-center gap-2 border-t pt-1.5 text-sm font-medium">
        <span>Enviado ✓</span>
        <div className="h-5 overflow-hidden rounded bg-muted"><div className="h-full rounded bg-success" style={{ width: `${(stats.sent / base) * 100}%` }} /></div>
        <span className="text-right tabular text-success">{stats.sent}</span>
      </div>
      {worst > 0 && <p className="pt-1 text-xs text-muted-foreground">En rojo, la pregunta donde más gente lo deja.</p>}
    </div>
  )
}

function HourBars({ data }: { data: { hour: number; opens: number; sent: number }[] }) {
  const byHour = Array.from({ length: 24 }, (_, h) => data.find(d => d.hour === h) ?? { hour: h, opens: 0, sent: 0 })
  const max = Math.max(...byHour.map(h => h.opens), 1)
  return (
    <div>
      <div className="flex h-32 items-end gap-[3px]">
        {byHour.map(h => (
          <div key={h.hour} className="group relative flex flex-1 flex-col justify-end" title={`${h.hour}:00 · ${h.opens} abiertos · ${h.sent} enviados`}>
            <div className="w-full rounded-t bg-primary/70" style={{ height: `${(h.opens / max) * 100}%`, minHeight: h.opens ? 3 : 0 }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-muted-foreground tabular"><span>0 h</span><span>6 h</span><span>12 h</span><span>18 h</span><span>23 h</span></div>
    </div>
  )
}
