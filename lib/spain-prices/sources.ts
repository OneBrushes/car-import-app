// Fuentes de anuncios en España: Wallapop (API de su web), AutoScout24.es (JSON __NEXT_DATA__ de la página de resultados)
// y coches.net (JSON de la página de resultados; solo con el botón de un coche, porque bloquea si se le pide mucho).
// Aquí solo se construyen las URLs y se leen las respuestas (funciones puras, con tests). Las peticiones las hace quien
// llama, con ritmo de ~1 por segundo y caché de 24 h.
import { amgVariant, type BodyType } from "./classify"

export type SourceName = "wallapop" | "autoscout24" | "cochesnet"

/** Anuncio español normalizado */
export interface SpainListing {
  fuente: SourceName
  anuncio_id: string
  url: string
  titulo: string
  /** Versión del anuncio (Wallapop type_attributes.version / AutoScout24 modelVersionInput) */
  version: string | null
  descripcion: string | null
  precio: number
  anio: number | null
  km: number | null
  cv: number | null
  /** Carrocería según el portal (AutoScout24 la filtra en la búsqueda) */
  carroceria_portal: BodyType | null
  /**
   * Días que lleva publicado. Solo es fiable en Wallapop (created_at = fecha real de creación del anuncio): coches.net
   * reinicia la fecha cuando el concesionario renueva el anuncio, y AutoScout24 no la da.
   */
  dias_publicado: number | null
  /** dias_publicado sale de la fecha real de creación (solo Wallapop). Los demás no cuentan para la mediana de días */
  fecha_fiable?: boolean
  /** Cambio tal como lo da el portal («Automático», «Semiautomático», «automatic», «manual»…) */
  cambio_portal?: string | null
  /** Combustible tal como lo da el portal («Diesel», «Diésel», «Gasolina»…) */
  combustible_portal?: string | null
  /** Fotos del anuncio (las primeras, en orden), para el análisis de fotos con IA */
  fotos?: string[]
  /**
   * Vendedor profesional (concesionario, compraventa) o particular. null = no se sabe. En Wallapop se deduce (perfil
   * destacado, garantía, palabras de concesionario o varios coches del mismo usuario); AutoScout24 y coches.net lo dicen
   */
  profesional?: boolean | null
  /** Nombre del concesionario (AutoScout24) */
  vendedor?: string | null
}

export interface CarQuery {
  marca: string
  modelo: string
  version: string | null
  anio: number | null
  carroceria: BodyType | null
  /** Potencia del coche: AutoScout24 filtra por kW (±8 kW ≈ ±10 CV) */
  cv?: number | null
  /** Kilómetros del coche (coches.net filtra por km) */
  km?: number | null
}

/** Carrocería de coches.net (bodyTypeId). El 1 mezcla berlinas y compactos y el 6 SUV normales y coupé: ahí decide el texto */
const CN_BODY: Record<number, BodyType> = { 2: "coupe", 3: "cabrio", 4: "familiar" }

const slug = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")

/** Motor «corto» de la versión: «C 220 d», «40 TDI», «320d», «2.0 TSI»… (para las palabras de búsqueda) */
export function engineToken(version: string | null): string | null {
  if (!version) return null
  const v = version.replace(/\([^)]*\)/g, " ")
  const m = /\b([A-Z]{1,3}) ?(\d{3}) ?(d|e|i|h)?\b/.exec(v) // C 220 d, E 300 e, GLC 300
    ?? /\b(\d{2}) (TDI|TFSI|TSI)(e)?\b/i.exec(v) // 40 TDI
    ?? /\b(\d{3})([dix])\b/.exec(v) // 320d
    ?? /\b(\d\.\d) ?(TDI|TSI|TFSI|CDI|HDI|dCi|BlueHDi|EcoBoost)\b/i.exec(v)
  return m ? m.slice(1).filter(Boolean).join(" ").replace(/\s+/g, " ") : null
}

/** Palabra de carrocería que ayuda a la búsqueda (no hace falta para berlina, compacto ni SUV normal) */
const BODY_KEYWORD: Partial<Record<BodyType, string>> = { familiar: "familiar", suv_coupe: "sportback", coupe: "coupe", cabrio: "cabrio" }

/** Palabras para buscar en Wallapop: marca + modelo + motor (+ carrocería si no es la de serie) */
export function wallapopKeywords(q: CarQuery): string[] {
  // Mercedes-AMG: la gente escribe «A35 AMG» o «A 35 AMG» (Wallapop no los junta): las dos
  const amg = amgVariant(q.marca, q.modelo, q.version)
  if (amg) return [`mercedes ${amg.clase}${amg.num} amg`, `mercedes ${amg.clase} ${amg.num} amg`]
  const marca = q.marca.replace(/-benz/i, "").trim()
  const modelo = q.modelo.replace(/^clase\s+/i, "").replace(/\b(sportback|coupe|coupé|estate|avant|touring|variant)\b/gi, "").trim()
  const engine = engineToken(q.version)
  const base = [marca, engine && /^[A-Z]{1,3} \d{3}/.test(engine) ? engine : `${modelo} ${engine ?? ""}`].join(" ").replace(/\s+/g, " ").trim()
  const extra = q.carroceria ? BODY_KEYWORD[q.carroceria] : undefined
  // Dos búsquedas cuando la carrocería ayuda: la palabra de la marca («avant», «touring», «estate»…) y «familiar»
  if (q.carroceria === "familiar") return [`${base} ${estateWord(q.marca)}`, `${base} familiar`].map(s => s.toLowerCase())
  return [extra ? `${base} ${extra}` : base].map(s => s.toLowerCase())
}

/** Cómo llama cada marca a su familiar (es lo que pone la gente en el título del anuncio) */
export function estateWord(marca: string): string {
  const m = marca.toLowerCase()
  if (/audi/.test(m)) return "avant"
  if (/bmw/.test(m)) return "touring"
  if (/volkswagen|^vw/.test(m)) return "variant"
  if (/skoda/.test(m)) return "combi"
  if (/seat|cupra/.test(m)) return "st"
  if (/opel/.test(m)) return "sports tourer"
  if (/ford/.test(m)) return "sportbreak"
  if (/peugeot|citro/.test(m)) return "sw"
  return "estate"
}

/**
 * Búsqueda amplia: solo marca y modelo («audi rs6», «mercedes c»). Wallapop exige que el anuncio tenga TODAS las palabras,
 * así que las búsquedas concretas («audi rs6 4.0 tfsi familiar») a veces devuelven muy poco. La versión, la carrocería y la
 * potencia las filtra después el programa anuncio a anuncio.
 */
export function wallapopBroadKeywords(q: CarQuery): string {
  const marca = q.marca.replace(/-benz/i, "").trim()
  const modelo = q.modelo.replace(/^clase\s+/i, "").replace(/\b(sportback|coupe|coupé|estate|avant|touring|variant|berlina|familiar)\b/gi, "").trim()
  return `${marca} ${modelo}`.replace(/\s+/g, " ").trim().toLowerCase()
}

/** Con menos anuncios que esto en las búsquedas concretas de Wallapop, se hace también la amplia */
export const WALLAPOP_MIN_RESULTS = 25

export type WallapopOrder = "most_relevance" | "price_low_to_high" | "price_high_to_low" | "newest"

/**
 * Zona de búsqueda de Wallapop (busca alrededor de un punto): toda España = centro en Madrid con 1.000 km; Cataluña = centro
 * de Cataluña con 170 km (llega a toda Cataluña y algo de Aragón y Castellón)
 */
export const WALLAPOP_ZONAS = {
  espana: { latitude: "40.4168", longitude: "-3.7038", distance: "1000000" },
  cataluna: { latitude: "41.7900", longitude: "1.5300", distance: "170000" },
} as const

export function wallapopUrl(keywords: string, anio: number | null, order: WallapopOrder = "most_relevance", nextPage?: string, ambito: keyof typeof WALLAPOP_ZONAS = "espana"): string {
  const p = new URLSearchParams({
    keywords, category_id: "100", ...(WALLAPOP_ZONAS[ambito] ?? WALLAPOP_ZONAS.espana), order_by: order, source: "search_box",
  })
  if (anio) { p.set("min_year", String(anio - 2)); p.set("max_year", String(anio + 2)) }
  if (nextPage) p.set("next_page", nextPage)
  return `https://api.wallapop.com/api/v3/search?${p}`
}
export const WALLAPOP_HEADERS = { "X-DeviceOS": "0", Accept: "application/json" }

export function parseWallapop(json: unknown, now = Date.now()): { listings: SpainListing[]; nextPage: string | null } {
  const j = json as { data?: { section?: { payload?: { items?: any[] } } }; meta?: { next_page?: string } }
  const items = j?.data?.section?.payload?.items ?? []
  const listings: SpainListing[] = []
  // Un usuario con varios coches en la misma búsqueda es casi seguro un profesional
  const porUsuario = new Map<string, number>()
  for (const it of items) if (it?.user_id) porUsuario.set(String(it.user_id), (porUsuario.get(String(it.user_id)) ?? 0) + 1)
  for (const it of items) {
    const price = Number(it?.price?.amount)
    if (!Number.isFinite(price) || price <= 0) continue
    const ta = it.type_attributes ?? {}
    listings.push({
      fuente: "wallapop",
      anuncio_id: String(it.id),
      url: it.web_slug ? `https://es.wallapop.com/item/${it.web_slug}` : `https://es.wallapop.com/item/${it.id}`,
      titulo: String(it.title ?? ""),
      version: ta.version ? String(ta.version) : null,
      descripcion: it.description ? String(it.description).slice(0, 2000) : null,
      precio: Math.round(price),
      anio: Number.isFinite(Number(ta.year)) ? Number(ta.year) : null,
      km: Number.isFinite(Number(ta.km)) ? Number(ta.km) : null,
      cv: Number.isFinite(Number(ta.horsepower)) ? Number(ta.horsepower) : null,
      carroceria_portal: null,
      combustible_portal: ta.engine ? String(ta.engine) : null,
      cambio_portal: ta.gearbox ? String(ta.gearbox) : null,
      ...wallapopDays(it.created_at, now),
      fotos: (Array.isArray(it.images) ? it.images : []).map((im: any) => im?.urls?.medium ?? im?.urls?.big).filter(Boolean).slice(0, 8),
      profesional: wallapopProfessional(it, porUsuario.get(String(it.user_id)) ?? 1),
    })
  }
  return { listings, nextPage: j?.meta?.next_page ?? null }
}

/** Palabras de concesionario o compraventa en un anuncio de Wallapop (texto sin acentos, en minúsculas) */
const DEALER_WORDS = /\b(concesionario|compraventa|compra venta|financiacion|financiamos|financiable|garantia (de )?\d+ (meses|ano)|\d+ meses de garantia|iva deducible|iva incluido|nuestras instalaciones|visitenos|aceptamos (tu|su) (coche|vehiculo)|tasamos|vehiculo de ocasion|precio (al )?contado|precio financiado|transferencia incluida|tramitamos|nuestro stock|horario de)\b/

/**
 * ¿Lo vende un profesional? Wallapop no lo dice en la búsqueda: perfil destacado (PRO), garantía, palabras de concesionario o
 * varios coches del mismo usuario en los resultados. Si no hay ninguna señal, particular
 */
export function wallapopProfessional(it: any, cochesDelUsuario = 1): boolean {
  if (it?.is_top_profile?.flag === true || it?.has_warranty === true || cochesDelUsuario >= 2) return true
  const t = `${it?.title ?? ""} ${it?.description ?? ""}`.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  return DEALER_WORDS.test(t)
}

/** Días publicado de un anuncio de Wallapop por su created_at (milisegundos): la fecha real de creación (fiable) */
export function wallapopDays(createdAt: unknown, now = Date.now()): { dias_publicado: number | null; fecha_fiable: boolean } {
  const ms = Number(createdAt)
  if (!createdAt || !Number.isFinite(ms) || ms <= 0) return { dias_publicado: null, fecha_fiable: false }
  return { dias_publicado: Math.max(0, Math.floor((now - ms) / 86400000)), fecha_fiable: true }
}

/**
 * Variante del coche que la gente escribe en el título («Scirocco R», «Golf GTI», «Leon Cupra», «A3 S3»…): sirve para una
 * búsqueda extra en Wallapop, que exige todas las palabras. null = la versión no indica ninguna.
 */
export function wallapopVariantKeywords(q: Pick<CarQuery, "modelo" | "version"> & { marca?: string }): string | null {
  const amg = amgVariant(q.marca ?? "", q.modelo, q.version)
  if (amg) return `${amg.clase}${amg.num} amg`
  const v = ` ${(q.version ?? "").replace(/[()]/g, " ")} `
  const m = /\s(R|GTI|GTD|GTE|RS ?\d?|S\d|AMG|Cupra|Type R|ST|N|JCW|John Cooper Works|M\d)\s/i.exec(v)
  if (!m) return null
  const modelo = q.modelo.replace(/^clase\s+/i, "").replace(/(sportback|coupe|coupé|estate|avant|touring|variant)/gi, "").trim()
  return `${modelo} ${m[1]}`.replace(/\s+/g, " ").trim().toLowerCase()
}

// --- AutoScout24.es --------------------------------------------------------------------------------------------------------

/** Código de carrocería del filtro de AutoScout24 */
const AS24_BODY: Partial<Record<BodyType, number>> = { compacto: 1, cabrio: 2, coupe: 3, suv: 4, suv_coupe: 4, familiar: 5, berlina: 6, monovolumen: 12 }
const AS24_BODY_REVERSE: Record<number, BodyType> = { 1: "compacto", 2: "cabrio", 3: "coupe", 5: "familiar", 6: "berlina" }

/** Rutas posibles del modelo en AutoScout24 (se prueba en orden; la primera que existe se guarda en caché) */
export function as24ModelSlugs(q: CarQuery): string[] {
  const make = slug(q.marca === "Mercedes" ? "Mercedes-Benz" : q.marca)
  const out: string[] = []
  const engine = engineToken(q.version)
  // Mercedes-AMG: A 35 → a-35-amg, C 63 → c-63-amg, GLC 63 → glc-63-amg (la página de «clase-a» no existe)
  const amg = amgVariant(q.marca, q.modelo, q.version)
  if (amg) out.push(`${make}/${amg.clase}-${amg.num}-amg`)
  const merc = engine && /^([A-Z]{1,3}) (\d{3})/.exec(engine) // C 220 → c-220
  if (merc) out.push(`${make}/${slug(`${merc[1]}-${merc[2]}`)}`)
  const bmw = q.version && /\b(\d{3})[dixe]\b/.exec(q.version) // 320d → 320
  if (bmw && /bmw/i.test(q.marca)) out.push(`${make}/${bmw[1]}`)
  const model = q.modelo.replace(/^(clase|serie)\s+/i, m => m).replace(/\b(sportback|coupe|coupé|estate|avant|touring|variant|cabrio|cabriolet)\b/gi, "").trim()
  if (model) out.push(`${make}/${slug(model)}`)
  return [...new Set(out)]
}

export function as24Url(modelPath: string, q: CarQuery, page = 1): string {
  const p = new URLSearchParams({ cy: "E", atype: "C", sort: "standard", desc: "0" })
  if (q.anio) { p.set("fregfrom", String(q.anio - 2)); p.set("fregto", String(q.anio + 2)) }
  const body = q.carroceria ? AS24_BODY[q.carroceria] : undefined
  if (body) p.set("body", String(body))
  if (q.cv) { const kw = q.cv / 1.35962; p.set("powertype", "kw"); p.set("powerfrom", String(Math.floor(kw - 8))); p.set("powerto", String(Math.ceil(kw + 8))) }
  // SUV coupé: el portal no lo separa del SUV normal, pero sí filtra por texto de la versión
  if (q.carroceria === "suv_coupe" && q.version) { const w = /(sportback|coup[eé])/i.exec(q.version); if (w) p.set("version", w[1].toLowerCase().replace("é", "e")) }
  if (page > 1) p.set("page", String(page))
  return `https://www.autoscout24.es/lst/${modelPath}?${p}`
}

/** Lee los anuncios del __NEXT_DATA__ de una página de resultados. null = la página no tiene datos (modelo inexistente) */
export function parseAs24(html: string, bodyFilter: BodyType | null): { listings: SpainListing[]; pages: number } | null {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html)
  if (!m) return null
  let pp: any
  try { pp = JSON.parse(m[1])?.props?.pageProps } catch { return null }
  if (!pp || !Array.isArray(pp.listings)) return null
  const listings: SpainListing[] = []
  for (const l of pp.listings) {
    const price = Number(l?.price?.priceRaw)
    if (!Number.isFinite(price) || price <= 0) continue
    const reg = /(\d{2})-(\d{4})/.exec(l?.tracking?.firstRegistration ?? "")
    const powerText = (l.vehicleDetails ?? []).map((d: any) => d?.data).find((d: string) => /kW|CV/i.test(d ?? "")) ?? ""
    const cv = /\((\d{2,3})\s*CV\)/i.exec(powerText) ?? /(\d{2,3})\s*CV/i.exec(powerText)
    const kw = /(\d{2,3})\s*kW/i.exec(powerText)
    const version = [l.vehicle?.model, l.vehicle?.modelVersionInput].filter(Boolean).join(" ")
    listings.push({
      fuente: "autoscout24",
      anuncio_id: String(l.id),
      url: l.url ? `https://www.autoscout24.es${l.url}` : `https://www.autoscout24.es/anuncios/${l.id}`,
      titulo: [l.vehicle?.make, version].filter(Boolean).join(" "),
      version: l.vehicle?.modelVersionInput ?? null,
      descripcion: null,
      precio: Math.round(price),
      anio: reg ? Number(reg[2]) : null,
      km: Number.isFinite(Number(l?.tracking?.mileage)) ? Number(l.tracking.mileage) : null,
      cv: cv ? Number(cv[1]) : kw ? Math.round(Number(kw[1]) * 1.35962) : null,
      combustible_portal: l.vehicle?.fuel ?? null,
      carroceria_portal: bodyFilter && AS24_BODY[bodyFilter] && AS24_BODY_REVERSE[AS24_BODY[bodyFilter]!] ? bodyFilter : null,
      // AutoScout24 no da la fecha del anuncio
      dias_publicado: null,
      fecha_fiable: false,
      cambio_portal: l.vehicle?.transmission ?? (l.vehicleDetails ?? []).find((d: any) => d?.iconName === "gearbox")?.data ?? null,
      fotos: (Array.isArray(l.images) ? l.images : []).filter((u: unknown) => typeof u === "string").slice(0, 8),
      // seller.type: «Dealer» o «PrivateSeller» / «Private»
      profesional: typeof l.seller?.type === "string" ? /dealer/i.test(l.seller.type) : null,
      vendedor: l.seller?.companyName ? String(l.seller.companyName) : null,
    })
  }
  return { listings, pages: Number(pp.numberOfPages) || 1 }
}

// --- coches.net ---------------------------------------------------------------------------------------------------------
// La página de resultados trae los anuncios en window.__staticRouterHydrationData (JSON dentro de JSON.parse("…")).
// URL: /<marca>/<modelo>/segunda-mano/?MinYear=…&MaxYear=… (marca con guion como «mercedes-benz», resto con «_»: «alfa_romeo»,
// «clase_c», «q3_sportback»). coches.net bloquea si se le piden muchas páginas: solo se usa con el botón de un coche (1 página).

const cnSlug = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().replace(/[^a-z0-9-]+/g, "_").replace(/^_+|_+$/g, "")

/** Rutas de búsqueda candidatas (la primera que coches.net reconozca como modelo) */
export function cochesNetPaths(q: CarQuery): string[] {
  const make = cnSlug(/^mercedes$/i.test(q.marca) ? "Mercedes-Benz" : q.marca)
  const out: string[] = []
  const model = q.modelo.trim()
  // MINI de 3/5 puertas: en coches.net es el modelo «mini» (no «cooper_s»)
  if (make === "mini" && !/clubman|countryman|paceman|aceman|cabrio|coup|roadster/i.test(`${model} ${q.version ?? ""}`)) out.push("mini/mini")
  // SUV coupé: «Q3 Sportback», «GLC Coupé», «X4»… el modelo propio primero
  if (q.carroceria === "suv_coupe" && !/sportback|coup/i.test(model)) out.push(`${make}/${cnSlug(`${model} sportback`)}`, `${make}/${cnSlug(`${model} coupe`)}`)
  out.push(`${make}/${cnSlug(model)}`)
  const sinCarroceria = model.replace(/\b(estate|avant|touring|variant|kombi|sedan|berlina|cabrio|cabriolet)\b/gi, "").trim()
  if (sinCarroceria && sinCarroceria !== model) out.push(`${make}/${cnSlug(sinCarroceria)}`)
  return [...new Set(out)].slice(0, 3)
}

export function cochesNetUrl(path: string, q: CarQuery, page = 1): string {
  const p = new URLSearchParams()
  if (page > 1) p.set("pg", String(page))
  if (q.anio) { p.set("MinYear", String(q.anio - 2)); p.set("MaxYear", String(q.anio + 2)) }
  // km ±50.000 redondeado a tramos de 10.000: coches del mismo modelo con km parecidos hacen la MISMA búsqueda y comparten la
  // página de la caché (coches.net no filtra por potencia, carrocería ni combustible desde la URL)
  if (q.km != null) { p.set("MinKms", String(Math.max(0, Math.floor((q.km - 50000) / 10000) * 10000))); p.set("MaxKms", String(Math.ceil((q.km + 50000) / 10000) * 10000)) }
  return `https://www.coches.net/${path}/segunda-mano/${p.size ? `?${p}` : ""}`
}

/**
 * Lee la página de resultados. null = no vienen los datos (página de bloqueo o captcha).
 * modeloReconocido = false → coches.net no ha entendido el modelo de la URL (enseña toda la marca): probar otra ruta.
 */
export function parseCochesNet(html: string, now = Date.now()): { listings: SpainListing[]; modeloReconocido: boolean } | null {
  const m = /window\.__staticRouterHydrationData\s*=\s*JSON\.parse\("((?:[^"\\]|\\.)*)"\)/.exec(html)
  if (!m) return null
  let data: any
  try { data = JSON.parse(JSON.parse(`"${m[1]}"`)) } catch { return null }
  const ld: any = Object.values(data?.loaderData ?? {}).find((v: any) => v?.initialResults)
  if (!ld) return null
  const modelId = ld.initialSearch?.vehicles?.[0]?.model?.id ?? ld.initialSearch?.model?.id ?? 0
  const items: any[] = ld.initialResults?.items ?? []
  const listings: SpainListing[] = items.filter(it => it?.id && Number(it.price) > 0).map(it => {
    const created = Date.parse(it.creationDate ?? it.publicationDate ?? "")
    return {
      fuente: "cochesnet" as const,
      anuncio_id: String(it.id),
      url: it.url ? new URL(it.url, "https://www.coches.net").toString() : `https://www.coches.net/${it.id}`,
      titulo: String(it.title ?? `${it.make ?? ""} ${it.model ?? ""}`).trim(),
      version: null,
      descripcion: null,
      precio: Number(it.price),
      anio: it.year ? Number(it.year) : null,
      km: it.km != null ? Number(it.km) : null,
      cv: it.hp ? Number(it.hp) : null,
      carroceria_portal: CN_BODY[Number(it.bodyTypeId)] ?? null,
      // Poco fiable: coches.net reinicia la fecha cuando el concesionario renueva el anuncio (no entra en la mediana de días)
      dias_publicado: Number.isFinite(created) ? Math.max(0, Math.round((now - created) / 86400_000)) : null,
      fecha_fiable: false,
      combustible_portal: it.fuelType ?? null,
      cambio_portal: it.transmission ?? it.transmissionType ?? it.gearbox ?? null,
      profesional: typeof it.isProfessional === "boolean" ? it.isProfessional : null,
      vendedor: it.professionalName ?? it.sellerName ?? it.seller?.name ?? null,
    }
  })
  return { listings, modeloReconocido: modelId !== 0 }
}

/** Página de la marca en coches.net (para saber cómo llama a cada modelo) */
export const cochesNetMakeUrl = (q: Pick<CarQuery, "marca">) =>
  `https://www.coches.net/${cnSlug(/^mercedes$/i.test(q.marca) ? "Mercedes-Benz" : q.marca)}/segunda-mano/`

/** Enlaces que no son modelos en la página de la marca (colores, carrocerías, combustibles…) */
const CN_NOT_MODEL = /^(color_|berlina$|cabrio$|coupe$|4x4$|familiar$|monovolumen$|todoterreno$|pick_up$|furgoneta$|km0$|ocasion$|electrico$|hibrido$|diesel$|gasolina$|automatico$|manual$|deportivo$|compacto$|suv$)/

/** Modelos (slugs) que enlaza la página de la marca: /<marca>/<modelo>/segunda-mano/ */
export function cochesNetModelSlugs(html: string, make: string): string[] {
  const re = new RegExp(`coches\\.net/${make.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/([a-z0-9_-]+)/segunda-mano/`, "g")
  const out = new Set<string>()
  for (const m of html.matchAll(re)) if (!CN_NOT_MODEL.test(m[1])) out.add(m[1])
  return [...out]
}

/**
 * El modelo de coches.net que mejor encaja con el coche: todas las palabras del slug tienen que estar en el modelo o la versión
 * («cooper» para un «Cooper S»; «q3» para un «RS Q3»; «q3_sportback» solo si dice Sportback). Gana el que más palabras casa.
 */
export function bestCochesNetSlug(slugs: string[], q: Pick<CarQuery, "modelo" | "version" | "carroceria"> & { marca?: string }): string | null {
  const text = ` ${`${q.modelo} ${q.version ?? ""}`.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ")} `
  // MINI: el de 3/5 puertas (One, Cooper, Cooper S, John Cooper Works\u2026) es el modelo \u00abmini\u00bb; los dem\u00e1s tienen nombre propio
  if (/^mini$/i.test(q.marca ?? "") && slugs.includes("mini") && !/ (clubman|countryman|paceman|aceman|cabrio|cabriolet|coupe|roadster) /.test(text)) return "mini"
  const words = new Set(text.trim().split(" "))
  let best: { slug: string; score: number } | null = null
  for (const slug of slugs) {
    const parts = slug.split(/[_-]+/).filter(Boolean)
    if (!parts.length || !parts.every(p => words.has(p) || text.includes(` ${p} `))) continue
    const score = parts.length * 10 + slug.length
    if (!best || score > best.score) best = { slug, score }
  }
  return best?.slug ?? null
}
