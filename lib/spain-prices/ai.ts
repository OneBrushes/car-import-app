// Clasificación con IA (niveles 2 y 3): solo cuando las reglas de texto no bastan.
//   Nivel 2: claude-haiku-5-5 (barato). Nivel 3: claude-sonnet-5-5 solo si Haiku responde con seguridad «baja».
// Salida JSON validada con esquema (output_config.format). Sirve en el Worker y en Node (mismo SDK oficial).
import Anthropic from "@anthropic-ai/sdk"
import { BODY_TYPES, type Classification } from "./classify"

export const HAIKU = "claude-haiku-5-5"
export const SONNET = "claude-sonnet-5-5"

/** Precio por millón de tokens (entrada, salida) para apuntar el gasto. Los lotes cuestan la mitad */
export const PRICES: Record<string, { input: number; output: number }> = {
  [HAIKU]: { input: 0.1, output: 0.5 },
  [SONNET]: { input: 2, output: 10 },
}
export function costUsd(model: string, input: number, output: number, batch = false) {
  const p = PRICES[model]
  if (!p) return 0
  return ((input * p.input + output * p.output) / 1e6) * (batch ? 0.5 : 1)
}

export interface AiUsage { model: string; input_tokens: number; output_tokens: number; batch: boolean }

export const CLASSIFY_SCHEMA = {
  type: "object",
  properties: {
    carroceria: { type: "string", enum: [...BODY_TYPES, "desconocida"] },
    acabado: { type: "string", description: "Acabado/línea de equipamiento tal como lo llama la marca (AMG Line, S line, M Sport, R-Line, FR…), «ninguno» si es el básico o «desconocido»" },
    traccion: { type: "string", enum: ["4x4", "2wd", "desconocida"] },
    cambio: { type: "string", enum: ["automatico", "manual", "desconocido"] },
    accidentado: { type: "boolean", description: "true si es accidentado, siniestrado, para piezas, averiado o con daños importantes" },
    seguridad: { type: "string", enum: ["alta", "media", "baja"] },
  },
  required: ["carroceria", "acabado", "traccion", "cambio", "accidentado", "seguridad"],
  additionalProperties: false,
} as const

const SYSTEM = `Clasificas anuncios de coches de segunda mano en España para comparar precios «como con como».
Devuelve solo el JSON pedido.
- carroceria: berlina (sedán de 4 puertas), familiar (Estate, Avant, Touring, Variant, Sports Tourer, ST, Kombi, Shooting Brake), suv, suv_coupe (SUV con techo caído: Sportback de Q3/Q5, X4, X6, GLC/GLE Coupé), coupe, cabrio, compacto (hatchback 3 o 5 puertas, incl. A3 Sportback), monovolumen o pickup.
- acabado: la línea de equipamiento de la marca (AMG Line, Avantgarde, S line, Black line, M Sport, R-Line, GTI, FR, ST-Line…). Un paquete suelto (p. ej. «Night») no es acabado. Si el anuncio no lo dice, «desconocido»; si dice claramente que es la versión básica, «ninguno».
- seguridad: alta si el anuncio lo dice claro; media si lo deduces; baja si es una suposición.`

/** Texto que se envía (recortado: título, versión y el principio de la descripción) */
export function classifyPrompt(input: { marca: string; modelo: string; titulo: string; version?: string | null; descripcion?: string | null }) {
  const desc = (input.descripcion ?? "").replace(/\s+/g, " ").trim().slice(0, 1200)
  return `Coche buscado: ${input.marca} ${input.modelo}\nTítulo del anuncio: ${input.titulo}\nVersión: ${input.version ?? "—"}\nDescripción: ${desc || "—"}`
}

/** Parámetros de la petición (también para los lotes nocturnos) */
export function classifyParams(model: string, prompt: string): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model,
    max_tokens: 1024,
    system: SYSTEM,
    // Haiku: sin razonamiento (permitido con esfuerzo bajo) → mucho más barato. Sonnet: razonamiento adaptativo, esfuerzo bajo
    ...(model === HAIKU ? { thinking: { type: "disabled" as const } } : {}),
    output_config: { effort: "low", format: { type: "json_schema", schema: CLASSIFY_SCHEMA as unknown as Record<string, unknown> } },
    messages: [{ role: "user", content: prompt }],
  }
}

type AiAnswer = { carroceria: string; acabado: string; traccion: string; cambio: string; accidentado: boolean; seguridad: "alta" | "media" | "baja" }

/** Lee la respuesta (JSON del bloque de texto) y la pasa al formato de la app. null si no es válida */
export function parseAnswer(message: Pick<Anthropic.Message, "content" | "stop_reason">): Partial<Classification> | null {
  if (message.stop_reason === "refusal" || message.stop_reason === "max_tokens") return null
  const text = message.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text
  if (!text) return null
  let a: AiAnswer
  try { a = JSON.parse(text) } catch { return null }
  if (!a || typeof a !== "object" || typeof a.seguridad !== "string") return null
  return {
    carroceria: (BODY_TYPES as readonly string[]).includes(a.carroceria) ? (a.carroceria as Classification["carroceria"]) : null,
    acabado: a.acabado,
    traccion: a.traccion === "4x4" ? "4x4" : null,
    cambio: a.cambio === "automatico" || a.cambio === "manual" ? a.cambio : null,
    accidentado: a.accidentado === true,
    seguridad: a.seguridad,
  }
}

/**
 * Clasifica un anuncio: Haiku y, si su seguridad es «baja», Sonnet. Devuelve la respuesta y el gasto.
 * Si la API falla devuelve null (quien llama sigue con las reglas de texto y baja la confianza).
 */
export async function classifyWithAI(client: Anthropic, prompt: string): Promise<{ answer: Partial<Classification> | null; model: "haiku" | "sonnet"; usage: AiUsage[] }> {
  const usage: AiUsage[] = []
  const haiku = await client.messages.create(classifyParams(HAIKU, prompt))
  usage.push({ model: HAIKU, input_tokens: haiku.usage.input_tokens, output_tokens: haiku.usage.output_tokens, batch: false })
  const first = parseAnswer(haiku)
  if (first && first.seguridad !== "baja") return { answer: first, model: "haiku", usage }
  // Si el anuncio no dice el acabado, ningún modelo lo va a adivinar: no se paga Sonnet para nada
  if (first && /^(desconocid|no se sabe|unknown)/i.test(String(first.acabado ?? "desconocido"))) return { answer: first, model: "haiku", usage }
  // Nivel 3: Sonnet, con el respaldo automático de la API por si rechazara la petición
  const sonnet = await client.beta.messages.create({
    ...classifyParams(SONNET, prompt),
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  } as Anthropic.Beta.MessageCreateParamsNonStreaming)
  usage.push({ model: SONNET, input_tokens: sonnet.usage.input_tokens, output_tokens: sonnet.usage.output_tokens, batch: false })
  const second = parseAnswer(sonnet as unknown as Anthropic.Message)
  return { answer: second ?? first, model: second ? "sonnet" : "haiku", usage }
}

/** Cliente de la API (el Worker lo crea aquí para usar una sola copia del SDK) */
export function makeAnthropic(apiKey: string, maxRetries = 1): Anthropic {
  return new Anthropic({ apiKey, maxRetries, timeout: 60_000 })
}
