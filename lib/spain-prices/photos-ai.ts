// Análisis de fotos con IA (fase 2, opcional): equipamiento que se ve en las fotos (techo panorámico, asientos de cubo, cuero,
// llantas, pinzas Brembo, enganche…), color, tapicería y daños visibles. Claude Haiku con salida JSON validada.
//  · Coste: pocas fotos (6 del coche alemán, 3 de cada comparable), ya reducidas (AutoScout24 768×576, Wallapop W640),
//    caché por anuncio + fotos (no se vuelve a pagar) y tope de gasto al mes (al llegar se apaga solo).
//  · Reglas: una foto solo cambia un valor que el texto no sabía (o el «probablemente no») con confianza ≥ 0,8 (en los extras caros, ≥ 0,85 o visto en 2 fotos). Si contradice
//    al texto, NO decide: queda un aviso. Los daños del coche alemán solo se avisan; no tocan el precio.
// Sin acceso a la base de datos: la caché, el gasto y el tope los pone quien llama (Worker o script).
import type Anthropic from "@anthropic-ai/sdk"
import { costUsd, HAIKU, type AiUsage } from "./ai"
import { EXTRA_BY_ID, EXTRA_IDS, EXTRAS, isProbablyAbsent, photoAccepted, type ComparableEquipment, type ExtraId, type PhotoRule } from "./equipment"

export interface PhotoOptions {
  /** Interruptor general: analizar fotos en los recálculos (activado por defecto, con el tope mensual). El botón «Analizar fotos» lo hace igualmente */
  activo: boolean
  maxFotosCoche: number
  maxFotosComparable: number
  /** Comparables analizados como mucho por recálculo (límite de peticiones del Worker) */
  maxComparables: number
  /** Tope de gasto al mes en € (al llegar, se apaga el interruptor y se avisa) */
  limiteMensualEur: number
  /** Confianza mínima para que una foto cambie un valor */
  confianzaMin: number
  /** Extras caros (≥ 1.000 €): confianza mínima (0,85)… */
  confianzaMinCaro: number
  /** …o verse en este número de fotos distintas (2) con la confianza normal */
  minFotosCaro: number
}
export const DEFAULT_PHOTO_OPTIONS: PhotoOptions = {
  activo: true, maxFotosCoche: 6, maxFotosComparable: 3, maxComparables: 8, limiteMensualEur: 10, confianzaMin: 0.8, confianzaMinCaro: 0.85, minFotosCaro: 2,
}
export function normalizePhotoOptions(raw: unknown, base: PhotoOptions = DEFAULT_PHOTO_OPTIONS): PhotoOptions {
  const v = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  const num = (x: unknown, min: number, max: number, def: number) => (typeof x === "number" && Number.isFinite(x) && x >= min && x <= max ? x : def)
  return {
    activo: typeof v.activo === "boolean" ? v.activo : base.activo,
    maxFotosCoche: Math.round(num(v.maxFotosCoche, 1, 12, base.maxFotosCoche)),
    maxFotosComparable: Math.round(num(v.maxFotosComparable, 1, 6, base.maxFotosComparable)),
    maxComparables: Math.round(num(v.maxComparables, 0, 16, base.maxComparables)),
    limiteMensualEur: num(v.limiteMensualEur, 0, 500, base.limiteMensualEur),
    confianzaMin: num(v.confianzaMin, 0.5, 1, base.confianzaMin),
    confianzaMinCaro: num(v.confianzaMinCaro, 0.5, 1, base.confianzaMinCaro ?? DEFAULT_PHOTO_OPTIONS.confianzaMinCaro),
    minFotosCaro: Math.round(num(v.minFotosCaro, 1, 6, base.minFotosCaro ?? DEFAULT_PHOTO_OPTIONS.minFotosCaro)),
  }
}

/** Dólares → euros para el tope mensual (aproximado; el gasto se apunta en $ en ia_uso) */
export const USD_TO_EUR = 0.92

// --- Qué fotos se mandan ----------------------------------------------------------------------------------------------

/** La foto a un tamaño reducido cuando el portal lo permite (AutoScout24 768×576, Wallapop W640) */
export function sizedPhotoUrl(url: string): string {
  if (/prod\.pictures\.autoscout24\.net\/listing-images\//.test(url)) return url.replace(/(\.(?:jpe?g|png|webp))(\/\d+x\d+\.\w+)?$/i, "$1/768x576.webp")
  if (/cdn\.wallapop\.com\/images\//.test(url)) return url.replace(/([?&])pictureSize=W\d+/, "$1pictureSize=W640").replace(/^([^?]+)$/, "$1?pictureSize=W640")
  return url
}

/**
 * Las fotos más útiles por su posición en la galería (los portales suelen seguir el mismo orden: exterior delantero 3/4,
 * lateral y trasera primero; interior, asientos y salpicadero hacia la mitad). Sin IA para elegirlas, para no pagar más.
 */
export function pickPhotos(fotos: string[], max: number): string[] {
  const list = [...new Set(fotos.filter(Boolean))]
  if (list.length <= max) return list
  const n = list.length
  const pos = max <= 3
    ? [0, Math.max(1, Math.round(n * 0.2)), Math.round(n * 0.55)]
    // delantera 3/4, trasera 3/4, interior delantero, salpicadero / asientos, plazas traseras… repartidas por la galería
    : [0, Math.round(n * 0.2), Math.round(n * 0.4), Math.round(n * 0.5), Math.round(n * 0.65), Math.round(n * 0.85), 1, 2, Math.round(n * 0.3), Math.round(n * 0.75)]
  const out: string[] = []
  for (const i of pos) { const u = list[Math.min(i, n - 1)]; if (!out.includes(u)) out.push(u); if (out.length >= max) break }
  for (const u of list) { if (out.length >= max) break; if (!out.includes(u)) out.push(u) }
  return out
}

/** Clave de caché: el anuncio y sus fotos (si el anuncio cambia de fotos, se analiza de nuevo) */
export async function photoCacheKey(prefix: string, fotos: string[]): Promise<string> {
  const data = new TextEncoder().encode(fotos.join("|"))
  const hash = await crypto.subtle.digest("SHA-256", data)
  return `${prefix}:${[...new Uint8Array(hash)].slice(0, 8).map(b => b.toString(16).padStart(2, "0")).join("")}`
}

// --- Petición a la IA -------------------------------------------------------------------------------------------------

const VALUE = { type: "string", enum: ["si", "no", "no_se"] } as const
const EXTRA_SCHEMA = {
  type: "object",
  properties: Object.fromEntries(EXTRA_IDS.map(id => [id, {
    type: "object",
    properties: {
      valor: VALUE,
      confianza: { type: "number", description: "0 a 1" },
      fotos: { type: "integer", description: "En cuántas fotos distintas se ve lo que dices (0 si no se ve)" },
    },
    required: ["valor", "confianza", "fotos"], additionalProperties: false,
  }])),
  required: [...EXTRA_IDS], additionalProperties: false,
}
const CAR_SCHEMA = {
  type: "object",
  properties: {
    extras: EXTRA_SCHEMA,
    color_exterior: { type: "string", description: "Color de la carrocería, o «no_se»" },
    tapiceria: { type: "string", description: "Tipo y color de la tapicería (cuero negro, tela gris, Alcantara…), o «no_se»" },
    danos: {
      type: "array",
      items: {
        type: "object",
        properties: { descripcion: { type: "string" }, foto: { type: "integer", description: "Número de la foto (1, 2…)" } },
        required: ["descripcion", "foto"], additionalProperties: false,
      },
    },
  },
  required: ["extras", "color_exterior", "tapiceria", "danos"], additionalProperties: false,
}
const BATCH_SCHEMA = {
  type: "object",
  properties: {
    anuncios: {
      type: "array",
      items: { type: "object", properties: { id: { type: "string" }, extras: EXTRA_SCHEMA }, required: ["id", "extras"], additionalProperties: false },
    },
  },
  required: ["anuncios"], additionalProperties: false,
}

const SYSTEM = `Miras fotos de anuncios de coches de segunda mano y dices qué equipamiento se VE en ellas. Devuelve solo el JSON pedido.
Para cada extra: valor «si» (se ve claramente), «no» (la parte del coche donde estaría se ve claramente y no lo tiene) o «no_se» (no se ve bien o no aparece esa parte), y confianza de 0 a 1.
Pistas:
- techo_panoramico: techo de cristal oscuro en las fotos del exterior (no confundir con techo pintado en negro) o cristal / cortinilla sobre las plazas en el interior. «no» solo si el techo se ve claramente de chapa.
- cuero: asientos de piel (brillo, costuras, perforado). Tela, Alcantara o semicuero = «no».
- asientos_cubo: baquets (carcasa rígida, reposacabezas integrado, huecos para arnés).
- head_up: pantalla proyectada en el parabrisas o el proyector sobre el cuadro.
- matrix_led: casi nunca se distingue: «no_se» salvo que se vea un rótulo o un faro inconfundible.
- sonido_premium: logotipos en los altavoces (Beats, Bang & Olufsen, Harman Kardon, Bose, Burmester…).
- suspension_adaptativa, acc, camara_360: casi nunca se ven; «si» solo con un botón o un rótulo claro.
- gancho: bola de remolque visible en la trasera.
- paquete_performance: pinzas de freno de gran tamaño con logotipo (Brembo, Akebono…).
- llantas_19_mas: «si» si las llantas son claramente de 19" o más (neumático de perfil muy bajo); «no» si son claramente pequeñas; si dudas, «no_se».
Para cada extra di también en cuántas fotos distintas se ve (fotos).
Ante la duda, «no_se» con confianza baja. No adivines.`

const CAR_EXTRA = `
Además: color_exterior, tapiceria y danos = golpes, arañazos, abolladuras, piezas rotas o interior muy gastado que se vean (lista corta; vacía si no se ve nada).`

export interface PhotoExtra { valor: boolean | null; confianza: number; fotos?: number }
export type PhotoExtras = Partial<Record<ExtraId, PhotoExtra>>
export interface CarPhotoAnalysis {
  extras: PhotoExtras
  color_exterior: string | null
  tapiceria: string | null
  danos: { descripcion: string; foto: number | null }[]
  fotos: string[]
  coste_usd: number
  fecha: string
  modelo: string
  /** Contradicciones con el texto del anuncio (no se decide sola: revísalo) */
  avisos?: string[]
}

const parseExtras = (raw: any): PhotoExtras => {
  const out: PhotoExtras = {}
  for (const id of EXTRA_IDS) {
    const e = raw?.[id]
    if (!e) continue
    const conf = Math.max(0, Math.min(1, Number(e.confianza) || 0))
    const n = Number.isInteger(e.fotos) && e.fotos >= 0 ? Math.min(e.fotos, 12) : undefined
    out[id] = { valor: e.valor === "si" ? true : e.valor === "no" ? false : null, confianza: conf, ...(n != null ? { fotos: n } : {}) }
  }
  return out
}

function imageBlocks(fotos: string[]): Anthropic.ImageBlockParam[] {
  return fotos.map(url => ({ type: "image" as const, source: { type: "url" as const, url } }))
}

function readJson(message: Anthropic.Message): any | null {
  if (message.stop_reason === "refusal" || message.stop_reason === "max_tokens") return null
  const text = message.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text
  if (!text) return null
  try { return JSON.parse(text) } catch { return null }
}

const usageOf = (m: Anthropic.Message): AiUsage => ({ model: HAIKU, input_tokens: m.usage.input_tokens, output_tokens: m.usage.output_tokens, batch: false })

/** Fotos del coche alemán (hasta 6): equipamiento, color, tapicería y daños visibles */
export async function analyzeCarPhotos(client: Anthropic, fotos: string[], descripcion: string): Promise<{ result: CarPhotoAnalysis | null; usage: AiUsage }> {
  const msg = await client.messages.create({
    model: HAIKU,
    max_tokens: 2000,
    system: SYSTEM + CAR_EXTRA,
    thinking: { type: "disabled" },
    output_config: { effort: "low", format: { type: "json_schema", schema: CAR_SCHEMA as unknown as Record<string, unknown> } },
    messages: [{ role: "user", content: [...imageBlocks(fotos), { type: "text", text: `Coche: ${descripcion}. Fotos 1 a ${fotos.length}.` }] }],
  })
  const usage = usageOf(msg)
  const j = readJson(msg)
  if (!j) return { result: null, usage }
  const clean = (s: unknown) => (typeof s === "string" && s.trim() && !/^no_?se$/i.test(s.trim()) ? s.trim().slice(0, 80) : null)
  return {
    usage,
    result: {
      extras: parseExtras(j.extras),
      color_exterior: clean(j.color_exterior),
      tapiceria: clean(j.tapiceria),
      danos: Array.isArray(j.danos) ? j.danos.slice(0, 10).map((d: any) => ({ descripcion: String(d?.descripcion ?? "").slice(0, 200), foto: Number.isInteger(d?.foto) ? d.foto : null })).filter((d: { descripcion: string }) => d.descripcion) : [],
      fotos, coste_usd: costUsd(usage.model, usage.input_tokens, usage.output_tokens), fecha: new Date().toISOString(), modelo: HAIKU,
    },
  }
}

/** Fotos de varios comparables a la vez (hasta 3 de cada uno, en una sola petición): solo el equipamiento */
export async function analyzeComparablePhotos(client: Anthropic, items: { id: string; titulo: string; fotos: string[] }[]):
  Promise<{ results: Map<string, PhotoExtras>; usage: AiUsage }> {
  const content: Anthropic.ContentBlockParam[] = []
  for (const it of items) {
    content.push({ type: "text", text: `Anuncio ${it.id}: ${it.titulo}` }, ...imageBlocks(it.fotos))
  }
  content.push({ type: "text", text: `Devuelve un elemento en «anuncios» por cada anuncio (${items.map(i => i.id).join(", ")}), cada uno juzgado solo por sus propias fotos.` })
  const msg = await client.messages.create({
    model: HAIKU,
    max_tokens: 1500 + items.length * 700,
    system: SYSTEM,
    thinking: { type: "disabled" },
    output_config: { effort: "low", format: { type: "json_schema", schema: BATCH_SCHEMA as unknown as Record<string, unknown> } },
    messages: [{ role: "user", content }],
  })
  const usage = usageOf(msg)
  const j = readJson(msg)
  const results = new Map<string, PhotoExtras>()
  for (const a of Array.isArray(j?.anuncios) ? j.anuncios : []) if (items.some(i => i.id === a?.id)) results.set(a.id, parseExtras(a.extras))
  return { results, usage }
}

// --- Cómo se usa lo que se ve ------------------------------------------------------------------------------------------

/**
 * Coche alemán: la foto solo pone lo que el anuncio no decía (o lo que solo se suponía por no salir en la lista) y con
 * confianza ≥ mínimo. Si contradice al anuncio, se queda lo del anuncio y se avisa.
 */
export function applyPhotosToCar(
  valores: Record<ExtraId, boolean | null>, fuente: Partial<Record<ExtraId, string>>, fotos: PhotoExtras | null | undefined, rule: PhotoRule | number,
): { valores: Record<ExtraId, boolean | null>; fuente: Partial<Record<ExtraId, string>>; avisos: string[] } {
  const out = { ...valores }
  const src = { ...fuente }
  const avisos: string[] = []
  for (const id of EXTRA_IDS) {
    const p = fotos?.[id]
    if (!p || !photoAccepted(id, p, rule)) continue
    const cur = out[id]
    if (cur == null) { out[id] = p.valor; src[id] = "foto"; continue }
    if (cur === p.valor) continue
    avisos.push(`${EXTRA_BY_ID[id].label}: el anuncio dice que ${cur ? "sí" : "no"}${fuente[id] === "ausencia" ? " (no sale en su lista)" : ""} y en las fotos parece que ${p.valor ? "sí" : "no"} (confianza ${p.confianza.toFixed(2)}): revísalo`)
  }
  return { valores: out, fuente: src, avisos }
}

/**
 * Comparable: la foto manda sobre lo desconocido y sobre el «probablemente no»; si contradice a lo que dice su texto, no se
 * cambia (se cuenta como contradicción).
 */
export function applyPhotosToComparable(eq: ComparableEquipment | null | undefined, fotos: PhotoExtras | null | undefined, rule: PhotoRule | number):
  { equipamiento: ComparableEquipment; contradicciones: ExtraId[] } {
  const out: ComparableEquipment = { ...(eq ?? {}) }
  const contradicciones: ExtraId[] = []
  for (const id of EXTRA_IDS) {
    const p = fotos?.[id]
    if (!p || !photoAccepted(id, p, rule)) continue
    const cur = out[id]
    if (cur == null || isProbablyAbsent(out, id)) {
      out[id] = p.valor
      out.por_foto = [...new Set([...(out.por_foto ?? []), id])]
      if (out.probable_no) out.probable_no = out.probable_no.filter(x => x !== id)
    } else if (cur !== p.valor) contradicciones.push(id)
  }
  if (out.probable_no && !out.probable_no.length) delete out.probable_no
  return { equipamiento: out, contradicciones }
}

/** Texto corto de lo visto en las fotos (para la ficha y el MCP) */
export function photoSummary(a: CarPhotoAnalysis, rule: PhotoRule | number): string {
  const seen = EXTRAS.filter(e => photoAccepted(e.id, a.extras[e.id], rule))
    .map(e => `${a.extras[e.id]!.valor ? "" : "sin "}${e.short} (${a.extras[e.id]!.confianza.toFixed(2)}${a.extras[e.id]!.fotos ? `, ${a.extras[e.id]!.fotos} fotos` : ""})`)
  return [
    seen.length ? `En las fotos: ${seen.join(", ")}` : "En las fotos no se ve claro ningún extra",
    a.color_exterior ? `color ${a.color_exterior}` : null,
    a.tapiceria ? `tapicería ${a.tapiceria}` : null,
    a.danos.length ? `⚠️ daños visibles: ${a.danos.map(d => `${d.descripcion}${d.foto ? ` (foto ${d.foto})` : ""}`).join("; ")}` : null,
    `${a.fotos.length} fotos · ${(a.coste_usd * USD_TO_EUR).toFixed(4)} €`,
  ].filter(Boolean).join(" · ")
}
