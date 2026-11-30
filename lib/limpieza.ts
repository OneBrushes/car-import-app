// Reglas de la limpieza de coches descartados y vendidos (las usa workers/nordrive-mcp/src/limpieza.ts y los tests)

/** primera = deja solo la foto principal (y la app la reduce) y compacta la información */
export type CleanupMode = "fotos" | "comprimir" | "primera" | "eliminar"

/** ¿Le falta trabajo a este coche en este modo? (los movidos a «mis coches» conservan sus fotos: solo cuenta compactar) */
export function isPending(modo: CleanupMode, c: { fotos: string[] | null; compactado_en: string | null; movido_a: string | null }): boolean {
  const fotos = c.movido_a ? 0 : (c.fotos ?? []).length
  if (modo === "eliminar") return true
  if (modo === "primera") return !c.compactado_en || fotos > 1
  if (modo === "fotos") return !c.compactado_en || fotos > 0
  return !c.compactado_en
}
