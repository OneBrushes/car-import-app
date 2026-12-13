// Columnas de coches_claude que se piden a Supabase (sin acceso a la base de datos: lo usan la app y el Worker).
// Leer la fila entera (select *) cuesta ~7 KB por coche; la mitad son JSON grandes que solo hacen falta al abrir la ficha.

/** Se cargan al abrir la ficha de un coche (visor de fotos, equipamiento o comparables) */
export const CLAUDE_CAR_DETAIL_COLUMNS = ["fotos", "ajuste_equipamiento", "resumen_comparables", "avisos_recalculo", "precios_vendedor"] as const

/** Columnas de la tarjeta (todas menos las de detalle). Si se añade una columna que enseñe la tarjeta, va aquí */
export const LIST_COLUMNS = [
  "id", "user_id", "url", "marca", "modelo", "version", "anio", "mes_matriculacion", "km", "potencia_cv", "combustible", "precio_alemania",
  "precio_neto", "iva_deducible", "tipo_vendedor", "nombre_vendedor", "valoracion_vendedor", "unfallfrei", "duenos", "co2", "valor_hacienda",
  "impuesto_matriculacion", "impuesto_calculado", "aviso_impuesto", "precio_venta_estimado_espana", "transporte", "itv", "homologacion", "placas",
  "gestoria", "coste_total_espana", "beneficio", "margen_pct", "desglose", "foto_url", "notas", "estado", "movido_a", "created_at", "updated_at",
  "foto_posicion_y", "facilidad_venta", "facilidad_venta_motivo", "valor_hacienda_origen", "valor_hacienda_version", "verificar_version",
  "anuncio_estado", "anuncio_ultima_comprobacion", "anuncio_fallos_seguidos", "precio_actual", "precio_bajado", "viaje_ciudad_origen", "viaje_km",
  "viaje_horas", "viaje_coste_ruta", "viaje_extras", "viaje_detalle", "retirado_en", "precio_original", "carroceria", "acabado", "traccion", "cambio",
  "precio_venta_fuente", "confianza_precio", "n_comparables", "nivel_comparables", "comparables_p25", "comparables_mediana", "comparables_p75",
  "dias_publicado_mediana", "fecha_recalculo", "precio_venta_propuesto", "beneficio_propuesto", "revisar_precio", "descartado_en",
  "fotos_limpiadas_en", "compactado_en", "equipamiento", "equipamiento_manual", "equipamiento_fotos", "dias_publicado_n", "portales_faltan",
  "facilidad_venta_fuente",
]

/** Para calcular o recalcular un coche (guardar_coche, actualizar_coche, recálculo): todo menos los JSON de la ficha, con las fotos */
export const CAR_WORK_SELECT = [...LIST_COLUMNS, "fotos"].join(", ")

/** Lo que enseña la respuesta corta de guardar_coche / actualizar_coche (shortCarLine) */
export const SHORT_LINE_SELECT = "id, marca, modelo, version, anio, km, precio_alemania, precio_venta_estimado_espana, beneficio, n_comparables, confianza_precio, precio_venta_fuente, estado, fecha_recalculo, coste_total_espana"

/** JSON con las claves ordenadas (jsonb de Postgres no guarda el orden): para comparar valores */
export function stableJson(v: unknown): string {
  if (v === undefined) return "null"
  if (v === null || typeof v !== "object") return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`
  const o = v as Record<string, unknown>
  return `{${Object.keys(o).sort().filter(k => o[k] !== undefined).map(k => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`
}

/**
 * De una fila a guardar, solo las columnas cuyo valor cambia respecto a lo guardado (más updated_at si cambia algo).
 * Así una actualización no reescribe los JSON grandes (desglose, fotos…) si son iguales. changed = false: no hay que escribir.
 */
export function changedColumns(row: Record<string, unknown>, current: Record<string, unknown> | null | undefined, always: string[] = ["updated_at"]): { patch: Record<string, unknown>; changed: boolean } {
  if (!current) return { patch: row, changed: true }
  const patch: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) {
    if (always.includes(k)) continue
    if (!(k in current) || stableJson(v) !== stableJson(current[k])) patch[k] = v
  }
  const changed = Object.keys(patch).length > 0
  if (changed) for (const k of always) if (k in row) patch[k] = row[k]
  return { patch, changed }
}
