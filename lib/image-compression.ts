import imageCompression from 'browser-image-compression'

/**
 * Comprime una imagen y la convierte a WebP
 * @param file - Archivo de imagen original
 * @param maxSizeMB - Tamaño máximo en MB (por defecto 0.05 = 50KB para avatares)
 * @param maxWidthOrHeight - Dimensión máxima (por defecto 800px)
 * @returns Promise<File> - Archivo comprimido en formato WebP
 */
export async function compressImage(
    file: File,
    maxSizeMB: number = 0.05, // 50KB por defecto
    maxWidthOrHeight: number = 800
): Promise<File> {
    const options = {
        maxSizeMB,
        maxWidthOrHeight,
        useWebWorker: true,
        fileType: 'image/webp', // Convertir a WebP
        initialQuality: 0.8,
    }

    try {
        const compressedFile = await imageCompression(file, options)

        // Renombrar el archivo con extensión .webp
        const newFileName = file.name.replace(/\.[^/.]+$/, '.webp')
        const webpFile = new File([compressedFile], newFileName, {
            type: 'image/webp',
            lastModified: Date.now(),
        })

        return webpFile
    } catch (error) {
        console.error('Error compressing image:', error)
        throw new Error('No se pudo comprimir la imagen')
    }
}

/**
 * Comprime una imagen de perfil (máx 50KB)
 */
export async function compressProfileImage(file: File): Promise<File> {
    return compressImage(file, 0.05, 400) // 50KB, 400x400px
}

/**
 * Comprime una imagen de coche (máx 100KB)
 */
export async function compressCarImage(file: File): Promise<File> {
    return compressImage(file, 0.1, 1200) // 100KB, 1200px
}

// ¿El navegador sabe codificar WebP en un canvas? (Safari antiguo no: devuelve PNG y pesaría más que el original)
let webpSupport: boolean | null = null
function canEncodeWebp(): boolean {
    if (webpSupport === null) {
        try {
            const canvas = document.createElement('canvas')
            canvas.width = canvas.height = 1
            webpSupport = canvas.toDataURL('image/webp').startsWith('data:image/webp')
        } catch {
            webpSupport = false
        }
    }
    return webpSupport
}

/** Por debajo de esto la foto se sube tal cual (recomprimir no ahorra casi nada) */
export const UPLOAD_SKIP_BYTES = 300 * 1024

/**
 * Foto para subir a Storage: lado mayor ~1600 px, WebP calidad 0.8 (JPEG si no hay WebP).
 * Las fotos del móvil (3–5 MB) quedan en unos 200–400 KB. Si ya es pequeña, o algo falla, se sube el original.
 */
export async function compressForUpload(file: File, maxWidthOrHeight = 1600, quality = 0.8): Promise<File> {
    if (file.size < UPLOAD_SKIP_BYTES || file.type === 'image/gif' || file.type === 'image/svg+xml') return file
    const webp = canEncodeWebp()
    const fileType = webp ? 'image/webp' : 'image/jpeg'
    try {
        const out = await imageCompression(file, {
            maxSizeMB: 2, // tope alto: manda la calidad, no el peso
            maxWidthOrHeight,
            useWebWorker: true,
            fileType,
            initialQuality: quality,
        })
        if (out.size >= file.size) return file
        const name = file.name.replace(/\.[^/.]+$/, '') + (webp ? '.webp' : '.jpg')
        return new File([out], name, { type: fileType, lastModified: Date.now() })
    } catch (error) {
        console.error('Error compressing image:', error)
        return file
    }
}
