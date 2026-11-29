"use client"

// Reseñas de la web (apartado «Clientes felices con sus coches» de www.nordrivecars.com): crear, editar, ocultar,
// ordenar y foto. La web las lee en directo y, además, se regenera para que salgan en el HTML (Google).
import { useCallback, useEffect, useRef, useState } from "react"
import { ArrowDown, ArrowUp, Eye, EyeOff, ImagePlus, Loader2, Pencil, Plus, Star, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { supabase } from "@/lib/supabase"
import { rebuildSite, SITE_URL } from "@/lib/blog"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

interface Review {
  id: string; name: string; location: string | null; car: string | null; rating: number; text: string
  image_url: string | null; visible: boolean; position: number; created_at: string
}
type Draft = Omit<Review, "id" | "created_at" | "position" | "visible"> & { id?: string; visible: boolean }

const BUCKET = "web-reviews"
const EMPTY: Draft = { name: "", location: "", car: "", rating: 5, text: "", image_url: null, visible: true }
/** Fotos: las subidas son URLs completas; las de la web empiezan por / */
const imageSrc = (u: string | null) => (!u ? null : /^https?:\/\//.test(u) ? u : `${SITE_URL}${u}`)

/** Vuelve a generar la web (2–3 min) para que el HTML tenga las reseñas nuevas; en directo ya se ven al momento */
const refreshWeb = () => rebuildSite().catch(e => console.warn("No se pudo regenerar la web:", e))

export function WebReviewsEditor() {
  const [reviews, setReviews] = useState<Review[] | null>(null)
  const [missing, setMissing] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [clientReviews, setClientReviews] = useState<{ id: string; rating: number; liked: string | null; name: string; car: string | null }[]>([])

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("web_reviews").select("*").order("position").order("created_at")
    if (error) { setMissing(/web_reviews|PGRST205|42P01/.test(`${error.message} ${error.code}`)); setReviews([]); if (!/web_reviews|PGRST205/.test(error.message)) toast.error(error.message); return }
    setReviews((data ?? []) as Review[])
    // Reseñas que dejan los clientes en su área (para convertirlas en reseña de la web con un toque)
    const cr = await supabase.from("client_reviews").select("id, rating, liked, customer:customers(name), car:inventory_cars(brand, model)").order("created_at", { ascending: false }).limit(20)
    if (!cr.error) setClientReviews((cr.data ?? []).map((r: any) => ({
      id: r.id, rating: r.rating, liked: r.liked, name: r.customer?.name ?? "Cliente", car: r.car ? `${r.car.brand} ${r.car.model}` : null,
    })))
  }, [])
  useEffect(() => { load() }, [load])

  const save = async (d: Draft) => {
    if (!d.name.trim() || !d.text.trim()) { toast.error("Pon al menos el nombre y el texto"); return false }
    const row = { name: d.name.trim(), location: d.location?.trim() || null, car: d.car?.trim() || null, rating: d.rating, text: d.text.trim(), image_url: d.image_url, visible: d.visible, updated_at: new Date().toISOString() }
    const res = d.id
      ? await supabase.from("web_reviews").update(row).eq("id", d.id)
      : await supabase.from("web_reviews").insert({ ...row, position: (reviews?.length ? Math.max(...reviews.map(r => r.position)) : 0) + 1 })
    if (res.error) { toast.error(res.error.message); return false }
    toast.success(d.id ? "Reseña guardada: ya se ve en la web" : "Reseña añadida: ya se ve en la web")
    await load(); refreshWeb()
    return true
  }

  const patch = async (id: string, p: Partial<Review>, msg?: string) => {
    const { error } = await supabase.from("web_reviews").update({ ...p, updated_at: new Date().toISOString() }).eq("id", id)
    if (error) { toast.error(error.message); return }
    if (msg) toast.success(msg)
    await load(); refreshWeb()
  }

  const move = async (index: number, dir: -1 | 1) => {
    if (!reviews) return
    const other = reviews[index + dir]
    if (!other) return
    const me = reviews[index]
    // Reordena todo de 1 a n para que las posiciones queden limpias
    const order = [...reviews]
    order[index] = other; order[index + dir] = me
    setReviews(order)
    await Promise.all(order.map((r, i) => supabase.from("web_reviews").update({ position: i + 1 }).eq("id", r.id)))
    await load(); refreshWeb()
  }

  const remove = async (r: Review) => {
    if (!window.confirm(`¿Borrar la reseña de ${r.name}? Si solo quieres quitarla de la web, usa «Ocultar».`)) return
    const { error } = await supabase.from("web_reviews").delete().eq("id", r.id)
    if (error) { toast.error(error.message); return }
    if (r.image_url?.includes(`/${BUCKET}/`)) await supabase.storage.from(BUCKET).remove([r.image_url.split(`/${BUCKET}/`)[1]])
    toast.success("Reseña borrada")
    await load(); refreshWeb()
  }

  if (missing) return <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">Falta ejecutar <code>supabase/2026-11_formulario_y_resenas.sql</code> en Supabase.</div>
  if (reviews === null) return <div className="flex justify-center p-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Salen en la portada, en «Clientes felices con sus coches», en este orden. Los cambios se ven al momento en <a href={`${SITE_URL}/#testimonios`} target="_blank" rel="noopener noreferrer" className="underline">la web</a>.
        </p>
        <button onClick={() => setDraft({ ...EMPTY })} className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90">
          <Plus className="h-4 w-4" /> Nueva reseña
        </button>
      </div>

      {reviews.length === 0 ? (
        <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">No hay reseñas: el apartado no sale en la web hasta que añadas alguna.</div>
      ) : (
        <ul className="space-y-3">
          {reviews.map((r, i) => (
            <li key={r.id} className={cn("flex gap-3 rounded-xl border bg-card p-3 shadow-xs", !r.visible && "opacity-60")}>
              <div className="h-20 w-24 shrink-0 overflow-hidden rounded-lg bg-muted sm:h-24 sm:w-32">
                {imageSrc(r.image_url) ? <img src={imageSrc(r.image_url)!} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center text-xs text-muted-foreground">Sin foto</div>}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <p className="font-semibold">{r.name}</p>
                  <span className="text-xs text-muted-foreground">{[r.location, r.car].filter(Boolean).join(" · ")}</span>
                  <span className="flex">{Array.from({ length: r.rating }).map((_, k) => <Star key={k} className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />)}</span>
                  {!r.visible && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium">Oculta</span>}
                </div>
                <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">“{r.text}”</p>
                <div className="mt-2 flex flex-wrap gap-1">
                  <IconBtn label="Editar" onClick={() => setDraft({ ...r })}><Pencil className="h-3.5 w-3.5" /> Editar</IconBtn>
                  <IconBtn label={r.visible ? "Ocultar" : "Mostrar"} onClick={() => patch(r.id, { visible: !r.visible }, r.visible ? "Oculta: ya no sale en la web" : "Visible en la web")}>
                    {r.visible ? <><EyeOff className="h-3.5 w-3.5" /> Ocultar</> : <><Eye className="h-3.5 w-3.5" /> Mostrar</>}
                  </IconBtn>
                  <IconBtn label="Subir" onClick={() => move(i, -1)} disabled={i === 0}><ArrowUp className="h-3.5 w-3.5" /></IconBtn>
                  <IconBtn label="Bajar" onClick={() => move(i, 1)} disabled={i === reviews.length - 1}><ArrowDown className="h-3.5 w-3.5" /></IconBtn>
                  <IconBtn label="Borrar" onClick={() => remove(r)} danger><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      {clientReviews.length > 0 && (
        <section className="rounded-xl border border-dashed p-4">
          <h4 className="mb-2 text-sm font-medium">Reseñas de tus clientes (área de clientes)</h4>
          <p className="mb-3 text-xs text-muted-foreground">Las que dejan al recibir el coche. Toca una para convertirla en reseña de la web (podrás editarla antes de guardar).</p>
          <ul className="space-y-1.5">
            {clientReviews.filter(c => c.liked).map(c => (
              <li key={c.id}>
                <button onClick={() => setDraft({ ...EMPTY, name: shortName(c.name), car: c.car, rating: c.rating, text: c.liked ?? "" })}
                  className="w-full rounded-lg border px-3 py-2 text-left text-sm hover:bg-accent">
                  <span className="font-medium">{c.name}</span> <span className="text-amber-500">{"★".repeat(c.rating)}</span>
                  <span className="block truncate text-xs text-muted-foreground">{c.liked}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <ReviewDialog draft={draft} onClose={() => setDraft(null)} onSave={async d => { if (await save(d)) setDraft(null) }} />
    </div>
  )
}

/** "Carlos Martínez López" → "Carlos M." (privacidad del cliente) */
const shortName = (full: string) => {
  const [first, second] = full.trim().split(/\s+/)
  return second ? `${first} ${second[0].toUpperCase()}.` : first
}

function IconBtn({ children, label, onClick, disabled, danger }: { children: React.ReactNode; label: string; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button onClick={onClick} disabled={disabled} aria-label={label} title={label}
      className={cn("inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors hover:bg-accent disabled:opacity-40", danger && "hover:text-destructive")}>
      {children}
    </button>
  )
}

function ReviewDialog({ draft, onClose, onSave }: { draft: Draft | null; onClose: () => void; onSave: (d: Draft) => Promise<void> }) {
  const [d, setD] = useState<Draft>(EMPTY)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (draft) setD({ ...draft }) }, [draft])

  const upload = async (file: File | undefined) => {
    if (!file) return
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { toast.error("La foto tiene que ser JPG, PNG o WEBP"); return }
    if (file.size > 8 * 1024 * 1024) { toast.error("La foto pesa más de 8 MB"); return }
    setUploading(true)
    const path = `${Date.now()}-${file.name.normalize("NFD").replace(/[^\w.-]+/g, "_").slice(-60)}`
    const { error } = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type })
    setUploading(false)
    if (error) { toast.error(/bucket|not found/i.test(error.message) ? "Falta ejecutar supabase/2026-11_formulario_y_resenas.sql" : error.message); return }
    setD(x => ({ ...x, image_url: supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl }))
  }

  const field = "w-full rounded-md border bg-background px-3 py-2 text-base outline-none focus:ring-2 focus:ring-ring sm:text-sm"
  const src = imageSrc(d.image_url)
  return (
    <Dialog open={!!draft} onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader><DialogTitle>{d.id ? "Editar reseña" : "Nueva reseña"}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="relative aspect-[16/9] w-full overflow-hidden rounded-lg bg-muted">
            {src ? <img src={src} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Sin foto</div>}
            <div className="absolute bottom-2 right-2 flex gap-1.5">
              {src && <button onClick={() => setD(x => ({ ...x, image_url: null }))} className="rounded-md bg-black/60 px-2.5 py-1.5 text-xs font-medium text-white">Quitar</button>}
              <button onClick={() => fileRef.current?.click()} disabled={uploading} className="inline-flex items-center gap-1.5 rounded-md bg-black/60 px-2.5 py-1.5 text-xs font-medium text-white">
                {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />} {src ? "Cambiar foto" : "Subir foto"}
              </button>
            </div>
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={e => { upload(e.target.files?.[0]); e.target.value = "" }} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="col-span-2 text-xs text-muted-foreground sm:col-span-1">Nombre (p. ej. «Carlos M.»)<input className={cn(field, "mt-1")} value={d.name} onChange={e => setD({ ...d, name: e.target.value })} /></label>
            <label className="col-span-2 text-xs text-muted-foreground sm:col-span-1">Ciudad<input className={cn(field, "mt-1")} value={d.location ?? ""} onChange={e => setD({ ...d, location: e.target.value })} /></label>
            <label className="col-span-2 text-xs text-muted-foreground">Coche<input className={cn(field, "mt-1")} value={d.car ?? ""} onChange={e => setD({ ...d, car: e.target.value })} placeholder="BMW 320d" /></label>
          </div>
          <div>
            <p className="mb-1 text-xs text-muted-foreground">Estrellas</p>
            <div className="flex gap-1">
              {[1, 2, 3, 4, 5].map(n => (
                <button key={n} onClick={() => setD({ ...d, rating: n })} aria-label={`${n} estrellas`}>
                  <Star className={cn("h-7 w-7", n <= d.rating ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40")} />
                </button>
              ))}
            </div>
          </div>
          <label className="block text-xs text-muted-foreground">Texto de la reseña
            <textarea className={cn(field, "mt-1")} rows={4} maxLength={600} value={d.text} onChange={e => setD({ ...d, text: e.target.value })} />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={d.visible} onChange={e => setD({ ...d, visible: e.target.checked })} className="h-4 w-4 accent-primary" />
            Visible en la web
          </label>
          <div className="flex gap-2 pt-1">
            <button onClick={async () => { setSaving(true); await onSave(d); setSaving(false) }} disabled={saving || uploading}
              className="flex flex-1 items-center justify-center gap-2 rounded-md bg-primary px-3 py-2.5 text-sm font-medium text-primary-foreground disabled:opacity-60">
              {saving && <Loader2 className="h-4 w-4 animate-spin" />} Guardar
            </button>
            <button onClick={onClose} className="rounded-md border px-3 py-2.5 text-sm">Cancelar</button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
