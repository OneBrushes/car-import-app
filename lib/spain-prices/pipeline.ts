// Flujo completo de un coche: clasificarlo, buscar comparables en España, clasificarlos y estimar el precio de venta.
// Lo usan el Worker (cola, botón, cron) y el script de prueba local. Las peticiones y la IA llegan inyectadas
// (con su ritmo, su caché y el registro del gasto), así esto no depende de dónde se ejecute.
import { classifyPrompt } from "./ai"
import { classifyFuel, classifyText, isMhev, listingFuel, mergeClassification, modelMatcher, type Classification, type BodyType } from "./classify"
import { estimate, DEFAULT_OPTIONS, type Comparable, type EstimateOptions, type EstimateResult, type Target } from "./estimate"
import {
  WALLAPOP_HEADERS, as24ModelSlugs, as24Url, parseAs24, parseWallapop, wallapopKeywords, wallapopUrl, type CarQuery, type SpainListing,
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
}

export interface PipelineDeps {
  /** GET con ritmo (~1 por segundo) y caché de 24 h por URL. status 0 = error de red */
  fetchText: (url: string, headers?: Record<string, string>) => Promise<{ status: number; text: string }>
  /** Clasificación con IA (con caché por anuncio). null = sin IA o fallo → seguir con reglas */
  classifyAI?: (cacheKey: string, prompt: string) => Promise<{ answer: Partial<Classification> | null; model: "haiku" | "sonnet" } | null>
  log?: (msg: string) => void
}

export interface PipelineResult {
  target: Target & { traccion: Classification["traccion"]; cambio: Classification["cambio"]; clasificacion: Classification["fuente"] }
  comparables: Comparable[]
  result: EstimateResult
  peticiones: number
  avisos: string[]
}

const MAX_WALLAPOP_PAGES = 2
const MAX_AS24_PAGES = 2

export async function runPipeline(car: CarInput, deps: PipelineDeps, opts: EstimateOptions = DEFAULT_OPTIONS): Promise<PipelineResult> {
  const avisos: string[] = []
  let peticiones = 0
  let aiFailed = !deps.classifyAI
  const log = deps.log ?? (() => { })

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
    acabado: car.acabado || cls.acabado || "base",
    cv: car.potencia_cv ?? cls.cv,
    combustible: classifyFuel(car.version) ?? classifyFuel(car.combustible),
    mhev: isMhev(car.version),
    anio: car.anio,
    km: car.km,
    traccion: cls.traccion,
    cambio: cls.cambio,
    clasificacion: cls.fuente,
  }
  if (!target.carroceria) avisos.push("No se ha podido saber la carrocería del coche: indícala a mano")

  const q: CarQuery = { marca: car.marca ?? "", modelo: car.modelo ?? "", version: car.version, anio: car.anio, carroceria: target.carroceria, cv: target.cv }
  const sameModel = modelMatcher(q.marca, q.modelo, q.version)

  // 2) Wallapop
  const listings: SpainListing[] = []
  for (const kw of wallapopKeywords(q)) {
    let next: string | undefined
    for (let page = 0; page < MAX_WALLAPOP_PAGES; page++) {
      const url = wallapopUrl(kw, q.anio, "most_relevance", next)
      const res = await deps.fetchText(url, WALLAPOP_HEADERS); peticiones++
      if (res.status !== 200) { avisos.push(`Wallapop respondió ${res.status || "sin conexión"}`); break }
      let parsed
      try { parsed = parseWallapop(JSON.parse(res.text)) } catch { avisos.push("Wallapop: respuesta no válida"); break }
      listings.push(...parsed.listings)
      log(`Wallapop «${kw}» p${page + 1}: ${parsed.listings.length}`)
      if (!parsed.nextPage || !parsed.listings.length) break
      next = parsed.nextPage
    }
  }

  // 3) AutoScout24.es (filtrado por carrocería en el propio portal)
  let as24Found = false
  for (const path of as24ModelSlugs(q)) {
    const first = await deps.fetchText(as24Url(path, q), { Accept: "text/html" }); peticiones++
    if (first.status === 404) continue
    if (first.status !== 200) { avisos.push(`AutoScout24 respondió ${first.status || "sin conexión"}`); break }
    const parsed = parseAs24(first.text, target.carroceria)
    if (!parsed) continue
    as24Found = true
    listings.push(...parsed.listings)
    log(`AutoScout24 ${path} p1: ${parsed.listings.length} (de ${parsed.pages} págs.)`)
    for (let page = 2; page <= Math.min(parsed.pages, MAX_AS24_PAGES); page++) {
      const more = await deps.fetchText(as24Url(path, q, page), { Accept: "text/html" }); peticiones++
      const p = more.status === 200 ? parseAs24(more.text, target.carroceria) : null
      if (!p) break
      listings.push(...p.listings)
    }
    break
  }
  if (!as24Found) avisos.push("AutoScout24: no se ha encontrado el modelo")

  // 4) Clasificar cada anuncio: reglas; IA solo para los que podrían servir y no dicen el acabado
  const unique = [...new Map(listings.map(l => [`${l.fuente}:${l.anuncio_id}`, l])).values()]
  const comparables: Comparable[] = []
  for (const l of unique) {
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
    comparables.push({ ...l, carroceria: carroceria ?? c.carroceria, acabado: c.acabado, accidentado: c.accidentado, renting: c.renting, cv: l.cv ?? c.cv, clasificacion_fuente: c.fuente, otro_modelo, combustible, mhev })
  }
  if (aiFailed && deps.classifyAI) avisos.push("La IA no ha respondido: se ha clasificado solo con reglas de texto")

  const result = estimate(target, comparables, { ...opts, sinIA: aiFailed })
  return { target, comparables, result, peticiones, avisos }
}
