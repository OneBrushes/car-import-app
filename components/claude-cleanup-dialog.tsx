"use client"

// Botones «Eliminar descartados» / «Eliminar vendidos»: tres modos y, al acabar, cuánto se ha ahorrado (base de datos y fotos).
//   fotos     → borra todas las fotos y deja solo los datos básicos del coche
//   primera   → deja solo la foto principal (reducida a 900 px en este navegador) y los datos básicos
//   comprimir → deja los datos básicos y reduce las fotos (las reduce este navegador: el servidor no puede) a 900 px
//   eliminar  → borra el coche por completo
// El servidor trabaja por tandas (workers/nordrive-mcp/src/limpieza.ts); aquí se repite hasta que no queda ninguno.
import { useState } from "react"
import { Loader2, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { supabase } from "@/lib/supabase"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ventaApi } from "@/components/spain-comparables"

const MCP_WORKER_URL = process.env.NEXT_PUBLIC_MCP_WORKER || "https://nordrive-mcp.infonordrive.workers.dev"
type Modo = "fotos" | "comprimir" | "primera" | "eliminar"

interface Batch {
  procesados: number
  quedan: number
  db_antes: number | null
  db_despues: number | null
  fotos_antes: number
  fotos_despues: number
  para_comprimir?: { id: string; path: string; url: string; size: number }[]
}

export const fmtBytes = (b: number) =>
  b >= 1048576 ? `${(b / 1048576).toLocaleString("es-ES", { maximumFractionDigits: 1 })} MB` : `${Math.max(0, Math.round(b / 1024)).toLocaleString("es-ES")} KB`

/** Reduce una foto en el navegador: lado mayor 900 px, WebP (o JPEG si el navegador no sabe hacer WebP) */
async function shrink(url: string): Promise<Blob | null> {
  try {
    const res = await fetch(url, { cache: "no-store" })
    if (!res.ok) return null
    const bmp = await createImageBitmap(await res.blob())
    const scale = Math.min(1, 900 / Math.max(bmp.width, bmp.height))
    const canvas = document.createElement("canvas")
    canvas.width = Math.round(bmp.width * scale)
    canvas.height = Math.round(bmp.height * scale)
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    const toBlob = (type: string) => new Promise<Blob | null>(r => canvas.toBlob(r, type, 0.6))
    const webp = await toBlob("image/webp")
    return webp?.type === "image/webp" ? webp : await toBlob("image/jpeg")
  } catch {
    return null
  }
}

const OPTIONS: { modo: Modo; titulo: string; texto: string }[] = [
  { modo: "primera", titulo: "Dejar solo la foto principal (comprimida) y compactar la información", texto: "Borra todas las fotos menos la principal, que se reduce a 900 px, y deja solo los datos básicos. La tarjeta sigue enseñando el coche y ocupa lo mínimo." },
  { modo: "fotos", titulo: "Borrar solo las fotos y comprimir la información", texto: "El coche sigue en la lista con sus datos básicos (marca, modelo, año, km, precios, notas y mensajes), sin fotos. Se borran los cálculos guardados, los comparables y el historial." },
  { modo: "comprimir", titulo: "Comprimir todo, también las fotos", texto: "Igual que la anterior, pero las fotos se quedan, reducidas al mínimo (900 px). Tarda un poco: las reduce este navegador." },
  { modo: "eliminar", titulo: "Eliminar todo", texto: "Borra los coches por completo, con fotos, mensajes y todo. No se puede deshacer." },
]

export function ClaudeCleanupDialog({ estado, count, onDone }: { estado: "descartado" | "retirado"; count: number; onDone: () => void }) {
  const que = estado === "retirado" ? "vendidos" : "descartados"
  const [open, setOpen] = useState(false)
  const [modo, setModo] = useState<Modo>("primera")
  const [confirm, setConfirm] = useState("")
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<{ coches: number; db: [number, number] | null; fotos: [number, number] } | null>(null)

  const upload = async (p: { id: string; path: string }, blob: Blob) => {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) throw new Error("Tu sesión ha caducado")
    const res = await fetch(`${MCP_WORKER_URL}/api/coches/foto?id=${encodeURIComponent(p.id)}&path=${encodeURIComponent(p.path)}`, {
      method: "POST", headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": blob.type }, body: blob,
    })
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Error ${res.status}`)
  }

  const run = async () => {
    if (modo === "eliminar" && confirm.trim().toUpperCase() !== "BORRAR") { toast.error("Escribe BORRAR para eliminar del todo"); return }
    let coches = 0, dbA = 0, dbD = 0, dbOk = true, fA = 0, fD = 0
    setResult(null)
    try {
      for (let i = 0; i < 80; i++) {
        setBusy(`${coches}/${count} coches`)
        const r = await ventaApi<Batch>("/api/coches/limpiar", { estado, modo })
        coches += r.procesados
        if (r.db_antes == null || r.db_despues == null) dbOk = false
        else { dbA += r.db_antes; dbD += r.db_despues }
        fA += r.fotos_antes; fD += r.fotos_despues
        // «comprimir»: cada foto se reduce aquí y se sube en su misma ruta (solo si queda más pequeña)
        const fotos = r.para_comprimir ?? []
        for (let j = 0; j < fotos.length; j++) {
          setBusy(`${coches}/${count} coches · foto ${j + 1}/${fotos.length}`)
          const blob = await shrink(fotos[j].url)
          if (!blob || blob.size >= fotos[j].size * 0.9) continue
          try { await upload(fotos[j], blob); fD -= fotos[j].size - blob.size } catch { /* se queda la original */ }
        }
        if (!r.quedan || !r.procesados) break
      }
      setResult({ coches, db: dbOk ? [dbA, dbD] : null, fotos: [fA, fD] })
      toast.success(`${coches} coche(s) ${que}: ahorrado ${fmtBytes(fA - fD + (dbOk ? dbA - dbD : 0))}`)
    } catch (e: any) {
      toast.error(`Se han hecho ${coches}; el resto falló: ${e?.message ?? e}`)
      setResult({ coches, db: dbOk ? [dbA, dbD] : null, fotos: [fA, fD] })
    } finally {
      setBusy(null)
      onDone()
    }
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => { setResult(null); setConfirm(""); setOpen(true) }} disabled={!count}
        className="text-destructive hover:text-destructive" title={`Liberar espacio con los coches ${que}`}>
        <Trash2 className="h-4 w-4" /> Eliminar {que} <span className="tabular opacity-60">{count}</span>
      </Button>
      <Dialog open={open} onOpenChange={o => { if (!busy) setOpen(o) }}>
        <DialogContent className="max-w-lg">
          <DialogTitle>Liberar espacio · {count} coche(s) {que}</DialogTitle>
          <DialogDescription>Elige qué hacer con ellos. Al acabar te digo cuánto ha bajado la base de datos y las fotos.</DialogDescription>

          {result ? (
            <div className="space-y-2 rounded-lg border bg-success/5 p-4 text-sm">
              <p className="font-medium">Hecho: {result.coches} coche(s)</p>
              {result.db
                ? <p>Base de datos: {fmtBytes(result.db[0])} → {fmtBytes(result.db[1])} <b className="text-success">(−{fmtBytes(result.db[0] - result.db[1])})</b></p>
                : <p className="text-muted-foreground">Base de datos: no se ha podido medir (falta ejecutar supabase/2026-12_espacio.sql).</p>}
              <p>Fotos: {fmtBytes(result.fotos[0])} → {fmtBytes(result.fotos[1])} <b className="text-success">(−{fmtBytes(result.fotos[0] - result.fotos[1])})</b></p>
              <p className="font-semibold">Total ahorrado: {fmtBytes(result.fotos[0] - result.fotos[1] + (result.db ? result.db[0] - result.db[1] : 0))}</p>
              <div className="flex justify-end"><Button size="sm" onClick={() => setOpen(false)}>Cerrar</Button></div>
            </div>
          ) : (
            <>
              <div className="space-y-2">
                {OPTIONS.map(o => (
                  <label key={o.modo} className={`flex cursor-pointer gap-3 rounded-lg border p-3 text-sm transition-colors ${modo === o.modo ? (o.modo === "eliminar" ? "border-destructive bg-destructive/5" : "border-primary bg-primary/5") : "hover:bg-accent"}`}>
                    <input type="radio" name={`modo-${estado}`} checked={modo === o.modo} onChange={() => setModo(o.modo)} className="mt-1" disabled={!!busy} />
                    <span>
                      <span className="block font-medium">{o.titulo}</span>
                      <span className="text-xs text-muted-foreground">{o.texto}</span>
                    </span>
                  </label>
                ))}
              </div>
              {modo === "eliminar" && (
                <label className="block space-y-1 text-sm">
                  <span>Para confirmar, escribe <b>BORRAR</b>:</span>
                  <input value={confirm} onChange={e => setConfirm(e.target.value)} disabled={!!busy}
                    className="h-9 w-full rounded-md border bg-background px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />
                </label>
              )}
              <div className="flex items-center justify-end gap-2">
                {busy && <span className="mr-auto text-xs text-muted-foreground">{busy}…</span>}
                <Button variant="outline" size="sm" onClick={() => setOpen(false)} disabled={!!busy}>Cancelar</Button>
                <Button size="sm" variant={modo === "eliminar" ? "destructive" : "default"} onClick={run}
                  disabled={!!busy || (modo === "eliminar" && confirm.trim().toUpperCase() !== "BORRAR")}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  {modo === "eliminar" ? "Eliminar todo" : modo === "comprimir" ? "Comprimir" : modo === "primera" ? "Dejar solo la principal" : "Borrar fotos y comprimir"}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
