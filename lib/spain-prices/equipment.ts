// Equipamiento que mueve el precio: catálogo de extras, lectura desde el anuncio (lista estructurada del portal y texto)
// y ajuste de los comparables. Sin acceso a la base de datos (lo usan el Worker, la app, los scripts y los tests).
//
// Regla: que un anuncio NO mencione un extra no significa que no lo tenga → null (desconocido). Solo cuenta como «no lo tiene»
// (false) si lo dice el texto («ohne Panoramadach», «sin techo») o si el portal da su lista completa de equipamiento y ese
// extra tiene casilla en ella y no está marcada.

export const EXTRA_IDS = [
  "techo_panoramico", "cuero", "asientos_cubo", "head_up", "matrix_led", "sonido_premium",
  "suspension_adaptativa", "camara_360", "acc", "gancho", "paquete_performance", "llantas_19_mas",
] as const
export type ExtraId = (typeof EXTRA_IDS)[number]
export type Equipment = Partial<Record<ExtraId, boolean | null>>
/**
 * Equipamiento de un comparable: además de sí / no / desconocido, los extras que «probablemente no» tiene (su descripción
 * enumera mucho equipamiento y no los nombra): cuentan al 50 % en el ajuste; las fotos mandan sobre esta suposición
 */
export type ComparableEquipment = Equipment & { probable_no?: ExtraId[]; por_foto?: ExtraId[] }
/** De dónde sale cada valor: lista del portal, texto del anuncio o ausencia en la lista completa del portal */
export type EquipmentSource = "lista" | "texto" | "ausencia"

export interface ExtraDef {
  id: ExtraId
  label: string
  /** Etiqueta corta para los chips y el resumen («techo», «cuero»…) */
  short: string
  /** Precio nuevo por defecto (se puede cambiar en la tabla extras_precios, también por marca / modelo) */
  precio: number
  /** Palabras que dicen que lo tiene (texto ya normalizado: minúsculas, sin tildes, ä→a, ß→ss) */
  si: RegExp[]
  /** Palabras que solo cuentan si van negadas («sin techo»: «techo» suelto no dice nada) */
  soloNegado?: RegExp[]
  /** Frases que dicen expresamente que NO lo tiene (p. ej. «Teilleder» para el cuero) */
  no?: RegExp[]
}

export const EXTRAS: ExtraDef[] = [
  {
    id: "techo_panoramico", label: "Techo panorámico", short: "techo panorámico", precio: 1100,
    si: [/panorama-?\s?(glas)?-?\s?(schiebe)?dach/, /panoramadach/, /schiebe-?\s?(hebe)?-?dach/, /\bglasdach/, /\bpanorama\b(?!\s?-?\s?(kamera|camera|view|ansicht|spiegel|display))/,
      /\bpano\b/, /techo (solar|panoramico|practicable|corredizo|de cristal|acristalado|panoramic)/, /panoramic (sun)?roof/, /\bsun ?roof/, /\bmoon ?roof/],
    soloNegado: [/\btecho\b/],
  },
  {
    id: "cuero", label: "Cuero", short: "cuero", precio: 1500,
    si: [/\bvollleder/, /\bleder-?(sitze|ausstattung|polster|polsterung|bezug|bezuge|innenausstattung|paket)\b/, /\bsitze (in |aus )?(voll)?leder\b/, /\bnappa/, /\bvalcona\b/, /\bmerino\b/, /\bvernasca\b/,
      /\b(asientos|tapiceria|tapizado|interior|butacas)(?: (?!mixt|semi|parcial)\w+){0,2} (de |en )?(cuero|piel)\b(?! ?\/ ?(tela|alcantara))(?! y (tela|alcantara))/,
      /\b(full )?leather (seats|upholstery|interior)\b/, /\bfull leather\b/],
    soloNegado: [/\bcuero\b/, /\bleder\b/],
    no: [/\bteilleder/, /\bsemi-?\s?(cuero|piel)/, /\b(cuero|piel) ?\/ ?(tela|alcantara)/, /\b(tela|alcantara) ?\/ ?(cuero|piel)/, /\bmixt[ao] (cuero|piel)/, /\btapiceria mixta\b/, /\bpartial leather\b/],
  },
  {
    id: "asientos_cubo", label: "Asientos de cubo", short: "asientos de cubo", precio: 1800,
    si: [/\bschalensitz/, /\bbucket/, /\brecaro\b/, /\bbaquets?\b/, /\basientos? (de |tipo )?(cubo|baquet|bucket)/, /\bsabelt\b/],
  },
  {
    id: "head_up", label: "Head-up display", short: "head-up", precio: 700,
    si: [/\bhead ?-?up/, /\bhud\b/, /proyeccion (de datos )?en (el )?parabrisas/],
  },
  {
    id: "matrix_led", label: "Faros Matrix LED", short: "matrix LED", precio: 1000,
    si: [/\bmatrix\b/, /\bmatrix-?led/, /\bmultibeam\b/, /\biq\.? ?light\b/, /\bpixel ?led\b/, /\blaserlicht\b/, /\blaser ?light\b/, /\bfaros laser\b/],
  },
  {
    id: "sonido_premium", label: "Sonido premium", short: "sonido premium", precio: 800,
    si: [/\bbeats ?(audio)?\b/, /\bharman ?\/? ?kardon\b/, /\bharman\b/, /\bb ?& ?o\b/, /\bbang ?(&|and|und|y)? ?olufsen\b/, /\bburmester\b/, /\bbose\b/, /\bmeridian\b/, /\bdynaudio\b/,
      /\bfocal\b/, /\bdenon\b/, /\bmark levinson\b/, /\bbowers ?(&|and)? ?wilkins\b/, /\bb ?& ?w\b/, /\bjbl\b/],
  },
  {
    id: "suspension_adaptativa", label: "Suspensión adaptativa", short: "suspensión adaptativa", precio: 900,
    si: [/\bdcc\b/, /\badaptive[sn]? ?-?(sport)?fahrwerk/, /\badaptivfahrwerk/, /dynamic chassis control/, /\badaptive dynamic/, /\badaptive (suspension|damping|dampers)/,
      /\b(suspension|amortiguacion|amortiguadores) (deportiva )?(adaptativ|variable|regulable electronic|pilotad)/, /\bmagnetic ride\b/, /\bmagne-?ride\b/, /\bdampfer ?regelung\b/,
      /\belektronisch(e|er)? (geregelte )?dampf/, /\bdynamic ride control\b/, /\bpasm\b/, /\bairmatic\b/, /\bluftfederung\b/, /\bsuspension neumatica\b/],
  },
  {
    id: "camara_360", label: "Cámara 360°", short: "cámara 360°", precio: 700,
    si: [/\b360 ?(grad|°|º)? ?-?(kamera|camera|camara|rundum|vision|view)/, /\b(kamera|camara|camera|vision|view) (de )?360\b/, /\barea ?-?view\b/, /\brundumsicht ?-?kamera/,
      /\bsurround ?-?view\b/, /\btop ?-?view( camera| kamera)?\b/, /\bbird ?'?s? ?-?eye\b/, /\bvision 360\b/, /\bumgebungskamera/],
  },
  {
    id: "acc", label: "Control de crucero adaptativo", short: "ACC", precio: 600,
    si: [/\babstands?(regel)?tempomat/, /\babstandsregelung\b/, /\bacc\b/, /adaptive ?-?geschwindigkeitsregel/, /\badaptive[rn]? tempomat/, /\btempomat,? adaptiv/,
      /adaptive cruise/, /\b(control|programador) (de )?(velocidad|crucero) adaptativ/, /\bcrucero adaptativ/, /\bdistronic\b/, /\btravel assist\b/, /\bactive cruise control\b/, /\bpilot assist\b/],
  },
  {
    id: "gancho", label: "Enganche de remolque", short: "enganche", precio: 700,
    si: [/\banhangerkupplung/, /\bahk\b/, /\benganche\b/, /\bbola de remolque\b/, /\bgancho (de )?remolque\b/, /\btow ?-?(bar|hitch)\b/, /\btrailer hitch\b/, /\banhangevorrichtung/],
  },
  {
    id: "paquete_performance", label: "Paquete Performance / Brembo", short: "paquete performance", precio: 1500,
    si: [/\bperformance ?-?(paket|package|pack)\b/, /\bperformancepaket\b/, /\bpaquete (de )?performance\b/, /\bbrembo\b/, /\bakebono\b/, /\bpack performance\b/],
  },
  {
    id: "llantas_19_mas", label: "Llantas de 19\" o más", short: "llantas 19\"+", precio: 600,
    si: [], // se mira aparte: tamaño de las llantas (wheelSize)
  },
]

export const EXTRA_BY_ID = Object.fromEntries(EXTRAS.map(e => [e.id, e])) as Record<ExtraId, ExtraDef>

/** Extras «caros» (precio nuevo ≥ 1.000 €): los que deciden el nivel A */
export const CARO_DEFAULT = 1000

/** Texto normalizado para buscar palabras: minúsculas, sin tildes, ä→a, ß→ss, sin etiquetas HTML */
export function normalizeText(s: string): string {
  return s
    .replace(/<br\s*\/?>|<\/(li|p|div|ul|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&quot;/g, "\"").replace(/&#39;/g, "'")
    .replace(/ß/g, "ss")
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[ \t]+/g, " ")
}

/** Palabras de negación justo antes del extra (sin punto, coma ni salto de línea en medio) */
const NEG = /\b(ohne|kein|keine|keinen|keinem|sin|ni|not|without|falta|fehlt|no(?: (?:tiene|lleva|incluye|trae|dispone de|has|have))?)\s+(?:(?:el|la|los|las|un|una|de|con|eine?n?|das|die|der|mit|a|an)\s+)?$/

function isNegated(text: string, index: number): boolean {
  return NEG.test(text.slice(Math.max(0, index - 30), index))
}

/** «Anhängerkupplung Vorbereitung», «preinstalación de enganche»: solo la preinstalación, no el extra → no cuenta */
const PREP_AFTER = /^[^\n.,;:]{0,12}?\b(vorbereitung|vorbereitet|preinstalacion|preinstalado|prepared|preparation)/
const PREP_BEFORE = /\b(vorbereitung (fur|auf) ?(eine?n? |die |das )?|preinstalacion (de |para )?(el |la )?|preparacion (de |para )?(el |la )?|prepared for (a )?)$/

/** Lo que dice un texto de un extra: true (lo tiene), false (dice que no) o null (no lo menciona), con la frase de la que sale */
function textMatch(def: ExtraDef, text: string): { value: boolean | null; frase: string | null } {
  const snippet = (i: number, len: number) => text.slice(Math.max(0, i - 25), i + len + 15).replace(/\s+/g, " ").trim()
  let pos: string | null = null
  let neg: string | null = null
  for (const re of def.si) {
    for (const m of text.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}gm`))) {
      const i = m.index!
      if (PREP_AFTER.test(text.slice(i + m[0].length, i + m[0].length + 30)) || PREP_BEFORE.test(text.slice(Math.max(0, i - 40), i))) continue
      if (isNegated(text, i)) neg ??= snippet(i, m[0].length)
      else pos ??= snippet(i, m[0].length)
    }
  }
  for (const re of def.soloNegado ?? []) {
    for (const m of text.matchAll(new RegExp(re.source, `${re.flags}gm`))) if (isNegated(text, m.index!)) neg ??= snippet(m.index!, m[0].length)
  }
  if (!pos) for (const re of def.no ?? []) { const m = new RegExp(re.source, `${re.flags}m`).exec(text); if (m) neg ??= snippet(m.index, m[0].length) }
  if (pos) return { value: true, frase: pos }
  return neg ? { value: false, frase: neg } : { value: null, frase: null }
}

function textValue(def: ExtraDef, text: string): boolean | null {
  return textMatch(def, text).value
}

/**
 * Tamaño de las llantas: true si dice 19" o más, false si dice un tamaño menor (16–18"), null si no lo dice.
 * Solo cuenta si va con «llantas / Felgen / Zoll / pulgadas / R19…» (una pantalla de 10 pulgadas no es una llanta).
 */
export function wheelSize(raw: string): boolean | null {
  const text = normalizeText(raw)
  const sizes: number[] = []
  const push = (n: string) => { const v = Number(n); if (v >= 15 && v <= 23) sizes.push(v) }
  for (const m of text.matchAll(/\b(1[5-9]|2[0-3])(?:[.,]\d)? ?(?:zoll|"|''|”|pulgadas|pulg\b|inch|in\b)/g)) {
    // «19 Zoll Display»: si justo después va una pantalla, no es la llanta
    if (/^[^\n,.;]{0,12}(display|pantalla|bildschirm|screen|monitor|navi|touch)/.test(text.slice(m.index! + m[0].length))) continue
    push(m[1])
  }
  for (const m of text.matchAll(/\b(?:llantas?|felgen?|alufelgen|leichtmetallfelgen|alu ?-?felgen|wheels?|rims?|ruedas?|kompletradern?|winterrader|sommerrader)\b[^\n.;]{0,25}?\b(1[5-9]|2[0-3])\b(?![.,]\d)(?! ?(?:zoll|"|''|”|pulgadas|pulg|inch))/g)) push(m[1])
  for (const m of text.matchAll(/\b\d{3}\/\d{2} ?z?r ?(1[5-9]|2[0-3])\b/g)) push(m[1]) // medida de neumático 235/35 R19
  for (const m of text.matchAll(/\br(1[5-9]|2[0-3])\b/g)) push(m[1])
  if (!sizes.length) return null
  return Math.max(...sizes) >= 19
}

export interface EquipmentInput {
  /** Título + versión + descripción (o notas) */
  texto?: string | null
  /** Lista de equipamiento del portal (una entrada por extra: «Panoramadach», «Head-Up Display»…) */
  lista?: string[] | null
  /** Tapicería según el portal («Vollleder», «Teilleder», «Stoff»…) */
  tapiceria?: string | null
  /**
   * La lista es la completa del portal (AutoScout24, mobile.de): entonces los extras que tienen casilla en ella y no salen
   * cuentan como «no lo tiene». Con menos de 8 elementos nunca se considera completa.
   */
  listaCompleta?: boolean
  /**
   * Comparables: si la descripción enumera mucho equipamiento (una lista de verdad, no una frase), lo que no nombra pasa a
   * «probablemente no» (ajuste al 50 %). Número mínimo de elementos de la lista (8); sin esto no se supone nada.
   */
  inferirAusenciaDesde?: number
}

export interface EquipmentReading {
  valores: Record<ExtraId, boolean | null>
  fuente: Partial<Record<ExtraId, EquipmentSource>>
  /** Extras que probablemente no tiene (ver inferirAusenciaDesde) */
  probable?: ExtraId[]
}

/** Extras que se pueden suponer ausentes si la lista no los nombra (el tamaño de llanta casi nunca se pone: no se supone) */
export const PROBABLE_EXTRAS: ExtraId[] = ["techo_panoramico", "cuero", "asientos_cubo", "head_up", "matrix_led", "sonido_premium", "suspension_adaptativa", "camara_360", "acc", "gancho", "paquete_performance"]

/** Palabras de equipamiento en general (no solo los 12 extras): sirven para saber si un trozo de texto es un elemento de una lista */
const EQUIP_WORD = /\b(navegador|navi|navigation|gps|sensor|sensores|parksensor|park|aparcamiento|camara|kamera|camera|climatizador|clima|klima|aire acondicionado|asiento|asientos|sitz|sitze|sitzheizung|faros?|led|xenon|bi-?xenon|llantas?|felgen?|alufelgen|control|asistente|assist|assistent|carplay|android|bluetooth|volante|lenkrad|tapiceria|tapizado|cuadro|cockpit|techo|dach|luces|licht|retrovisor(es)?|spiegel|arranque|keyless|kessy|crucero|tempomat|pantalla|display|audio|sonido|sound|radio|dab|usb|isofix|airbag|alarma|porton|maletero|heckklappe|suspension|fahrwerk|frenos?|bremse|escape|abgas|cristales|lunas|tintad\w*|levas|schaltwippen|cargador|inalambric\w*|wireless|head|matrix|ambiente|ambient|enganche|anhangerkupplung|acc|abs|esp|start|cuero|leder|piel|alcantara|baquet|bucket|beats|harman|bose|360|elevalunas|fensterheber|lluvia|regensensor|cierre|verriegelung|ordenador|bordcomputer|digital|virtual|mandos|multifuncion|multifunktion|limitador|angulo muerto|totwinkel|carril|spurhalte|trafico|senales|verkehrszeichen|calefactad\w*|calefaccion|heizung|beheizbar|memoria|memory|electric\w*|elektrisch\w*|plegables?|anklappbar|wifi|navegacion|apple|mirror|connect|reling|vision|paquete|paket|pack)\b/

/**
 * Cuántos elementos de equipamiento enumera un texto como lista (líneas, viñetas «-», «•», «✔», «+», «;» o comas entre
 * elementos cortos). Una frase larga con dos extras no cuenta como lista.
 */
export function enumeratedItems(texto: string): number {
  const text = normalizeText(texto)
  const items = text.split(/\n|[•·✔✓✅☑►▶■◆●*|;,]|\s[-–—+]\s|^\s*[-–—+]\s/m).map(x => x.trim()).filter(Boolean)
  // Un elemento de lista: corto (hasta 8 palabras) y con alguna palabra de equipamiento
  return items.filter(x => x.split(/\s+/).length <= 8 && EQUIP_WORD.test(x)).length
}

/**
 * Extras que tienen casilla propia en la lista de equipamiento de AutoScout24 / mobile.de: si la lista está completa y no
 * aparecen, el coche no los tiene. (Matrix, sonido premium, suspensión adaptativa, Brembo y el tamaño de llanta no tienen
 * casilla fiable: su ausencia no dice nada.)
 */
export const CASILLA_EN_LISTA: ExtraId[] = ["techo_panoramico", "head_up", "acc", "gancho", "camara_360"]

export function readEquipment(input: EquipmentInput): EquipmentReading {
  const valores = Object.fromEntries(EXTRA_IDS.map(id => [id, null])) as Record<ExtraId, boolean | null>
  const fuente: Partial<Record<ExtraId, EquipmentSource>> = {}
  const lista = (input.lista ?? []).map(normalizeText).map(s => s.trim()).filter(Boolean)
  const listaText = lista.join("\n")
  const texto = input.texto ? normalizeText(input.texto) : ""

  for (const def of EXTRAS) {
    const fromList = lista.length ? (def.id === "llantas_19_mas" ? wheelSize(listaText) : textValue(def, listaText)) : null
    const fromText = texto ? (def.id === "llantas_19_mas" ? wheelSize(texto) : textValue(def, texto)) : null
    // Lo que lo tiene manda (lista o texto); luego un «no» expreso; luego la ausencia en la lista completa
    if (fromList === true) { valores[def.id] = true; fuente[def.id] = "lista" }
    else if (fromText === true) { valores[def.id] = true; fuente[def.id] = "texto" }
    else if (fromList === false) { valores[def.id] = false; fuente[def.id] = "lista" }
    else if (fromText === false) { valores[def.id] = false; fuente[def.id] = "texto" }
  }

  // Lista del portal con una entrada «Leder» / «Cuero» / «Piel» suelta (no «Lederlenkrad» ni «volante de cuero»)
  if (valores.cuero == null && lista.some(x => /^(voll)?(leder|cuero|piel|leather)\b/.test(x) && !/lenkrad|volante|schalt|pomo|wheel|knauf/.test(x))) {
    valores.cuero = true; fuente.cuero = "lista"
  }

  // Tapicería del portal: cuero completo = sí; tela, Alcantara o semicuero = no
  if (input.tapiceria && valores.cuero !== true) {
    const t = normalizeText(input.tapiceria)
    if (/teilleder|semi|mixt|alcantara|stoff|tela|velours|cloth|fabric|textil/.test(t)) { valores.cuero = false; fuente.cuero = "lista" }
    else if (/leder|cuero|piel|leather|nappa/.test(t)) { valores.cuero = true; fuente.cuero = "lista" }
  }

  if (input.listaCompleta && lista.length >= 8) {
    for (const id of CASILLA_EN_LISTA) if (valores[id] == null) { valores[id] = false; fuente[id] = "ausencia" }
  }
  // Regla suave: la descripción enumera mucho equipamiento y no nombra el extra → «probablemente no»
  const probable = input.inferirAusenciaDesde && input.texto && enumeratedItems(input.texto) >= input.inferirAusenciaDesde
    ? PROBABLE_EXTRAS.filter(id => valores[id] == null) : []
  return probable.length ? { valores, fuente, probable } : { valores, fuente }
}

/** El equipamiento de un comparable tal como se guarda (valores + probable_no) */
export function comparableEquipment(r: EquipmentReading): ComparableEquipment {
  const probable = (r.probable ?? []).filter(id => r.valores[id] == null)
  return probable.length ? { ...r.valores, probable_no: probable } : { ...r.valores }
}

/** ¿Probablemente no lo tiene? (solo si no se sabe nada seguro de ese extra) */
export function isProbablyAbsent(comp: ComparableEquipment | null | undefined, id: ExtraId): boolean {
  return comp?.[id] == null && !!comp?.probable_no?.includes(id)
}

/** Equipamiento final del coche: lo leído del anuncio y, encima, lo corregido a mano (también null = «desconocido» a mano) */
export function mergeEquipment(auto: Equipment | null | undefined, manual: Equipment | null | undefined): Record<ExtraId, boolean | null> {
  const out = Object.fromEntries(EXTRA_IDS.map(id => [id, null])) as Record<ExtraId, boolean | null>
  for (const id of EXTRA_IDS) {
    if (manual && id in manual) out[id] = manual[id] ?? null
    else if (auto && auto[id] != null) out[id] = auto[id]!
  }
  return out
}

/** Valida lo que llega del MCP o de la app: solo ids del catálogo y true / false / null */
export function sanitizeEquipment(raw: unknown): Equipment {
  const out: Equipment = {}
  if (!raw || typeof raw !== "object") return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!(EXTRA_IDS as readonly string[]).includes(k)) continue
    if (v === true || v === false || v === null) out[k as ExtraId] = v
    else if (v === "si" || v === "sí" || v === "true") out[k as ExtraId] = true
    else if (v === "no" || v === "false") out[k as ExtraId] = false
    else if (v === "?" || v === "desconocido") out[k as ExtraId] = null
  }
  return out
}

// --- Lectura del anuncio alemán ---------------------------------------------------------------------------------------

/**
 * AutoScout24 (.de / .es / …): __NEXT_DATA__ → listingDetails.vehicle.equipment (lista completa por categorías),
 * vehicle.upholstery y la descripción. null si la página no trae esos datos.
 */
export function equipmentFromAs24Detail(html: string): (EquipmentInput & { titulo: string | null }) | null {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html)
  if (!m) return null
  let l: any
  try { l = JSON.parse(m[1])?.props?.pageProps?.listingDetails } catch { return null }
  if (!l?.vehicle) return null
  const eq = l.vehicle.equipment ?? {}
  const lista: string[] = Object.values(eq).flatMap((items: any) => (Array.isArray(items) ? items.map((x: any) => String(x?.id ?? x?.name ?? "")) : [])).filter(Boolean)
  return {
    lista,
    listaCompleta: lista.length >= 8,
    tapiceria: l.vehicle.upholstery ? String(l.vehicle.upholstery) : null,
    texto: [l.title, l.vehicle.modelVersionInput, l.description].filter(Boolean).join("\n"),
    titulo: l.title ?? null,
  }
}

/**
 * Lo copiado con el botón «Copiar para NorDrive» (mobile.de y otros que bloquean al servidor): la lista de equipamiento
 * que copia el botón (campo «a») o, con un botón antiguo, la sección «Ausstattung» del texto de la página.
 */
export function equipmentFromPasted(data: { h?: string; a?: string[]; d?: string }): EquipmentInput | null {
  const text = (data.h ?? "").replace(/<[^>]*>/g, m => (/^<\/?main/i.test(m) ? "\n" : " "))
  let lista = (data.a ?? []).map(s => String(s).trim()).filter(s => s && s.length < 120)
  if (!lista.length) lista = ausstattungSection(text)
  const tapiceria = /(?:innenausstattung|interior|tapiceria)\s*\n?\s*([^\n]{3,60})/i.exec(text)?.[1] ?? null
  if (!lista.length && !data.d) return text.trim() ? { texto: text.slice(0, 20000) } : null
  return { lista, listaCompleta: lista.length >= 8, tapiceria, texto: [data.d, beschreibungSection(text)].filter(Boolean).join("\n") || null }
}

/** Líneas de la sección «Ausstattung» del texto de la página (hasta el siguiente apartado) */
export function ausstattungSection(text: string): string[] {
  const lines = text.split(/\n+/).map(s => s.trim())
  const start = lines.findIndex(s => /^(ausstattung|sonderausstattung|serienausstattung|equipamiento|features|equipment)$/i.test(s))
  if (start < 0) return []
  const out: string[] = []
  for (const s of lines.slice(start + 1)) {
    if (/^(fahrzeugbeschreibung|beschreibung|description|descripcion|descripción|anbieter|händler|haendler|verkäufer|standort|finanzierung|technische daten|weitere angebote|ähnliche fahrzeuge|kontakt)/i.test(s)) break
    if (s && s.length <= 80) out.push(s)
    if (out.length >= 150) break
  }
  return out
}

function beschreibungSection(text: string): string | null {
  const i = text.search(/\n\s*(fahrzeugbeschreibung|beschreibung)\s*\n/i)
  return i >= 0 ? text.slice(i, i + 6000) : null
}

// --- Precios de los extras ---------------------------------------------------------------------------------------------

export interface ExtraPriceRow { extra: string; marca: string | null; modelo: string | null; precio_nuevo: number }

/** Precio nuevo de cada extra para este coche: marca + modelo > marca > general (tabla) > catálogo */
export function extraPrices(rows: ExtraPriceRow[] | null | undefined, marca: string | null, modelo: string | null): Record<ExtraId, number> {
  const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim()
  const mk = norm(marca)
  const md = norm(modelo)
  const out = Object.fromEntries(EXTRAS.map(e => [e.id, e.precio])) as Record<ExtraId, number>
  const score = (r: ExtraPriceRow) => (r.modelo ? 2 : r.marca ? 1 : 0)
  for (const r of [...(rows ?? [])].sort((a, b) => score(a) - score(b))) {
    if (!(r.extra in out) || !(r.precio_nuevo >= 0)) continue
    if (r.marca && norm(r.marca) !== mk) continue
    if (r.modelo && !(md === norm(r.modelo) || md.startsWith(`${norm(r.modelo)} `))) continue
    out[r.extra as ExtraId] = r.precio_nuevo
  }
  return out
}

// --- Ajustes --------------------------------------------------------------------------------------------------------

export interface EquipmentOptions {
  /** Lo que paga el mercado de usados por un extra respecto a su precio nuevo (0,6) */
  factorUsado: number
  /** Si el ajuste de un comparable pasa de esta fracción de su precio, no se usa (0,08) */
  limiteAjuste: number
  /** Peso de un comparable con más de la mitad de los extras caros desconocidos (0,5) */
  pesoDesconocidos: number
  /** Precio nuevo a partir del cual un extra es «caro» y cuenta para el nivel A (1.000 €) */
  umbralCaro: number
  /** Si el ajuste medio pasa de esta fracción de la venta, la confianza baja un nivel (0,04) */
  ajusteMedioConfianza: number
  /** Comparables con el mismo equipamiento a partir de los cuales se usan solo esos (nivel A) */
  minNivelA: number
  /** Fracción del ajuste para los extras que el comparable «probablemente no» tiene (0,5) */
  factorProbable: number
  /** Elementos que tiene que enumerar la descripción para suponer «probablemente no» lo que no nombra (8; 0 = no suponer) */
  minListaProbable: number
}

export const DEFAULT_EQUIPMENT_OPTIONS: EquipmentOptions = {
  factorUsado: 0.6, limiteAjuste: 0.08, pesoDesconocidos: 0.5, umbralCaro: CARO_DEFAULT, ajusteMedioConfianza: 0.04, minNivelA: 3, factorProbable: 0.5, minListaProbable: 8,
}

/** Datos del equipamiento del coche para el cálculo */
export interface EquipmentTarget {
  valores: Record<ExtraId, boolean | null>
  precios: Record<ExtraId, number>
  /** Coeficiente de depreciación por antigüedad (tabla de Hacienda), p. ej. 0,56 */
  coef: number
}

/** Extras caros (por el precio de ESTE coche) */
export function caros(precios: Record<ExtraId, number>, umbral: number): ExtraId[] {
  return EXTRA_IDS.filter(id => precios[id] >= umbral)
}

/** Valor de un extra en un coche usado: precio nuevo × coeficiente de antigüedad × factor del mercado de usados */
export function usedValue(precioNuevo: number, coef: number, factor: number): number {
  return precioNuevo * coef * factor
}

/** Ajuste de un comparable por extra: valor × (tiene el coche alemán − tiene el comparable); null en cualquiera = sin ajuste */
export function comparableAdjustment(t: EquipmentTarget, comp: ComparableEquipment | null | undefined, opts: EquipmentOptions):
  { total: number; porExtra: Partial<Record<ExtraId, number>>; probables: ExtraId[] } {
  const porExtra: Partial<Record<ExtraId, number>> = {}
  const probables: ExtraId[] = []
  let total = 0
  for (const id of EXTRA_IDS) {
    const a = t.valores[id]
    if (a == null) continue
    // «Probablemente no lo tiene»: como un «no», pero el ajuste solo al 50 %
    const probable = isProbablyAbsent(comp, id)
    const b = probable ? false : comp?.[id]
    if (b == null) continue
    if (probable) probables.push(id)
    if (a === b) continue
    const v = Math.round(usedValue(t.precios[id], t.coef, opts.factorUsado) * ((a ? 1 : 0) - (b ? 1 : 0)) * (probable ? opts.factorProbable : 1))
    // Una suposición solo puede BAJAR el precio: los ajustes que lo suben necesitan datos seguros (lista del portal, mención
    // en el anuncio o foto con confianza alta)
    if (probable && v > 0) continue
    porExtra[id] = v
    total += v
  }
  return { total, porExtra, probables }
}

/** ¿Tiene el comparable el mismo equipamiento en los extras caros que conocemos del coche? (desconocido nunca coincide) */
export function sameExpensiveEquipment(t: EquipmentTarget, comp: Partial<Record<ExtraId, boolean | null>> | null | undefined, umbral: number): boolean {
  const keys = caros(t.precios, umbral).filter(id => t.valores[id] != null)
  if (!keys.length) return false
  return keys.every(id => comp?.[id] != null && comp[id] === t.valores[id])
}

/** Más de la mitad de los extras caros desconocidos → el comparable pesa menos */
export function mostlyUnknown(precios: Record<ExtraId, number>, comp: ComparableEquipment | null | undefined, umbral: number): boolean {
  const keys = caros(precios, umbral)
  // «Probablemente no» cuenta como desconocido: una suposición no puede dar más peso a un comparable (eso también movería el precio)
  const unknown = keys.filter(id => comp?.[id] == null).length
  return unknown * 2 > keys.length
}

/** ¿Sabemos algo del coche alemán en los extras caros? Si no, el equipamiento no interviene (como antes) */
export function hasKnownExpensive(t: EquipmentTarget, umbral: number): boolean {
  return caros(t.precios, umbral).some(id => t.valores[id] != null)
}

// --- Coche alemán: lectura del anuncio y datos para el cálculo ---------------------------------------------------------

/** Kleinanzeigen: descripción y casillas de «Ausstattung» (lista corta, nunca completa) */
export function equipmentFromKleinanzeigen(html: string): EquipmentInput | null {
  const desc = /id="viewad-description-text"[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? null
  const lista = [...html.matchAll(/<li class="checktag"[^>]*>([^<]{2,80})<\/li>/g)].map(m => m[1].trim())
  const titulo = /<h1[^>]*id="viewad-title"[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? ""
  if (!desc && !lista.length) return null
  return { lista, listaCompleta: false, texto: [titulo, desc].filter(Boolean).join("\n") }
}

/** Equipamiento de un anuncio alemán a partir de su HTML (AutoScout24 o Kleinanzeigen). null = no se puede leer */
export function equipmentFromListingHtml(url: string, html: string): EquipmentInput | null {
  let host = ""
  try { host = new URL(url).hostname } catch { return null }
  if (/autoscout24\./.test(host)) return equipmentFromAs24Detail(html)
  if (/kleinanzeigen\.de$/.test(host)) return equipmentFromKleinanzeigen(html)
  return null
}

/** Equipamiento guardado en el coche (columna equipamiento) */
export interface StoredEquipment {
  valores: Equipment
  fuente?: Partial<Record<ExtraId, EquipmentSource>>
  /** De dónde se ha leído: «autoscout24», «kleinanzeigen», «copiado» (botón de mobile.de), «notas»… */
  origen?: string
  fecha?: string
}

/** Lo leído del anuncio y de las notas, juntos (el anuncio manda; las notas de Claude completan lo que falte) */
export function combineReadings(...readings: (EquipmentReading | null | undefined)[]): EquipmentReading {
  const valores = Object.fromEntries(EXTRA_IDS.map(id => [id, null])) as Record<ExtraId, boolean | null>
  const fuente: Partial<Record<ExtraId, EquipmentSource>> = {}
  for (const r of readings) {
    if (!r) continue
    for (const id of EXTRA_IDS) {
      const v = r.valores[id]
      if (v == null) continue
      // Un «sí» gana a un «no» por ausencia en la lista; si no, manda la primera lectura
      if (valores[id] == null || (v === true && fuente[id] === "ausencia")) { valores[id] = v; if (r.fuente[id]) fuente[id] = r.fuente[id] }
    }
  }
  const probable = [...new Set(readings.flatMap(r => r?.probable ?? []))].filter(id => valores[id] == null)
  return probable.length ? { valores, fuente, probable } : { valores, fuente }
}

/** Datos del coche para el cálculo: equipamiento (lo leído + lo corregido a mano), precios de los extras y coeficiente de antigüedad */
export function equipmentTarget(
  car: { marca: string | null; modelo: string | null; anio: number | null; mes_matriculacion?: number | null; equipamiento?: StoredEquipment | null; equipamiento_manual?: Equipment | null },
  precios: ExtraPriceRow[] | null | undefined,
  depreciationPercent: (ageYears: number) => number,
  ageInYears: (first: Date, today?: Date) => number,
  now = new Date(),
): EquipmentTarget {
  const valores = mergeEquipment(car.equipamiento?.valores, car.equipamiento_manual)
  const coef = car.anio ? depreciationPercent(ageInYears(new Date(car.anio, (car.mes_matriculacion ?? 7) - 1, 1), now)) / 100 : 0.5
  return { valores, precios: extraPrices(precios, car.marca, car.modelo), coef }
}

/** Frases del anuncio de las que sale cada extra (las mismas reglas que readEquipment), para revisar por qué se ha detectado */
export function equipmentEvidence(texto: string): { id: ExtraId; valor: boolean; frase: string }[] {
  const text = normalizeText(texto)
  const out: { id: ExtraId; valor: boolean; frase: string }[] = []
  for (const d of EXTRAS) {
    if (d.id === "llantas_19_mas") {
      const v = wheelSize(text)
      if (v != null) out.push({ id: d.id, valor: v, frase: /(llanta|felge|zoll|pulgada|\br1\d|\br2\d)[^\n]{0,30}/.exec(text)?.[0] ?? "tamaño de llanta" })
      continue
    }
    const m = textMatch(d, text)
    if (m.value != null && m.frase) out.push({ id: d.id, valor: m.value, frase: m.frase })
  }
  return out
}

/** Lo visto en las fotos de un extra (fase 2): sí / no / no se sabe, la confianza (0–1) y en cuántas fotos se ve */
export type PhotoExtrasLite = Partial<Record<ExtraId, { valor: boolean | null; confianza: number; fotos?: number }>>

/**
 * Cuándo cuenta una foto: confianza ≥ 0,8; en los extras caros (≥ 1.000 €, con los precios de ese coche) hace falta
 * confianza ≥ 0,85, o ≥ 0,8 y que se vea en 2 fotos distintas. Un número suelto = la misma confianza para todos.
 */
export interface PhotoRule { minConf: number; minConfCaro: number; minFotosCaro: number; caros: ExtraId[] }

/** La regla con los precios de este coche (sin precios: los del catálogo) */
export function photoRule(
  opts: { confianzaMin?: number; confianzaMinCaro?: number; minFotosCaro?: number } = {},
  precios?: Record<ExtraId, number> | null, umbralCaro = CARO_DEFAULT,
): PhotoRule {
  const p = precios ?? (Object.fromEntries(EXTRAS.map(e => [e.id, e.precio])) as Record<ExtraId, number>)
  return {
    minConf: opts.confianzaMin ?? 0.8, minConfCaro: opts.confianzaMinCaro ?? 0.85, minFotosCaro: opts.minFotosCaro ?? 2,
    caros: EXTRA_IDS.filter(id => p[id] >= umbralCaro),
  }
}

/** ¿Cuenta lo visto en las fotos para este extra? */
export function photoAccepted(id: ExtraId, p: { valor: boolean | null; confianza: number; fotos?: number } | null | undefined, rule: PhotoRule | number): boolean {
  if (!p || p.valor == null) return false
  const r = typeof rule === "number" ? { minConf: rule, minConfCaro: rule, minFotosCaro: 1, caros: [] as ExtraId[] } : rule
  if (p.confianza < r.minConf) return false
  if (!r.caros.includes(id)) return true
  return p.confianza >= r.minConfCaro || (p.fotos ?? 0) >= r.minFotosCaro
}

/**
 * Lo leído del anuncio y, donde no decía nada, lo visto en las fotos que cumple la regla (las contradicciones no se
 * deciden: se queda lo del anuncio). Lo corregido a mano se pone encima después (mergeEquipment).
 */
export function withPhotos(valores: Equipment | null | undefined, fotos: PhotoExtrasLite | null | undefined, rule: PhotoRule | number): Equipment {
  const out: Equipment = { ...(valores ?? {}) }
  for (const id of EXTRA_IDS) {
    const p = fotos?.[id]
    if (photoAccepted(id, p, rule) && out[id] == null) out[id] = p!.valor
  }
  return out
}
