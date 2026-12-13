"use client"
// Miniatura de la foto principal creada en el navegador, para los coches que no la tienen (fotos que no vienen de un portal
// con versión pequeña, o una principal cambiada con «Fijar como principal»). Se crea una vez y se sube al Worker; desde
// entonces la tarjeta baja ~16 KB en vez de la foto grande.
import { supabase } from "./supabase"
import { MINI_WIDTH, miniPhotoUrl, storagePath } from "./image-size"

const MCP_WORKER_URL = process.env.NEXT_PUBLIC_MCP_WORKER || "https://nordrive-mcp.infonordrive.workers.dev"
/** Una vez por sesión y miniatura (si falla, no se reintenta en bucle) */
const attempted = new Set<string>()

export async function createMiniPhoto(carId: string, fotoUrl: string | null | undefined): Promise<boolean> {
  const mini = miniPhotoUrl(fotoUrl)
  const path = mini && storagePath(mini)
  if (!fotoUrl || !path || attempted.has(path)) return false
  attempted.add(path)
  try {
    const res = await fetch(fotoUrl, { mode: "cors" })
    if (!res.ok) return false
    const bitmap = await createImageBitmap(await res.blob())
    const width = Math.min(MINI_WIDTH, bitmap.width)
    const height = Math.round((bitmap.height * width) / bitmap.width)
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, width, height)
    bitmap.close()
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", 0.72))
    // Navegadores que no saben crear WebP devuelven PNG: no se sube (lo hará otro dispositivo)
    if (!blob || blob.type !== "image/webp") return false
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) return false
    const up = await fetch(`${MCP_WORKER_URL}/api/coches/miniatura?id=${encodeURIComponent(carId)}&path=${encodeURIComponent(path)}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "image/webp" },
      body: blob,
    })
    return up.ok
  } catch {
    return false
  }
}
