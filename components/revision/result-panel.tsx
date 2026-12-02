"use client"
import { useState } from "react"
import { CheckCircle2, ClipboardCopy, FileDown, FileText, Flag, Loader2, OctagonX, TriangleAlert } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
    VERDICT_LABELS, computeVerdict, failedPoints, formatEur, revisionStats, revisionSummaryText, totalCost, type RevisionBundle,
} from "@/lib/revision-coche"
import { pdfPath, type RevisionBackend } from "@/lib/revision-api"
import { shrinkToDataUrl } from "@/lib/revision-photos"
// Import normal (no dinámico): así el PDF también se puede generar sin red con la página en caché
import { PDF_MAX_PHOTOS, PDF_PHOTO_SIDE, revisionPdfBlob, revisionPdfFileName, type PdfPhoto } from "@/lib/revision-pdf"
import { getOutbox, syncNow } from "@/lib/revision-sync"
import { CostInput } from "./point-row"
import type { RevisionHandle } from "./use-revision"

const VERDICT_STYLE = {
    ok: { cls: "bg-success text-success-foreground", icon: CheckCircle2 },
    revisar: { cls: "bg-warning text-warning-foreground", icon: TriangleAlert },
    no_comprar: { cls: "bg-destructive text-white", icon: OctagonX },
}

async function copyText(text: string) {
    try { await navigator.clipboard.writeText(text); return true } catch { }
    // Sin permiso del portapapeles (http, iOS antiguo): textarea + execCommand
    const ta = document.createElement("textarea")
    ta.value = text
    ta.style.position = "fixed"; ta.style.opacity = "0"
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand("copy")
    ta.remove()
    return ok
}

function downloadBlob(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url; a.download = name
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
}

export function ResultPanel({ bundle, rev, backend, online, compradoId }: { bundle: RevisionBundle; rev: RevisionHandle; backend: RevisionBackend; online: boolean; compradoId: string | null }) {
    const [pdfBusy, setPdfBusy] = useState<string | null>(null)
    const verdict = computeVerdict(bundle.revision, bundle.puntos)
    const stats = revisionStats(bundle.puntos)
    const fallos = failedPoints(bundle)
    const total = totalCost(bundle.puntos)
    const style = VERDICT_STYLE[verdict.veredicto]
    const Icon = style.icon
    const r = bundle.revision

    const copy = async () => {
        const ok = await copyText(revisionSummaryText(bundle))
        if (ok) toast.success("Resumen copiado: pégalo en el chat")
        else toast.error("No se pudo copiar")
    }

    const makePdf = async () => {
        setPdfBusy("Preparando fotos…")
        try {
            // Fotos de los fallos, pequeñas y de una en una (poca memoria en el móvil)
            const photos: PdfPhoto[] = []
            const paths = fallos.flatMap(f => f.fotos.map(path => ({ pointId: f.id, path }))).slice(0, PDF_MAX_PHOTOS)
            for (const [i, p] of paths.entries()) {
                setPdfBusy(`Foto ${i + 1} de ${paths.length}…`)
                const blob = await rev.photoBlob(p.path)
                if (!blob) continue
                try {
                    const small = await shrinkToDataUrl(blob, PDF_PHOTO_SIDE, 0.6)
                    photos.push({ pointId: p.pointId, ...small })
                } catch { /* foto que no se puede leer: se salta */ }
            }
            setPdfBusy("Generando PDF…")
            await new Promise(res => setTimeout(res, 30))
            const pdf = revisionPdfBlob(bundle, photos)
            const name = revisionPdfFileName(bundle)

            if (!online) {
                downloadBlob(pdf, name)
                toast.warning("Sin conexión: el PDF se ha descargado en el móvil. Genéralo otra vez con red para guardarlo en los documentos del coche.")
                return
            }
            setPdfBusy("Subiendo…")
            // Primero lo pendiente (si la revisión se creó sin red, tiene que existir en el servidor)
            await syncNow()
            if ((await getOutbox().entries(r.id)).some(e => e.kind === "create")) throw new Error("la revisión aún no se ha podido crear en el servidor; espera a que se sincronice")
            const uid = r.user_id ?? (await backend.userId())
            if (!uid) throw new Error("Inicia sesión")
            const path = pdfPath(uid, r.id)
            await backend.uploadPdf(path, pdf)
            const old = r.pdf_ruta
            await backend.patch("revisiones_coche", r.id, { pdf_ruta: path })
            rev.applyLocal({ pdf_ruta: path })
            if (old && old !== path) backend.removePhoto(old).catch(() => { })
            const docId = await backend.attachPdf({ ...r, pdf_ruta: path, comprado_id: r.comprado_id ?? compradoId })
            if (docId) rev.applyLocal({ pdf_documento_id: docId })
            downloadBlob(pdf, name)
            toast.success(docId ? "PDF guardado en los documentos del coche (Informe)" : "PDF guardado con la revisión. Se copiará a los documentos del coche al pasarlo a Comprados.")
        } catch (e) {
            toast.error("No se pudo generar el PDF: " + ((e as Error).message ?? e))
        } finally {
            setPdfBusy(null)
        }
    }

    const openPdf = async () => {
        if (!r.pdf_ruta) return
        const urls = await backend.signedUrls([r.pdf_ruta]).catch(() => ({} as Record<string, string>))
        if (urls[r.pdf_ruta]) window.open(urls[r.pdf_ruta], "_blank", "noopener")
        else toast.error("No se pudo abrir el PDF")
    }

    return (
        <div className="space-y-5 p-3">
            <div className={`rounded-xl p-4 ${style.cls}`} data-veredicto={verdict.veredicto}>
                <div className="flex items-center gap-2 text-2xl font-bold"><Icon className="h-7 w-7" /> {VERDICT_LABELS[verdict.veredicto]}</div>
                {verdict.motivos.length > 0 ? (
                    <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm">{verdict.motivos.map(m => <li key={m}>{m}</li>)}</ul>
                ) : <p className="mt-1 text-sm">Sin fallos clave, km correctos y techo original.</p>}
                <p className="mt-2 text-sm opacity-90">{stats.porcentaje} % revisado · {stats.revisados}/{stats.total} puntos</p>
            </div>

            <Button
                type="button"
                variant={r.finalizada_en ? "secondary" : "outline"}
                className="h-12 w-full"
                onClick={() => rev.updateRevision({ finalizada_en: r.finalizada_en ? null : new Date().toISOString() })}
            >
                <Flag className="h-4 w-4" /> {r.finalizada_en ? `Terminada el ${new Date(r.finalizada_en).toLocaleDateString("es-ES")} · reabrir` : "Marcar revisión como terminada"}
            </Button>

            <section>
                <h3 className="mb-2 text-base font-semibold">Fallos para negociar ({fallos.length})</h3>
                {fallos.length === 0 ? <p className="text-sm text-muted-foreground">Ningún punto en Fallo.</p> : (
                    <ul className="divide-y rounded-lg border">
                        {fallos.map(f => (
                            <li key={f.id} className="space-y-1.5 p-3">
                                <p className="text-[15px] font-medium leading-snug">
                                    {f.clave && <span className="mr-1.5 rounded bg-destructive px-1.5 py-px text-[10px] font-bold uppercase text-white">Clave</span>}
                                    {f.texto}
                                </p>
                                <p className="text-xs text-muted-foreground">{f.seccion}</p>
                                {f.nota && <p className="text-sm">{f.nota}</p>}
                                <CostInput value={f.coste_estimado} onChange={v => rev.updatePoint(f.id, { coste_estimado: v })} />
                            </li>
                        ))}
                        <li className="flex items-center justify-between bg-muted/50 p-3 font-semibold">
                            <span>Total estimado</span>
                            <span className="tabular text-lg" data-total>{formatEur(total)}</span>
                        </li>
                    </ul>
                )}
            </section>

            <div className="grid gap-2">
                <Button type="button" className="h-12" onClick={copy}><ClipboardCopy className="h-4 w-4" /> Copiar resumen</Button>
                <Button type="button" variant="outline" className="h-12" onClick={makePdf} disabled={!!pdfBusy}>
                    {pdfBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />} {pdfBusy ?? "Generar informe PDF"}
                </Button>
                {r.pdf_ruta && (
                    <Button type="button" variant="ghost" className="h-11" onClick={openPdf} disabled={!online}>
                        <FileText className="h-4 w-4" /> Ver último informe {r.pdf_documento_id ? "(en Documentos)" : "(aún no en Documentos)"}
                    </Button>
                )}
            </div>
        </div>
    )
}
