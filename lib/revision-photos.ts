// Fotos de la revisión: se comprimen en el móvil antes de guardarlas (sin red se quedan en la cola hasta subirlas).
// Sin librerías ni Web Workers externos: así funciona sin conexión. JPEG porque lo entienden todos (también el PDF).

/** Lado largo máximo y tamaño máximo tras comprimir */
export const PHOTO_MAX_SIDE = 1600
export const PHOTO_MAX_BYTES = 700 * 1024
/** Si ni reduciendo baja de esto, no se guarda */
export const PHOTO_HARD_LIMIT = 1.5 * 1024 * 1024
export const THUMB_SIDE = 240

async function decode(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
    if (typeof createImageBitmap === "function") {
        try { return await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions) } catch { /* HEIC u otros: se prueba con <img> */ }
    }
    const url = URL.createObjectURL(file)
    try {
        const img = new Image()
        img.decoding = "async"
        img.src = url
        await img.decode()
        return img
    } finally {
        URL.revokeObjectURL(url)
    }
}

const size = (img: ImageBitmap | HTMLImageElement) =>
    "naturalWidth" in img ? { w: img.naturalWidth, h: img.naturalHeight } : { w: img.width, h: img.height }

function draw(img: ImageBitmap | HTMLImageElement, maxSide: number): HTMLCanvasElement {
    const { w, h } = size(img)
    const scale = Math.min(1, maxSide / Math.max(w, h))
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext("2d")!
    ctx.fillStyle = "#fff"
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas
}

const toBlob = (canvas: HTMLCanvasElement, quality: number) =>
    new Promise<Blob>((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error("No se pudo comprimir la foto"))), "image/jpeg", quality))

export interface CompressedPhoto { blob: Blob; thumb: string; width: number; height: number }

/** Comprime una foto de la cámara (≤ 1600 px y ≈ 700 KB) y saca su miniatura */
export async function compressPhoto(file: Blob): Promise<CompressedPhoto> {
    const img = await decode(file)
    try {
        let blob: Blob | null = null
        let canvas: HTMLCanvasElement | null = null
        for (const [side, q] of [[PHOTO_MAX_SIDE, 0.72], [1280, 0.62], [1024, 0.55]] as const) {
            canvas = draw(img, side)
            blob = await toBlob(canvas, q)
            if (blob.size <= PHOTO_MAX_BYTES) break
        }
        if (!blob || !canvas || blob.size > PHOTO_HARD_LIMIT) throw new Error("La foto pesa demasiado incluso comprimida")
        const thumb = draw(canvas as unknown as HTMLImageElement, THUMB_SIDE).toDataURL("image/jpeg", 0.6)
        return { blob, thumb, width: canvas.width, height: canvas.height }
    } finally {
        if ("close" in img) img.close()
    }
}

/** Reduce una imagen ya subida (miniatura para la copia local o foto pequeña para el PDF) → data URL JPEG */
export async function shrinkToDataUrl(blob: Blob, maxSide: number, quality = 0.6): Promise<{ dataUrl: string; width: number; height: number }> {
    const img = await decode(blob)
    try {
        const canvas = draw(img, maxSide)
        return { dataUrl: canvas.toDataURL("image/jpeg", quality), width: canvas.width, height: canvas.height }
    } finally {
        if ("close" in img) img.close()
    }
}
