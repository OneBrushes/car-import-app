// Informe PDF de la revisión (jsPDF, sin html2canvas: texto de verdad y poca memoria para que no se cuelgue en el móvil).
// Varias páginas: veredicto, km, espesómetro, fallos con sus fotos (pequeñas) y costes, y el checklist completo.
import { jsPDF } from "jspdf"
import {
    POINT_STATE_LABELS, THICKNESS_LABELS, THICKNESS_PARTS, VERDICT_LABELS,
    computeVerdict, failedPoints, formatEur, formatKm, kmAlerts, revisionStats, sortPoints, thicknessLevel, thicknessPairDiffs, totalCost,
    type PointState, type RevisionBundle,
} from "./revision-coche"

/** Foto ya reducida (data URL JPEG) de un punto en Fallo */
export interface PdfPhoto { pointId: string; dataUrl: string; width: number; height: number }

/** Máximo de fotos en el informe (para que el PDF no pese ni tarde) */
export const PDF_MAX_PHOTOS = 30
/** Lado largo de las fotos del PDF en px */
export const PDF_PHOTO_SIDE = 700

type RGB = [number, number, number]
const C = {
    text: [24, 24, 27] as RGB,
    muted: [113, 113, 122] as RGB,
    line: [228, 228, 231] as RGB,
    ok: [22, 163, 74] as RGB,
    warn: [217, 119, 6] as RGB,
    bad: [220, 38, 38] as RGB,
    na: [100, 116, 139] as RGB,
}
const VERDICT_COLOR = { ok: C.ok, revisar: C.warn, no_comprar: C.bad }
const STATE_COLOR: Record<PointState, RGB> = { pendiente: C.muted, ok: C.ok, fallo: C.bad, na: C.na }
const STATE_SHORT: Record<PointState, string> = { pendiente: "—", ok: "OK", fallo: "FALLO", na: "N/A" }

/** Las fuentes estándar del PDF no tienen algunos caracteres: se cambian por equivalentes */
export function pdfText(s: string | null | undefined): string {
    return (s ?? "")
        .replace(/[−–—]/g, "-")
        .replace(/→/g, "->")
        .replace(/≥/g, ">=").replace(/≤/g, "<=")
        .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
        .replace(/ | /g, " ")
        .replace(/[^\u0000-ÿ€…]/g, "")
}

const fechaEs = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split("-"); return `${d}/${m}/${y}` }

export function buildRevisionPdf(bundle: RevisionBundle, photos: PdfPhoto[] = [], now = new Date()): jsPDF {
    const doc = new jsPDF({ unit: "mm", format: "a4", compress: true })
    const W = doc.internal.pageSize.getWidth()
    const H = doc.internal.pageSize.getHeight()
    const M = 14
    const CW = W - 2 * M
    let y = M

    const color = (c: RGB) => doc.setTextColor(c[0], c[1], c[2])
    const font = (size: number, style: "normal" | "bold" = "normal") => { doc.setFont("helvetica", style); doc.setFontSize(size) }
    const lineH = (size: number) => size * 0.42
    const ensure = (h: number) => { if (y + h > H - M - 6) { doc.addPage(); y = M } }
    const write = (text: string, opts: { size?: number; style?: "normal" | "bold"; c?: RGB; x?: number; width?: number; gap?: number } = {}) => {
        const size = opts.size ?? 10
        font(size, opts.style)
        color(opts.c ?? C.text)
        const x = opts.x ?? M
        const lines = doc.splitTextToSize(pdfText(text), opts.width ?? CW - (x - M)) as string[]
        for (const l of lines) {
            ensure(lineH(size) + 0.5)
            doc.text(l, x, y + lineH(size) * 0.8)
            y += lineH(size) + 0.6
        }
        y += opts.gap ?? 0
    }
    const heading = (text: string) => {
        ensure(14)
        y += 3
        write(text, { size: 13, style: "bold", gap: 1 })
        doc.setDrawColor(C.line[0], C.line[1], C.line[2])
        doc.line(M, y, W - M, y)
        y += 2.5
    }

    const r = bundle.revision
    const stats = revisionStats(bundle.puntos)
    const verdict = computeVerdict(r, bundle.puntos)

    // Cabecera
    write("Informe de revisión del coche", { size: 18, style: "bold" })
    write(r.titulo_coche ?? "Coche", { size: 12, style: "bold", c: C.text })
    write(`${r.nombre} · ${fechaEs(r.fecha)} · generado el ${now.toLocaleDateString("es-ES")} a las ${now.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}`, { size: 9, c: C.muted, gap: 3 })

    // Veredicto
    const vc = VERDICT_COLOR[verdict.veredicto]
    const motivos = verdict.motivos.length ? verdict.motivos.join(" · ") : "Todo correcto"
    font(9)
    const motivoLines = doc.splitTextToSize(pdfText(motivos), CW - 10) as string[]
    const boxH = 12 + motivoLines.length * lineH(9) + 2
    ensure(boxH)
    doc.setFillColor(vc[0], vc[1], vc[2])
    doc.roundedRect(M, y, CW, boxH, 2, 2, "F")
    font(15, "bold"); doc.setTextColor(255, 255, 255)
    doc.text(pdfText(`Veredicto: ${VERDICT_LABELS[verdict.veredicto].toUpperCase()}`), M + 5, y + 8)
    font(9)
    motivoLines.forEach((l, i) => doc.text(l, M + 5, y + 13 + i * lineH(9)))
    y += boxH + 3
    write(`${stats.porcentaje} % revisado (${stats.revisados} de ${stats.total} puntos) · ${stats.fallos} fallo(s) · puntos clave: ${stats.clavesFallo} en fallo, ${stats.clavesPendientes} sin revisar${r.finalizada_en ? " · revisión terminada" : " · revisión sin terminar"}`, { size: 9, c: C.muted })

    // Kilometraje
    heading("Kilometraje")
    write(`Km del cuadro: ${formatKm(r.km_cuadro)}`, { size: 10, style: "bold" })
    const malos = new Set(kmAlerts(r.km_cuadro, r.xtool_km))
    if (r.xtool_km?.length) {
        for (const l of r.xtool_km) {
            const bad = malos.has(l)
            write(`${l.centralita}: ${formatKm(l.km)}${bad ? "   ¡MÁS QUE EL CUADRO!" : ""}`, { size: 10, c: bad ? C.bad : C.text, x: M + 3 })
        }
    } else write("Sin lecturas de la XTOOL.", { size: 9, c: C.muted })

    // Espesómetro
    heading("Espesómetro (µm)")
    const medidas = THICKNESS_PARTS.filter(p => r.espesor?.[p] != null)
    if (medidas.length) {
        const colW = CW / 2
        for (let i = 0; i < medidas.length; i += 2) {
            ensure(6)
            const rowY = y
            for (const [k, p] of medidas.slice(i, i + 2).entries()) {
                const level = thicknessLevel(p, r.espesor[p])
                const c = level === "rojo" ? C.bad : level === "naranja" ? C.warn : C.text
                font(10, level === "ok" ? "normal" : "bold"); color(c)
                doc.text(pdfText(`${THICKNESS_LABELS[p]}: ${r.espesor[p]} µm${level === "rojo" ? " (rojo)" : level === "naranja" ? " (naranja)" : ""}`), M + 3 + k * colW, rowY + 4)
            }
            y = rowY + 5.4
        }
        for (const d of thicknessPairDiffs(r.espesor)) {
            if (d.diff == null) continue
            write(`${d.label}: izq. ${d.izqUm} · der. ${d.derUm} · diferencia ${d.diff > 0 ? "+" : ""}${d.diff} µm`, { size: 9, c: d.alerta ? C.warn : C.muted, x: M + 3 })
        }
    } else write("Sin lecturas del espesómetro.", { size: 9, c: C.muted })

    // Fallos
    const fallos = failedPoints(bundle)
    heading(`Fallos para negociar (${fallos.length})`)
    if (!fallos.length) write("Sin fallos.", { size: 10, c: C.muted })
    const byPoint = new Map<string, PdfPhoto[]>()
    for (const p of photos.slice(0, PDF_MAX_PHOTOS)) byPoint.set(p.pointId, [...(byPoint.get(p.pointId) ?? []), p])
    for (const f of fallos) {
        ensure(14)
        font(10, "bold")
        const coste = f.coste_estimado ? formatEur(f.coste_estimado) : ""
        const titleLines = doc.splitTextToSize(pdfText(`${f.clave ? "[CLAVE] " : ""}${f.texto}`), CW - 30) as string[]
        color(f.clave ? C.bad : C.text)
        titleLines.forEach((l, i) => { ensure(5); doc.text(l, M, y + 4); if (i === 0 && coste) { color(C.text); doc.text(pdfText(coste), W - M, y + 4, { align: "right" }); color(f.clave ? C.bad : C.text) } y += lineH(10) + 0.6 })
        write(f.seccion, { size: 8, c: C.muted })
        if (f.nota) write(f.nota, { size: 9, x: M + 3 })
        const fotos = byPoint.get(f.id) ?? []
        if (fotos.length) {
            const pw = (CW - 8) / 3
            for (let i = 0; i < fotos.length; i += 3) {
                const row = fotos.slice(i, i + 3)
                const rowH = Math.min(42, Math.max(...row.map(p => pw * (p.height / p.width))))
                ensure(rowH + 3)
                row.forEach((p, k) => {
                    const h = Math.min(rowH, pw * (p.height / p.width))
                    const w = h * (p.width / p.height)
                    try { doc.addImage(p.dataUrl, "JPEG", M + k * (pw + 4), y + 1, w, h, undefined, "FAST") } catch { /* foto dañada: se salta */ }
                })
                y += rowH + 3
            }
        }
        y += 2
    }
    const total = totalCost(bundle.puntos)
    if (total > 0) {
        ensure(8)
        doc.setDrawColor(C.line[0], C.line[1], C.line[2]); doc.line(M, y, W - M, y); y += 1
        font(11, "bold"); color(C.text)
        doc.text("Coste estimado de los fallos", M, y + 5)
        doc.text(pdfText(formatEur(total)), W - M, y + 5, { align: "right" })
        y += 9
    }

    // Checklist completo
    heading("Checklist completo")
    const puntos = sortPoints(bundle)
    for (const s of [...bundle.secciones].sort((a, b) => a.orden - b.orden)) {
        const sp = puntos.filter(p => p.seccion_id === s.id)
        const done = sp.filter(p => p.estado !== "pendiente").length
        ensure(12)
        y += 1.5
        write(`${s.titulo} (${done}/${sp.length})`, { size: 10.5, style: "bold" })
        for (const p of sp) {
            font(8.5, "bold")
            const label = STATE_SHORT[p.estado]
            const lines = (() => { font(8.5); return doc.splitTextToSize(pdfText(`${p.clave ? "[CLAVE] " : ""}${p.texto}`), CW - 16) as string[] })()
            ensure(lines.length * (lineH(8.5) + 0.5) + 0.5)
            font(8.5, "bold"); color(STATE_COLOR[p.estado])
            doc.text(label, M, y + 3)
            font(8.5); color(p.estado === "fallo" ? C.bad : C.text)
            lines.forEach((l, i) => doc.text(l, M + 14, y + 3 + i * (lineH(8.5) + 0.5)))
            y += lines.length * (lineH(8.5) + 0.5) + 0.6
            if (p.nota) write(p.nota, { size: 8, c: C.muted, x: M + 17 })
        }
        if (s.notas?.trim()) write(`Notas: ${s.notas.trim()}`, { size: 8.5, c: C.text, x: M + 3, gap: 1 })
    }
    write(`Leyenda: OK · FALLO · N/A = ${POINT_STATE_LABELS.na.toLowerCase()} · — = ${POINT_STATE_LABELS.pendiente.toLowerCase()}`, { size: 8, c: C.muted })

    // Pie con número de página
    const pages = doc.getNumberOfPages()
    for (let i = 1; i <= pages; i++) {
        doc.setPage(i)
        font(8); color(C.muted)
        doc.text(pdfText(`NorDrive · ${r.titulo_coche ?? ""} · ${r.nombre} ${fechaEs(r.fecha)}`), M, H - 7)
        doc.text(`Página ${i} de ${pages}`, W - M, H - 7, { align: "right" })
    }
    return doc
}

export function revisionPdfBlob(bundle: RevisionBundle, photos: PdfPhoto[] = []): Blob {
    return buildRevisionPdf(bundle, photos).output("blob")
}

export const revisionPdfFileName = (bundle: RevisionBundle) =>
    `revision-${(bundle.revision.titulo_coche ?? "coche").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60)}-${bundle.revision.fecha}.pdf`
