// Cambios en tiempo real de «Guardados por Claude»: en vez de volver a descargar todos los coches con cada aviso de Supabase
// (eran ~6 MB por aviso), se aplica solo la fila que ha cambiado. Los avisos se agrupan y se aplican de golpe (cada 1–2 s).
import { sortContacts, type ClaudeCar, type ClaudeContact } from "./claude-cars"

export type RealtimeEvent =
  | { table: "coches_claude"; type: "INSERT" | "UPDATE"; row: Partial<ClaudeCar> & { id: string } }
  | { table: "coches_claude"; type: "DELETE"; id: string }
  | { table: "contactos_claude"; type: "INSERT" | "UPDATE"; row: ClaudeContact }
  | { table: "contactos_claude"; type: "DELETE"; id: string }

/** Convierte un aviso de Supabase (postgres_changes) en un evento; null si no trae lo necesario */
export function toRealtimeEvent(table: string, payload: { eventType?: string; new?: Record<string, unknown>; old?: Record<string, unknown> }): RealtimeEvent | null {
  const type = payload.eventType
  if (table !== "coches_claude" && table !== "contactos_claude") return null
  if (type === "DELETE") {
    // Al borrar, Supabase solo manda la clave (id)
    const id = payload.old?.id
    return typeof id === "string" ? { table, type, id } as RealtimeEvent : null
  }
  if (type !== "INSERT" && type !== "UPDATE") return null
  const row = payload.new
  if (!row || typeof row.id !== "string") return null
  return { table, type, row } as RealtimeEvent
}

const withContacts = (car: ClaudeCar, contactos: ClaudeContact[]): ClaudeCar => {
  const sorted = sortContacts(contactos)
  return { ...car, contactos: sorted, ultimo_contacto: sorted.at(-1)?.fecha ?? null }
}

/**
 * Aplica un grupo de eventos a la lista (ordenada de más nuevo a más antiguo). Las columnas que no vienen en el aviso se
 * quedan como estaban (Postgres no manda los valores grandes que no han cambiado) y los contactos del coche se conservan.
 */
export function applyRealtimeBatch(cars: ClaudeCar[], events: RealtimeEvent[]): ClaudeCar[] {
  if (!events.length) return cars
  const byId = new Map(cars.map(c => [c.id, c]))
  const nuevos: string[] = []
  for (const ev of events) {
    if (ev.table === "coches_claude") {
      if (ev.type === "DELETE") { byId.delete(ev.id); continue }
      const prev = byId.get(ev.row.id)
      const row = Object.fromEntries(Object.entries(ev.row).filter(([, v]) => v !== undefined)) as Partial<ClaudeCar>
      if (!prev) {
        nuevos.push(ev.row.id)
        byId.set(ev.row.id, withContacts({ ...(row as ClaudeCar) }, []))
      } else {
        byId.set(ev.row.id, { ...prev, ...row, contactos: prev.contactos, ultimo_contacto: prev.ultimo_contacto })
      }
    } else if (ev.type === "DELETE") {
      for (const [id, car] of byId) {
        if (car.contactos?.some(c => c.id === ev.id)) byId.set(id, withContacts(car, car.contactos.filter(c => c.id !== ev.id)))
      }
    } else {
      const car = byId.get(ev.row.coche_id)
      if (car) byId.set(car.id, withContacts(car, [...(car.contactos ?? []).filter(c => c.id !== ev.row.id), ev.row]))
    }
  }
  const created = (c: ClaudeCar) => Date.parse(c.created_at ?? "") || 0
  const added = [...new Set(nuevos)].map(id => byId.get(id)).filter((c): c is ClaudeCar => !!c).sort((a, b) => created(b) - created(a))
  const kept = cars.filter(c => byId.has(c.id)).map(c => byId.get(c.id)!)
  return [...added, ...kept]
}

/**
 * Tras volver la conexión: los coches que han cambiado desde la última sincronización y la lista de ids que existen
 * (para quitar los borrados mientras tanto). Devuelve la lista nueva.
 */
export function mergeResync(cars: ClaudeCar[], changed: ClaudeCar[], existingIds: string[] | null, contactos: ClaudeContact[]): ClaudeCar[] {
  const events: RealtimeEvent[] = [
    ...changed.map(row => ({ table: "coches_claude" as const, type: "UPDATE" as const, row })),
    ...contactos.map(row => ({ table: "contactos_claude" as const, type: "INSERT" as const, row })),
  ]
  let next = applyRealtimeBatch(cars, events)
  // Los cambiados traen sus contactos completos (select con contactos): mandan sobre los de antes
  const conContactos = new Map(changed.filter(c => Array.isArray(c.contactos)).map(c => [c.id, c.contactos!]))
  if (conContactos.size) next = next.map(c => (conContactos.has(c.id) ? withContacts(c, conContactos.get(c.id)!) : c))
  if (existingIds) { const ok = new Set(existingIds); next = next.filter(c => ok.has(c.id)) }
  return next
}
