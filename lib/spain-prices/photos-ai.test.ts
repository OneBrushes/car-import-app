import { describe, expect, it } from "vitest"
import { mergeEquipment, withPhotos } from "./equipment"
import { applyPhotosToCar, applyPhotosToComparable, normalizePhotoOptions, pickPhotos, sizedPhotoUrl } from "./photos-ai"

describe("fotos: cuáles y a qué tamaño", () => {
  it("6 del coche y 3 del comparable, repartidas por la galería y sin repetir", () => {
    const fotos = Array.from({ length: 20 }, (_, i) => `f${i}`)
    expect(pickPhotos(fotos, 6)).toEqual(["f0", "f4", "f8", "f10", "f13", "f17"])
    expect(pickPhotos(fotos, 3)).toEqual(["f0", "f4", "f11"])
    expect(pickPhotos(["a", "b"], 6)).toEqual(["a", "b"])
  })
  it("AutoScout24 a 768×576 y Wallapop a W640", () => {
    expect(sizedPhotoUrl("https://prod.pictures.autoscout24.net/listing-images/x_y.jpg/250x188.webp")).toBe("https://prod.pictures.autoscout24.net/listing-images/x_y.jpg/768x576.webp")
    expect(sizedPhotoUrl("https://cdn.wallapop.com/images/1/a/b/i1.jpg?pictureSize=W800")).toBe("https://cdn.wallapop.com/images/1/a/b/i1.jpg?pictureSize=W640")
    expect(sizedPhotoUrl("https://otro.com/a.jpg")).toBe("https://otro.com/a.jpg")
  })
  it("ajustes: apagado por defecto y límites", () => {
    expect(normalizePhotoOptions(undefined)).toMatchObject({ activo: true, maxFotosCoche: 6, maxFotosComparable: 3, limiteMensualEur: 10, confianzaMin: 0.8 })
    expect(normalizePhotoOptions({ activo: true, confianzaMin: 0.2, maxFotosCoche: 99 })).toMatchObject({ activo: true, confianzaMin: 0.8, maxFotosCoche: 6 })
  })
})

describe("fotos: qué cuenta", () => {
  const base = mergeEquipment({ acc: true, cuero: false }, null)
  it("coche: la foto pone lo que el anuncio no decía (confianza ≥ 0,8); con poca confianza, no", () => {
    const r = applyPhotosToCar(base, {}, { techo_panoramico: { valor: false, confianza: 0.9 }, asientos_cubo: { valor: true, confianza: 0.6 } }, 0.8)
    expect(r.valores.techo_panoramico).toBe(false)
    expect(r.fuente.techo_panoramico).toBe("foto")
    expect(r.valores.asientos_cubo).toBeNull()
  })
  it("coche: si la foto contradice al anuncio, se queda el anuncio y se avisa", () => {
    const r = applyPhotosToCar(base, { cuero: "lista" }, { cuero: { valor: true, confianza: 0.95 } }, 0.8)
    expect(r.valores.cuero).toBe(false)
    expect(r.avisos[0]).toMatch(/Cuero: el anuncio dice que no .* en las fotos parece que sí/)
  })
  it("withPhotos (lo que usa la app y el cálculo) hace lo mismo sin los avisos", () => {
    expect(withPhotos({ cuero: false }, { cuero: { valor: true, confianza: 0.95 }, techo_panoramico: { valor: false, confianza: 0.85 } }, 0.8)).toEqual({ cuero: false, techo_panoramico: false })
  })
  it("comparable: la foto manda sobre el «probablemente no» y sobre lo desconocido, no sobre el texto", () => {
    const r = applyPhotosToComparable({ cuero: false, probable_no: ["techo_panoramico", "head_up"] }, {
      techo_panoramico: { valor: true, confianza: 0.9 }, cuero: { valor: true, confianza: 0.9 }, llantas_19_mas: { valor: true, confianza: 0.85 },
    }, 0.8)
    expect(r.equipamiento).toMatchObject({ techo_panoramico: true, cuero: false, llantas_19_mas: true, probable_no: ["head_up"] })
    expect(r.equipamiento.por_foto).toEqual(["techo_panoramico", "llantas_19_mas"])
    expect(r.contradicciones).toEqual(["cuero"])
  })
})

describe("fotos: extras caros más exigentes", async () => {
  const { photoRule, photoAccepted } = await import("./equipment")
  const rule = photoRule()
  it("extra caro (techo 1.100 €): 0,8 en una foto no basta; 0,85 sí; 0,8 en 2 fotos sí", () => {
    expect(photoAccepted("techo_panoramico", { valor: true, confianza: 0.8, fotos: 1 }, rule)).toBe(false)
    expect(photoAccepted("techo_panoramico", { valor: true, confianza: 0.85, fotos: 1 }, rule)).toBe(true)
    expect(photoAccepted("techo_panoramico", { valor: false, confianza: 0.8, fotos: 2 }, rule)).toBe(true)
    expect(photoAccepted("techo_panoramico", { valor: true, confianza: 0.75, fotos: 3 }, rule)).toBe(false)
  })
  it("extra barato (llantas 600 €): 0,8 en una foto basta", () => {
    expect(photoAccepted("llantas_19_mas", { valor: true, confianza: 0.8, fotos: 1 }, rule)).toBe(true)
  })
  it("con los precios del coche: si el techo de un Porsche vale 2.500 €, es caro; si el gancho vale 1.200 €, también", () => {
    const precios = { ...Object.fromEntries(["techo_panoramico", "cuero", "asientos_cubo", "head_up", "matrix_led", "sonido_premium", "suspension_adaptativa", "camara_360", "acc", "gancho", "paquete_performance", "llantas_19_mas"].map(k => [k, 500])), gancho: 1200 } as any
    const r = photoRule(undefined, precios)
    expect(r.caros).toEqual(["gancho"])
    expect(photoAccepted("gancho", { valor: true, confianza: 0.82, fotos: 1 }, r)).toBe(false)
    expect(photoAccepted("techo_panoramico", { valor: true, confianza: 0.82, fotos: 1 }, r)).toBe(true)
  })
  it("comparable: un techo visto con 0,8 en una sola foto no cambia nada", () => {
    const r = applyPhotosToComparable({ probable_no: ["techo_panoramico"] }, { techo_panoramico: { valor: true, confianza: 0.8, fotos: 1 } }, rule)
    expect(r.equipamiento.techo_panoramico).toBeUndefined()
    expect(r.equipamiento.probable_no).toEqual(["techo_panoramico"])
  })
})

describe("fotos: el peso extra que dan las fotos no sube la venta más de un 1 %", async () => {
  const { estimate, DEFAULT_OPTIONS } = await import("./estimate")
  const { extraPrices } = await import("./equipment")
  const precios = extraPrices([], "Cupra", "León")
  let n = 0
  const comp = (precio: number, equipamiento: object) => ({
    fuente: "wallapop" as const, anuncio_id: String(++n), url: `https://x/${n}`, titulo: "Cupra León VZ", version: null, descripcion: null,
    precio, anio: 2023, km: 55000, cv: 300, carroceria_portal: null, dias_publicado: 10,
    carroceria: "compacto" as const, acabado: "VZ", accidentado: false, renting: false, clasificacion_fuente: "reglas" as const, equipamiento,
  })
  const conocido = { techo_panoramico: false, cuero: false, asientos_cubo: false }
  const target = { carroceria: "compacto" as const, acabado: "VZ", cv: 300, anio: 2023, km: 55000, equipo: { valores: mergeEquipment(conocido, null), precios, coef: 0.56 } }
  const opts = { ...DEFAULT_OPTIONS, negociacion: 0 }
  it("4 anuncios caros pasan de pesar 0,5 a 1 por las fotos: la venta subiría un 5 % → se queda en +1 % y se avisa", () => {
    const comps = [
      ...Array.from({ length: 4 }, () => comp(30000, conocido)),
      ...Array.from({ length: 4 }, () => comp(36000, { ...conocido, por_foto: ["techo_panoramico", "cuero", "asientos_cubo"] })),
    ]
    const r = estimate(target, comps, opts)
    expect(r.precio).toBe(30300) // sin el peso de las fotos saldría 30.000 €; con él, 31.500 €
    expect(r.equipamiento?.aviso_peso_fotos).toMatch(/de 30\.000 € a 31\.500 € \(\+5,0 %\); limitado al 1 %: 30\.300 €/)
    expect(r.resumen).toContain("limitado al 1 %")
  })
  it("si la subida es pequeña (o baja), no se toca", () => {
    const comps = [
      ...Array.from({ length: 4 }, () => comp(30000, conocido)),
      ...Array.from({ length: 4 }, () => comp(29000, { ...conocido, por_foto: ["techo_panoramico", "cuero", "asientos_cubo"] })),
    ]
    const r = estimate(target, comps, opts)
    expect(r.equipamiento?.aviso_peso_fotos).toBeUndefined()
  })
})
