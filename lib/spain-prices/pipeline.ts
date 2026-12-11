// Flujo completo de un coche: clasificarlo, buscar comparables en España, clasificarlos y estimar el precio de venta.
// Lo usan el Worker (cola, botón, cron) y el script de prueba local. Las peticiones y la IA llegan inyectadas
// (con su ritmo, su caché y el registro del gasto), así esto no depende de dónde se ejecute.
import { classifyPrompt } from "./ai"
import { classifyFuel, classifyGearbox, classifyText, distortionReason, isMhev, listingFuel, mergeClassification, modelMatcher, normalizeGearbox, type Classification, type BodyType } from "./classify"
import {
  caros, combineReadings, comparableEquipment, equipmentFromAs24Detail, photoRule, readEquipment, type EquipmentReading, type EquipmentTarget, type ExtraId,
} from "./equipment"
import { applyPhotosToComparable, pickPhotos, sizedPhotoUrl, type PhotoExtras } from "./photos-ai"
import { estimate, DEFAULT_OPTIONS, type Comparable, type EstimateOptions, type EstimateResult, type Target } from "./estimate"
import {
  WALLAPOP_HEADERS, WALLAPOP_MIN_RESULTS, wallapopBroadKeywords, wallapopVariantKeywords, type WallapopOrder, as24ModelSlugs, as24Url, bestCochesNetSlug, cochesNetMakeUrl, cochesNetModelSlugs, cochesNetPaths, cochesNetUrl, parseAs24, parseCochesNet, parseWallapop, wallapopKeywords, wallapopUrl, type CarQuery, type SpainListing,
} from "./sources"

export interface CarInput {
  id: string
  marca: string | null
  modelo: string | null
  version: string | null
  anio: number | null
  km: number | null
  potencia_cv: number | null
  combustible?: string | null
  carroceria?: string | null
  acabado?: string | null
  /** Equipamiento del coche (lo leído + lo corregido a mano), precios de los extras y coeficiente de antigüedad */
  equipo?: EquipmentTarget | null
}

export interface PipelineDeps {
  /** GET con ritmo (~1 por segundo) y caché de 24 h por URL. status 0 = error de red */
  fetchText: (url: string, headers?: Record<string, string>) => Promise<{ status: number; text: string }>
  /** Clasificación con IA (con caché por anuncio). null = sin IA o fallo → seguir con reglas */
  classifyAI?: (cacheKey: string, prompt: string) => Promise<{ answer: Partial<Classification> | null; model: "haiku" | "sonnet" } | null>
  log?: (msg: string) => void
  /** Caché de 24 h de las páginas de resultados ya leídas (para no repetir peticiones a los portales) */
  pageCache?: {
    get: (url: string) => Promise<CachedPage | null>
    set: (url: string, page: CachedPage) => void
  }
  /** Carga de una vez las clasificaciones de IA ya guardadas de estos anuncios (una sola consulta) */
  prefetchAI?: (keys: string[]) => Promise<void>
  /**
   * coches.net: solo si se pasa. paginas: cuántas como mucho (1 en «Recalcular todos», 2 con el botón de un coche; la 2.ª solo
   * si la 1.ª sale llena). Si bloquea, markBlocked() y fuera el resto del día.
   */
  cochesNet?: { blocked: () => Promise<boolean>; markBlocked: () => Promise<void>; paginas?: number }
  /**
   * Equipamiento leído de la ficha de los anuncios de AutoScout24.es (la búsqueda no lo trae): caché por anuncio y
   * como mucho `max` fichas nuevas por recálculo (solo de los comparables usados a los que les falta algún extra caro)
   */
  equipmentDetails?: {
    load: (keys: string[]) => Promise<Map<string, EquipmentReading>>
    save: (key: string, reading: EquipmentReading, completo: boolean) => void
    max: number
  }
  /**
   * Análisis de fotos con IA (solo si está activado o se pide para este coche). analyze: lo visto en las fotos de estos
   * comparables (de la caché o pagando; quien llama controla el gasto y el tope). Si falla, se sigue con el texto.
   */
  photoAnalysis?: {
    analyze: (items: { key: string; titulo: string; fotos: string[] }[]) => Promise<Map<string, PhotoExtras>>
    max: number
    maxFotos: number
    minConf: number
    /** Extras caros: confianza 0,85 o verse en 2 fotos */
    minConfCaro?: number
    minFotosCaro?: number
  }
}

/** Una página de resultados ya leída: lo que se guarda en la caché */
export interface CachedPage { status: number; listings: SpainListing[]; next: string | null; pages: number }

export interface PipelineResult {
  target: Target & { traccion: Classification["traccion"]; cambio: Classification["cambio"]; clasificacion: Classification["fuente"] }
  comparables: Comparable[]
  result: EstimateResult
  peticiones: number
  avisos: string[]
  /** Portales que no se han podido consultar (bloqueo, error): el resultado está incompleto y la confianza queda en «baja» */
  portales_faltan: string[]
}

const MAX_WALLAPOP_PAGES = 2
/** Búsqueda extra en Wallapop cuando hay pocos anuncios con la potencia del coche (p. ej. un Scirocco R entre muchos 1.4 TSI) */
const MAX_WALLAPOP_EXTRA_PAGES = 2
/** Con menos anuncios de Wallapop con la potencia del coche (±10 CV) se hace la búsqueda extra */
export const MIN_WALLAPOP_SAME_POWER = 8
/** coches.net da unos 34 anuncios por página: con 30 o más se considera llena y puede haber otra */
export const CN_PAGINA_LLENA = 30
/** Pausa mínima entre peticiones a Wallapop que no vienen de la caché (además del ritmo de quien llama) */
const WALLAPOP_PAUSE_MS = 1200
const MAX_AS24_PAGES = 2
const AI_PARALLEL = 5

export async function runPipeline(car: CarInput, deps: PipelineDeps, opts: EstimateOptions = DEFAULT_OPTIONS): Promise<PipelineResult> {
  const avisos: string[] = []
  const portales_faltan = new Set<string>()
  let peticiones = 0
  let aiFailed = !deps.classifyAI
  const log = deps.log ?? (() => { })

  /** Página de resultados: de la caché (24 h) o del portal; solo se guardan en caché las que se han podido leer */
  const getPage = async (url: string, headers: Record<string, string>, parse: (text: string) => Omit<CachedPage, "status"> | null) => {
    const hit = await deps.pageCache?.get(url)
    if (hit) return { status: hit.status, page: hit as CachedPage | null, cached: true }
    const res = await deps.fetchText(url, headers); peticiones++
    if (res.status !== 200) return { status: res.status, page: null, cached: false }
    let parsed: Omit<CachedPage, "status"> | null = null
    try { parsed = parse(res.text) } catch { parsed = null }
    if (!parsed) return { status: res.status, page: null, cached: false }
    const page: CachedPage = {
      status: 200, next: parsed.next, pages: parsed.pages,
      // La descripción solo hace falta para el acabado y los accidentes: se recorta para que la caché no pese
      listings: parsed.listings.map(l => ({ ...l, descripcion: l.descripcion ? l.descripcion.slice(0, 1500) : null })),
    }
    deps.pageCache?.set(url, page)
    return { status: 200, page, cached: false }
  }

  // 1) El coche alemán: reglas sobre marca + modelo + versión; lo guardado a mano manda; la IA solo si falta la carrocería
  const text = [car.marca, car.modelo, car.version].filter(Boolean).join(" ")
  let cls = classifyText(text)
  if (!cls.carroceria && deps.classifyAI) {
    const ai = await deps.classifyAI(`coche:${car.id}`, classifyPrompt({ marca: car.marca ?? "", modelo: car.modelo ?? "", titulo: text, version: car.version }))
    if (ai === null) aiFailed = true
    else cls = mergeClassification(cls, ai.answer, ai.model)
  }
  const target = {
    carroceria: (car.carroceria as BodyType | null) || cls.carroceria,
    // Lo guardado manda, salvo «base» si la versión dice otra cosa (p. ej. «R 2.0 TSI DSG» → R)
    acabado: (car.acabado && car.acabado !== "base" ? car.acabado : cls.acabado || car.acabado) || "base",
    cv: car.potencia_cv ?? cls.cv,
    combustible: classifyFuel(car.version) ?? classifyFuel(car.combustible),
    mhev: isMhev(car.version),
    anio: car.anio,
    km: car.km,
    traccion: cls.traccion,
    cambio: cls.cambio ?? classifyGearbox(car.version ?? ""),
    clasificacion: cls.fuente,
    equipo: car.equipo ?? null,
  }
  if (!target.carroceria) avisos.push("No se ha podido saber la carrocería del coche: indícala a mano")

  const q: CarQuery = { marca: car.marca ?? "", modelo: car.modelo ?? "", version: car.version, anio: car.anio, carroceria: target.carroceria, cv: target.cv, km: car.km }
  const sameModel = modelMatcher(q.marca, q.modelo, q.version)

  // 2) Wallapop
  const listings: SpainListing[] = []
  const wallapopIds = new Set<string>()
  let lastWallapop = 0
  /** Una página de Wallapop: sin repetir anuncios y con pausa entre peticiones que no salen de la caché */
  const wallapopPage = async (kw: string, order: WallapopOrder, next?: string) => {
    const url = wallapopUrl(kw, q.anio, order, next, opts.wallapopAmbito ?? "espana")
    const cached = await deps.pageCache?.get(url)
    if (!cached) {
      const wait = lastWallapop + WALLAPOP_PAUSE_MS - Date.now()
      if (wait > 0) await new Promise(r => setTimeout(r, wait))
    }
    const res = await getPage(url, WALLAPOP_HEADERS, text => { const w = parseWallapop(JSON.parse(text)); return { listings: w.listings, next: w.nextPage, pages: 0 } })
    if (!res.cached) lastWallapop = Date.now()
    let nuevos = 0
    for (const l of res.page?.listings ?? []) if (!wallapopIds.has(l.anuncio_id)) { wallapopIds.add(l.anuncio_id); listings.push(l); nuevos++ }
    return { ...res, nuevos }
  }
  // Búsquedas concretas y, si traen poco, la amplia (marca y modelo): Wallapop exige todas las palabras en el anuncio
  const keywords = wallapopKeywords(q)
  const broad = wallapopBroadKeywords(q)
  for (let k = 0; k < keywords.length + 1; k++) {
    if (k === keywords.length) {
      if (listings.length >= WALLAPOP_MIN_RESULTS || keywords.includes(broad) || avisos.some(a => a.startsWith("Wallapop"))) break
      keywords.push(broad)
    }
    const kw = keywords[k]
    let next: string | undefined
    for (let page = 0; page < MAX_WALLAPOP_PAGES; page++) {
      const res = await wallapopPage(kw, "most_relevance", next)
      if (res.status !== 200) { avisos.push(`Wallapop respondió ${res.status || "sin conexión"}`); portales_faltan.add("Wallapop"); break }
      if (!res.page) { avisos.push("Wallapop: respuesta no válida"); portales_faltan.add("Wallapop"); break }
      log(`Wallapop «${kw}» p${page + 1}: ${res.page.listings.length}${res.cached ? " (caché)" : ""}`)
      if (!res.page.next || !res.page.listings.length) break
      next = res.page.next
    }
  }
  // 2 bis) Pocos anuncios con la potencia del coche: búsqueda extra (la variante, «scirocco r», o la amplia). Si el coche tiene
  // más potencia que la mayoría de lo encontrado (una versión R, GTI, RS…), de más caro a más barato: así salen primero
  const samePower = () => listings.filter(l => target.cv && l.cv && Math.abs(l.cv - target.cv) <= 10).length
  if (target.cv && !portales_faltan.has("Wallapop") && samePower() < MIN_WALLAPOP_SAME_POWER) {
    const cvs = listings.map(l => l.cv).filter((n): n is number => n != null).sort((a, b) => a - b)
    const cvMediana = cvs.length ? cvs[Math.floor(cvs.length / 2)] : null
    const order: WallapopOrder = cvMediana != null && target.cv > cvMediana + 10 ? "price_high_to_low" : "most_relevance"
    const kw = wallapopVariantKeywords(q) ?? broad
    const antes = samePower()
    let next: string | undefined
    for (let page = 0; page < MAX_WALLAPOP_EXTRA_PAGES; page++) {
      const res = await wallapopPage(kw, order, next)
      if (res.status !== 200 || !res.page) break
      log(`Wallapop extra «${kw}» (${order}) p${page + 1}: ${res.page.listings.length}, ${res.nuevos} nuevos${res.cached ? " (caché)" : ""}`)
      if (!res.page.next || !res.page.listings.length) break
      next = res.page.next
    }
    log(`Wallapop: ${antes} → ${samePower()} anuncios con ${target.cv} CV (±10) tras la búsqueda extra`)
  }

  // 3) AutoScout24.es (filtrado por carrocería en el propio portal)
  let as24Found = false
  for (const path of as24ModelSlugs(q)) {
    const parseAs = (text: string) => { const a = parseAs24(text, target.carroceria); return a && { listings: a.listings, next: null, pages: a.pages } }
    const first = await getPage(as24Url(path, q), { Accept: "text/html" }, parseAs)
    if (first.status === 404) continue
    if (first.status !== 200) { avisos.push(`AutoScout24 respondió ${first.status || "sin conexión"}`); portales_faltan.add("AutoScout24"); break }
    if (!first.page) continue
    as24Found = true
    listings.push(...first.page.listings)
    log(`AutoScout24 ${path} p1: ${first.page.listings.length} (de ${first.page.pages} págs.)${first.cached ? " (caché)" : ""}`)
    for (let page = 2; page <= Math.min(first.page.pages, MAX_AS24_PAGES); page++) {
      const more = await getPage(as24Url(path, q, page), { Accept: "text/html" }, parseAs)
      if (!more.page) break
      listings.push(...more.page.listings)
    }
    break
  }
  // Sin el modelo el portal no aporta nada: cuenta como portal que falta (baja la confianza), igual que un bloqueo
  if (!as24Found && !portales_faltan.has("AutoScout24")) { avisos.push("AutoScout24: no se ha encontrado el modelo"); portales_faltan.add("AutoScout24") }

  // 3 bis) coches.net: una página (unos 34 anuncios, año ±2, km ±50.000) y, con el botón de un coche, la 2.ª si la 1.ª sale
  // llena. Si bloquea, se deja fuera hoy
  if (deps.cochesNet) {
    const cn = deps.cochesNet
    const parseCn = (text: string) => {
      const c = parseCochesNet(text)
      return c && { listings: c.modeloReconocido ? c.listings : [], next: null, pages: c.modeloReconocido ? 1 : 0 }
    }
    /** Páginas siguientes del mismo modelo mientras la anterior salga llena */
    const masPaginas = async (path: string, anterior: number) => {
      for (let pg = 2; pg <= (cn.paginas ?? 1) && anterior >= CN_PAGINA_LLENA; pg++) {
        const res = await getPage(cochesNetUrl(path, q, pg), { Accept: "text/html" }, parseCn)
        if (res.status === 403 || res.status === 429 || (res.status === 200 && !res.page)) {
          avisos.push(`coches.net bloqueó la página ${pg}: se usan las anteriores y se deja fuera hasta mañana`)
          await cn.markBlocked()
          return
        }
        if (res.status !== 200 || !res.page?.pages) return
        listings.push(...res.page.listings)
        log(`coches.net ${path} pág. ${pg}: ${res.page.listings.length}${res.cached ? " (caché)" : ""}`)
        anterior = res.page.listings.length
      }
    }
    if (await cn.blocked()) { avisos.push("coches.net bloqueó una consulta hoy: se deja fuera hasta mañana"); portales_faltan.add("coches.net") }
    else {
      let cnFound = false
      for (const path of cochesNetPaths(q)) {
        const res = await getPage(cochesNetUrl(path, q), { Accept: "text/html" }, parseCn)
        if (res.status === 403 || res.status === 429 || (res.status === 200 && !res.page)) {
          avisos.push("coches.net ha bloqueado la consulta: se deja fuera hasta mañana")
          portales_faltan.add("coches.net")
          await cn.markBlocked()
          break
        }
        if (res.status === 404) continue
        if (res.status !== 200 || !res.page) { avisos.push(`coches.net respondió ${res.status || "sin conexión"}`); portales_faltan.add("coches.net"); break }
        if (!res.page.pages) continue // no ha reconocido el modelo de la URL: siguiente ruta
        cnFound = true
        listings.push(...res.page.listings)
        log(`coches.net ${path}: ${res.page.listings.length}${res.cached ? " (caché)" : ""}`)
        await masPaginas(path, res.page.listings.length)
        break
      }
      // No ha reconocido el modelo con el nombre del coche: se mira en la página de la marca cómo lo llama coches.net
      if (!cnFound && !avisos.some(a => a.startsWith("coches.net"))) {
        const makeRes = await deps.fetchText(cochesNetMakeUrl(q), { Accept: "text/html" }); peticiones++
        const make = cochesNetMakeUrl(q).split("/")[3]
        const slug = makeRes.status === 200 ? bestCochesNetSlug(cochesNetModelSlugs(makeRes.text, make), q) : null
        const path = slug ? `${make}/${slug}` : null
        if (path && !cochesNetPaths(q).includes(path)) {
          const res = await getPage(cochesNetUrl(path, q), { Accept: "text/html" }, parseCn)
          if (res.status === 200 && res.page?.pages) {
            cnFound = true
            listings.push(...res.page.listings)
            log(`coches.net ${path} (por la página de la marca): ${res.page.listings.length}${res.cached ? " (caché)" : ""}`)
            await masPaginas(path, res.page.listings.length)
          } else if (res.status === 403 || res.status === 429 || (res.status === 200 && !res.page)) {
            avisos.push("coches.net ha bloqueado la consulta: se deja fuera hasta mañana")
            portales_faltan.add("coches.net")
            await cn.markBlocked()
          }
        }
      }
      if (!cnFound && !avisos.some(a => a.startsWith("coches.net"))) avisos.push("coches.net: no se ha encontrado el modelo")
      if (!cnFound) portales_faltan.add("coches.net")
    }
  }

  // 4) Clasificar cada anuncio: reglas; IA solo para los que podrían servir y no dicen el acabado
  const unique = [...new Map(listings.map(l => [`${l.fuente}:${l.anuncio_id}`, l])).values()]
  if (deps.prefetchAI && deps.classifyAI) await deps.prefetchAI(unique.map(l => `${l.fuente}:${l.anuncio_id}`))
  // Hasta AI_PARALLEL consultas a la IA a la vez (las de los portales siguen de una en una, arriba)
  const textReadings = new Map<string, EquipmentReading>()
  const classifyOne = async (l: SpainListing): Promise<Comparable> => {
    const head = [l.titulo, l.version].filter(Boolean).join(" ")
    let c = classifyText(head)
    const full = classifyText(`${head} ${l.descripcion ?? ""}`)
    c = { ...c, accidentado: full.accidentado, renting: full.renting, cv: c.cv ?? full.cv }
    const carroceria = l.carroceria_portal ?? c.carroceria
    const otro_modelo = !sameModel(`${l.titulo} ${l.version ?? ""}`)
    const { combustible, mhev } = listingFuel(l.combustible_portal, l.titulo, l.version)
    // ¿Podría servir? Misma carrocería, potencia y año parecidos (año ±2): solo entonces merece la pena pagar la IA
    const candidate = !otro_modelo && carroceria === target.carroceria
      && (!target.combustible || !combustible || combustible === target.combustible)
      && (target.km == null || l.km == null || Math.abs(l.km - target.km) <= 50000)
      && (!target.cv || !l.cv || Math.abs(l.cv - target.cv) <= 10)
      && (!target.anio || !l.anio || Math.abs(l.anio - target.anio) <= 2)
      && !c.accidentado && !c.renting
    if (candidate && !c.acabado && l.descripcion) {
      const fromDesc = classifyText(l.descripcion).acabado
      if (fromDesc && fromDesc !== "Design" && fromDesc !== "Performance" && fromDesc !== "Advanced") c = { ...c, acabado: fromDesc }
      else if (deps.classifyAI && !aiFailed) {
        const ai = await deps.classifyAI(`${l.fuente}:${l.anuncio_id}`, classifyPrompt({ marca: car.marca ?? "", modelo: car.modelo ?? "", titulo: l.titulo, version: l.version, descripcion: l.descripcion }))
        if (ai === null) aiFailed = true
        else c = mergeClassification({ ...c, carroceria }, ai.answer, ai.model)
      }
    }
    // Equipamiento por el texto; si la descripción enumera mucho equipamiento, lo que no nombra pasa a «probablemente no»
    const reading = readEquipment({ texto: [l.titulo, l.version, l.descripcion].filter(Boolean).join("\n"), inferirAusenciaDesde: opts.equipo?.minListaProbable ?? 8 })
    textReadings.set(`${l.fuente}:${l.anuncio_id}`, reading)
    const equipamiento = comparableEquipment(reading)
    // Cambio: el del portal (Wallapop «Semiautomático» = DSG) o, si no lo da, el del título y la versión
    const cambio = normalizeGearbox(l.cambio_portal) ?? classifyGearbox(head)
    const distorsion = distortionReason(l.titulo, l.version, l.descripcion)
    return { ...l, carroceria: carroceria ?? c.carroceria, acabado: c.acabado, accidentado: c.accidentado, renting: c.renting, cv: l.cv ?? c.cv, clasificacion_fuente: c.fuente, otro_modelo, combustible, mhev, equipamiento, cambio, distorsion }
  }
  const comparables: Comparable[] = new Array(unique.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(AI_PARALLEL, unique.length) }, async () => {
    while (next < unique.length) {
      const i = next++
      comparables[i] = await classifyOne(unique[i])
    }
  }))
  // Wallapop ha respondido pero ningún anuncio es del modelo (las búsquedas no lo han encontrado): también falta
  if (!portales_faltan.has("Wallapop") && !comparables.some(c => c.fuente === "wallapop" && !c.otro_modelo)) {
    avisos.push("Wallapop: ningún anuncio del modelo")
    portales_faltan.add("Wallapop")
  }
  if (aiFailed && deps.classifyAI) avisos.push("La IA no ha respondido: se ha clasificado solo con reglas de texto")

  // 5) Equipamiento de los comparables: lo que ya se leyó de su ficha (caché) y, de los usados de AutoScout24.es a los que les
  // falta algún extra caro que sí sabemos del coche, se abre la ficha (pocas, con el ritmo de siempre)
  const k = (c: Comparable) => `${c.fuente}:${c.anuncio_id}`
  const eqDeps = deps.equipmentDetails
  const umbral = opts.equipo?.umbralCaro ?? 1000
  if (target.equipo && eqDeps) {
    const cached = await eqDeps.load(comparables.filter(c => c.fuente === "autoscout24").map(k))
    for (const c of comparables) { const d = cached.get(k(c)); if (d) c.equipamiento = comparableEquipment(combineReadings(d, textReadings.get(k(c)))) }
    const known = caros(target.equipo.precios, umbral).filter(id => target.equipo!.valores[id] != null)
    if (known.length && eqDeps.max > 0) {
      const pre = estimate(target, comparables, { ...opts, sinIA: aiFailed })
      const missing = (c: Comparable) => known.some((id: ExtraId) => c.equipamiento?.[id] == null)
      const todo = comparables.filter(c => c.fuente === "autoscout24" && !cached.has(k(c)) && pre.decisiones.get(k(c))?.usado && missing(c)).slice(0, eqDeps.max)
      let leidas = 0
      for (const c of todo) {
        const res = await deps.fetchText(c.url, { Accept: "text/html" }); peticiones++
        if (res.status !== 200) { if (res.status === 403 || res.status === 429) break; continue }
        const input = equipmentFromAs24Detail(res.text)
        if (!input) continue
        const reading = readEquipment({ ...input, inferirAusenciaDesde: opts.equipo?.minListaProbable ?? 8 })
        eqDeps.save(k(c), reading, !!input.listaCompleta)
        c.equipamiento = comparableEquipment(combineReadings(reading, textReadings.get(k(c))))
        leidas++
      }
      if (todo.length) log(`Equipamiento: ${leidas} de ${todo.length} fichas de AutoScout24 leídas`)
    }
  }

  // 6) Fotos con IA (opcional): de los comparables usados a los que les falta algún extra caro que sí sabemos del coche
  // (desconocido o solo «probablemente no»), sus fotos; la foto manda sobre lo que no se sabía, nunca sobre el texto
  const ph = deps.photoAnalysis
  if (target.equipo && ph && ph.max > 0) {
    const known = caros(target.equipo.precios, umbral).filter(id => target.equipo!.valores[id] != null)
    if (known.length) {
      const pre = estimate(target, comparables, { ...opts, sinIA: aiFailed })
      const needs = (c: Comparable) => known.some((id: ExtraId) => c.equipamiento?.[id] == null)
      const todo = comparables.filter(c => pre.decisiones.get(k(c))?.usado && needs(c) && c.fotos?.length).slice(0, ph.max)
      if (todo.length) {
        try {
          const seen = await ph.analyze(todo.map(c => ({ key: k(c), titulo: c.titulo, fotos: pickPhotos(c.fotos!, ph.maxFotos).map(sizedPhotoUrl) })))
          const rule = photoRule({ confianzaMin: ph.minConf, confianzaMinCaro: ph.minConfCaro, minFotosCaro: ph.minFotosCaro }, target.equipo.precios, umbral)
          let changed = 0
          let contra = 0
          for (const c of todo) {
            const p = seen.get(k(c))
            if (!p) continue
            const r = applyPhotosToComparable(c.equipamiento, p, rule)
            if (JSON.stringify(r.equipamiento) !== JSON.stringify(c.equipamiento)) changed++
            contra += r.contradicciones.length
            c.equipamiento = r.equipamiento
          }
          log(`Fotos: ${seen.size} de ${todo.length} comparables analizados, ${changed} con algún extra visto en las fotos`)
          if (contra) avisos.push(`Fotos: ${contra} extra(s) de comparables en los que la foto contradice al texto (se ha dejado lo del texto)`)
        } catch (e) {
          avisos.push(`Análisis de fotos: ${e instanceof Error ? e.message : String(e)} (se sigue solo con el texto)`)
        }
      }
    }
  }

  const result = estimate(target, comparables, { ...opts, sinIA: aiFailed })
  // Algún portal no se ha podido consultar: el resultado está incompleto → confianza baja
  const faltan = [...portales_faltan]
  if (faltan.length && result.precio != null && result.confianza !== "baja") {
    result.confianza = "baja"
    result.resumen = result.resumen.replace(/confianza (alta|media)/, "confianza baja")
  }
  if (faltan.length) result.resumen = `${result.resumen}\n⚠️ Resultado incompleto: faltó ${faltan.join(" y ")}`
  return { target, comparables, result, peticiones, avisos, portales_faltan: faltan }
}
