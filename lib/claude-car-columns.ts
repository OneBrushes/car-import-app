// Columnas de «Guardados por Claude» que se piden a Supabase. La lista lleva solo lo que enseña la tarjeta cerrada; los JSON
// grandes (fotos, ajuste del equipamiento, resumen de comparables…) se cargan al abrir algo de ese coche. Antes la lista
// pedía la fila entera (~6,9 KB por coche, 6 MB con todos).
import { useEffect } from "react"
import { supabase } from "./supabase"
import type { ClaudeCar } from "./claude-cars"

import { CLAUDE_CAR_DETAIL_COLUMNS, LIST_COLUMNS } from "./claude-car-fields"
export { CLAUDE_CAR_DETAIL_COLUMNS }

/**
 * Lista: columnas de la tarjeta, el nivel del equipamiento (lo único del ajuste que enseña cerrada) y los contactos (para «sin
 * respuesta»). Si alguna columna no existe aún (SQL sin ejecutar), quien llama repite con LIST_SELECT_FALLBACK
 */
export const LIST_SELECT = `${LIST_COLUMNS.join(", ")}, nivel_equipamiento:ajuste_equipamiento->>nivel, contactos:contactos_claude(*)`
export const LIST_SELECT_FALLBACK = "*, contactos:contactos_claude(*)"

/** Coches por página en la lista (los activos caben en una: ordenar y filtrar ven todos) */
export const LIST_PAGE_SIZE = 500

/** ¿Tiene ya el coche los datos de la ficha? (los trae al abrirla o un aviso en tiempo real) */
export const hasCarDetails = (car: Partial<ClaudeCar>) => CLAUDE_CAR_DETAIL_COLUMNS.every(c => car[c as keyof ClaudeCar] !== undefined)

/** Datos de la ficha de un coche (unos KB): null si falla */
export async function loadCarDetails(id: string): Promise<Partial<ClaudeCar> | null> {
  const { data, error } = await supabase.from("coches_claude").select(CLAUDE_CAR_DETAIL_COLUMNS.join(", ")).eq("id", id).maybeSingle()
  if (error || !data) {
    // Sin el SQL de precios_vendedor: lo demás
    const retry = await supabase.from("coches_claude").select("fotos, ajuste_equipamiento, resumen_comparables, avisos_recalculo").eq("id", id).maybeSingle()
    return retry.error ? null : (retry.data as Partial<ClaudeCar>)
  }
  return data as Partial<ClaudeCar>
}

/** Al abrir algo de la ficha (open = true), trae sus datos grandes si la lista aún no los tiene */
export function useCarDetails(car: Partial<ClaudeCar> & { id: string }, open: boolean, onPatch: (changes: Partial<ClaudeCar>) => void) {
  const need = open && !hasCarDetails(car)
  useEffect(() => {
    if (!need) return
    let alive = true
    loadCarDetails(car.id).then(d => { if (alive && d) onPatch(d) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [need, car.id])
}
