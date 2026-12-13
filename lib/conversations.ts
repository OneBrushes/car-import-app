// Conversaciones con los vendedores (tabla car_conversations, supabase/2026-10_conversaciones_vendedor.sql).
// Se guardan aparte del coche con una copia de sus datos, para que sigan ahí cuando el coche se borre.
import { supabase } from "@/lib/supabase"
import { detectLanguage, type SellerCar, type SellerLanguage } from "@/lib/seller-messages"

export interface ConversationMessage {
  from: "me" | "seller"
  text: string
  at: string
}

export interface Conversation {
  id: string
  car_id: string | null
  car_title: string
  car_url: string | null
  /** No viene en el listado (listConversations): solo al abrir una conversación */
  car_snapshot?: SellerCar | null
  language: SellerLanguage
  messages: ConversationMessage[]
  seller_sold_at: string | null
  updated_at: string
}

export const MISSING_TABLE_HINT = "Falta crear la tabla de conversaciones: ejecuta supabase/2026-10_conversaciones_vendedor.sql en Supabase."

const isMissingTable = (error: { code?: string; message?: string } | null) =>
  !!error && (error.code === "42P01" || error.code === "PGRST205" || /car_conversations/.test(error.message || ""))

export function snapshotOf(car: any): SellerCar {
  return {
    brand: car.brand ?? null, model: car.model ?? null, year: car.year ?? null, month: car.month ?? null,
    mileage: car.mileage ? Number(car.mileage) : null, price: car.price ? Number(car.price) : null,
    location: car.location ?? null, url: car.url ?? null, platform: car.platform ?? null, origin: car.origin ?? null,
  }
}

export const titleOf = (car: SellerCar) =>
  [car.brand, car.model].filter(Boolean).join(" ") + (car.year ? ` (${car.year})` : "")

export async function loadConversationForCar(carId: string): Promise<Conversation | null> {
  const { data, error } = await supabase.from("car_conversations").select("*").eq("car_id", carId).maybeSingle()
  if (isMissingTable(error)) throw new Error(MISSING_TABLE_HINT)
  if (error) throw error
  return (data as Conversation) ?? null
}

export async function loadConversation(id: string): Promise<Conversation | null> {
  const { data, error } = await supabase.from("car_conversations").select("*").eq("id", id).maybeSingle()
  if (isMissingTable(error)) throw new Error(MISSING_TABLE_HINT)
  if (error) throw error
  return (data as Conversation) ?? null
}

// Columnas del listado: sin la copia del coche (car_snapshot), que solo hace falta al abrir una
const LIST_COLUMNS = "id, car_id, car_title, car_url, language, seller_sold_at, updated_at"

/** Listado de conversaciones (con los mensajes, para el contador y el último; sin car_snapshot) */
export async function listConversations(): Promise<Conversation[]> {
  const { data, error } = await supabase
    .from("car_conversations")
    .select(`${LIST_COLUMNS}, messages`)
    .order("updated_at", { ascending: false })
  if (isMissingTable(error)) throw new Error(MISSING_TABLE_HINT)
  if (error) throw error
  return ((data as any[]) ?? []).map((c) => ({ ...c, messages: Array.isArray(c.messages) ? c.messages : [] })) as Conversation[]
}

export interface ConversationSummary {
  id: string
  car_id: string | null
  car_title: string
  car_url: string | null
  language: SellerLanguage
  seller_sold_at: string | null
  updated_at: string
  /** Solo el último mensaje (los demás se piden al abrirla con loadConversationMessages) */
  last_message: ConversationMessage | null
}

/** Listado ligero: sin mensajes ni car_snapshot, solo el último mensaje */
export async function listConversationSummaries(): Promise<ConversationSummary[]> {
  const { data, error } = await supabase
    .from("car_conversations")
    .select(`${LIST_COLUMNS}, last_message:messages->-1`)
    .order("updated_at", { ascending: false })
  if (isMissingTable(error)) throw new Error(MISSING_TABLE_HINT)
  if (error) {
    // Si la API no acepta el índice negativo, se saca el último del listado completo
    const full = await listConversations()
    return full.map(({ messages, car_snapshot: _snapshot, ...rest }) => ({ ...rest, last_message: messages[messages.length - 1] ?? null }))
  }
  return ((data as any[]) ?? []).map((c) => ({ ...c, last_message: c.last_message ?? null }))
}

/** Mensajes de una conversación (al abrirla desde el listado ligero) */
export async function loadConversationMessages(id: string): Promise<ConversationMessage[]> {
  const { data, error } = await supabase.from("car_conversations").select("messages").eq("id", id).maybeSingle()
  if (isMissingTable(error)) throw new Error(MISSING_TABLE_HINT)
  if (error) throw error
  return Array.isArray(data?.messages) ? (data!.messages as ConversationMessage[]) : []
}

/** Guarda los mensajes; crea la conversación la primera vez (con la copia de los datos del coche) */
export async function saveConversation(params: {
  conversation: Conversation | null
  car?: any
  language: SellerLanguage
  messages: ConversationMessage[]
}): Promise<Conversation> {
  const { conversation, car, language, messages } = params
  if (conversation) {
    const { data, error } = await supabase
      .from("car_conversations")
      .update({ messages, language, updated_at: new Date().toISOString() })
      .eq("id", conversation.id)
      .select("*")
      .single()
    if (isMissingTable(error)) throw new Error(MISSING_TABLE_HINT)
    if (error) throw error
    return data as Conversation
  }
  const snapshot = snapshotOf(car ?? {})
  const { data, error } = await supabase
    .from("car_conversations")
    .insert({
      car_id: car?.id ?? null,
      car_title: titleOf(snapshot),
      car_url: snapshot.url,
      car_snapshot: snapshot,
      language: language || detectLanguage(snapshot),
      messages,
      seller_sold_at: car?.seller_sold_at ?? null,
    })
    .select("*")
    .single()
  if (isMissingTable(error)) throw new Error(MISSING_TABLE_HINT)
  if (error) throw error
  return data as Conversation
}

export async function deleteConversation(id: string) {
  const { error } = await supabase.from("car_conversations").delete().eq("id", id)
  if (error) throw error
}

/** Días que quedan hasta que se borren los datos de un coche vendido por el vendedor (30 días) */
export function daysUntilPurge(sellerSoldAt: string | null | undefined) {
  if (!sellerSoldAt) return null
  const ms = new Date(sellerSoldAt).getTime() + 30 * 86_400_000 - Date.now()
  return Math.max(0, Math.ceil(ms / 86_400_000))
}
