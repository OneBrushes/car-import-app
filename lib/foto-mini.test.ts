import { describe, expect, it } from "vitest"
import { miniPhotoUrl, portalMiniUrl, storagePath, storedPhotoSize, withMinis } from "./image-size"

const P = "https://x.supabase.co/storage/v1/object/public/coches-claude/6cbd2026-135e-48e3-85f2-539c2b5ea272/"

describe("miniatura de la foto principal", () => {
  it("misma carpeta, sin medidas y en WebP", () => {
    expect(miniPhotoUrl(`${P}fc369000facacf53536cf0c59f8363bb-1600x1200.jpg`)).toBe(`${P}fc369000facacf53536cf0c59f8363bb-mini.webp`)
    expect(miniPhotoUrl(`${P}abc.webp`)).toBe(`${P}abc-mini.webp`)
  })
  it("de una miniatura, ella misma; de fotos que no son nuestras, ninguna", () => {
    expect(miniPhotoUrl(`${P}abc-mini.webp`)).toBe(`${P}abc-mini.webp`)
    expect(miniPhotoUrl("https://img.classistatic.de/api/v1/mo-prod/images/aa/x?rule=mo-1600.jpg")).toBeNull()
    expect(miniPhotoUrl(null)).toBeNull()
  })
  it("la miniatura no parece una foto con medidas (no se confunde al copiar)", () => {
    expect(storedPhotoSize(`${P}abc-mini.webp`)).toBeNull()
  })
  it("ruta en el bucket y limpieza que conserva la miniatura", () => {
    expect(storagePath(`${P}abc-mini.webp`)).toBe("6cbd2026-135e-48e3-85f2-539c2b5ea272/abc-mini.webp")
    expect(withMinis([`${P}abc-1280x960.webp`, "https://otro/x.jpg"])).toEqual([`${P}abc-1280x960.webp`, "https://otro/x.jpg", `${P}abc-mini.webp`])
  })
  it("versión pequeña de cada portal", () => {
    expect(portalMiniUrl("https://img.classistatic.de/api/v1/mo-prod/images/aa/x?rule=mo-1600.jpg")).toContain("rule=mo-360.jpg")
    expect(portalMiniUrl("https://prod.pictures.autoscout24.net/listing-images/abc_123.jpg/1280x960.webp")).toBe("https://prod.pictures.autoscout24.net/listing-images/abc_123.jpg/480x360.webp")
    expect(portalMiniUrl("https://cdn.wallapop.com/images/10420/x.jpg?pictureSize=W640")).toContain("pictureSize=W320")
    expect(portalMiniUrl("https://otro.com/foto.jpg")).toBeNull()
  })
})
