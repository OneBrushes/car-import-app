// Clasificación de un coche (alemán o anuncio español) por CARROCERÍA y ACABADO, para comparar como con como.
// Nivel 1: reglas de texto (esto). Nivel 2/3: IA (Haiku → Sonnet) solo si las reglas no bastan (ver ai.ts).

export const BODY_TYPES = ["berlina", "familiar", "suv", "suv_coupe", "coupe", "cabrio", "compacto", "monovolumen", "pickup"] as const
export type BodyType = (typeof BODY_TYPES)[number]

export const BODY_LABELS: Record<BodyType, string> = {
  berlina: "Berlina", familiar: "Familiar", suv: "SUV", suv_coupe: "SUV coupé", coupe: "Coupé", cabrio: "Cabrio",
  compacto: "Compacto", monovolumen: "Monovolumen", pickup: "Pick-up",
}

export interface Classification {
  carroceria: BodyType | null
  /** Acabado normalizado ("AMG Line", "S line", "M Sport", "R-Line"…); "base" = sin acabado; null = no se sabe */
  acabado: string | null
  traccion: "4x4" | "delantera_trasera" | null
  cambio: "automatico" | "manual" | null
  cv: number | null
  accidentado: boolean
  renting: boolean
  /** alta = carrocería y acabado claros; media = falta uno; baja = faltan los dos */
  seguridad: "alta" | "media" | "baja"
  fuente: "reglas" | "haiku" | "sonnet"
}

const norm = (s: string) => ` ${s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9.+&]+/g, " ").replace(/\s+/g, " ").trim()} `

/** Clases de Mercedes con versiones AMG «de verdad» (A 35, A 45, C 43, C 63, GLC 63…; no el paquete AMG Line) */
const AMG_CLASSES = "a|b|c|e|s|g|cla|cls|gla|glb|glc|gle|gls|sl|slc"
const AMG_NUMS = "35|43|45|53|55|63|65"

// --- Carrocería ---------------------------------------------------------------------------------------------------------

/** Modelos que son SUV (o todoterreno) de serie */
const SUV_MODELS = /\b(q2|q3|q4|q5|q7|q8|e tron|sq5|sq7|sq8|rs q3|rsq3|rs q8|x1|x2|x3|x4|x5|x6|x7|ix3|ix|gla|glb|glc|gle|gls|g ?\d{3}|g class|clase g|ml|eqa|eqb|eqc|tiguan|t roc|troc|t cross|touareg|taigo|id\.?4|id\.?5|kodiaq|karoq|kamiq|enyaq|ateca|arona|tarraco|formentor|ateca|macan|cayenne|xc40|xc60|xc90|evoque|velar|discovery|range rover|defender|kuga|puma|ecosport|edge|3008|5008|2008|qashqai|tucson|sportage|rav4|cx 5|cx 30|cx 60|stelvio|mokka|grandland|crossland)\b/
/** SUV que ya son «coupé» de serie */
const SUV_COUPE_MODELS = /\b(x4|x6|x2|glc coupe|gle coupe|q8|e tron sportback|taigo|evoque coupe)\b/
const ESTATE = /\b(estate|kombi|touring|avant|variant|sports? ?tourer|sportstourer|sw|break|sportbreak|shooting brake|allroad|t modell|sportswagon|sports ?wagon|tourer|combi|familiar|station ?wagon|wagon|alltrack)\b/
const CABRIO = /\b(cabrio|cabriolet|convertible|roadster|spider|spyder|descapotable)\b/
/** Solo se fabrican (o casi siempre se venden) como coupé o como descapotable */
const COUPE_ONLY_MODELS = /\b(scirocco|tt|tts|tt rs|rcz|370 ?z|350 ?z|gt ?86|gr ?86|brz|cayman|supra|amg gt|m2|alpine|a110|corrado|eos)\b/
const CABRIO_ONLY_MODELS = /\b(boxster|mx ?5|miata|z4|slk|slc|124 spider)\b/
const COUPE = /\b(coupe|coupé)\b/
const VAN = /\b(touran|sharan|clase v|v klasse|vito|tourneo|zafira|galaxy|s max|caddy|multivan|california|alhambra|classe b|clase b|b klasse|serie 2 active tourer|2er active tourer|2er gran tourer)\b/
const PICKUP = /\b(amarok|hilux|ranger|navara|clase x|x klasse|pick ?up)\b/
/** Compactos / utilitarios de serie (hatchback) */
const HATCH_MODELS = /\b(golf|polo|up|a1|a3|serie 1|1er|116|118|120|125|128|m135|clase a|a klasse|a ?1[0-9]0|a ?2[0-9]0|a 35|a 45|ibiza|leon|fabia|scala|corsa|astra|fiesta|focus|clio|megane|208|308|i20|i30|ceed|yaris|auris|mini|cooper|one|id\.?3|born|mazda ?3|civic|500|tipo)\b/

export function classifyBody(text: string): BodyType | null {
  const t = norm(text)
  if (PICKUP.test(t)) return "pickup"
  if (CABRIO.test(t)) return "cabrio"
  // Modelos que solo existen con una carrocería: el anuncio no lo dice porque no hace falta («Scirocco R» = coupé)
  if (CABRIO_ONLY_MODELS.test(t)) return "cabrio"
  if (COUPE_ONLY_MODELS.test(t)) return "coupe"
  const suv = SUV_MODELS.test(t)
  if (suv && (SUV_COUPE_MODELS.test(t) || /\b(sportback|coupe)\b/.test(t))) return "suv_coupe"
  if (suv) return "suv"
  if (VAN.test(t)) return "monovolumen"
  if (ESTATE.test(t) || /\b(leon|cupra leon)\b.*\bst\b/.test(t) || /\bst\b.*\b(leon)\b/.test(t)) return "familiar"
  // «Sportback» fuera de los SUV: A1/A3 = compacto de 5 puertas; A5/A7 = berlina de 5 puertas (liftback)
  if (/\bsportback\b/.test(t)) return /\b(a1|a3|s3|rs3)\b/.test(t) ? "compacto" : "berlina"
  if (/\bgran coupe\b/.test(t)) return "berlina"
  if (COUPE.test(t)) return "coupe"
  if (HATCH_MODELS.test(t)) return /\b(sedan|limousine|berlina)\b/.test(t) ? "berlina" : "compacto"
  // Berlinas de serie (Clase C/E, A4/A6, Serie 3/5, Passat, Octavia, Superb…) si no dice otra cosa
  if (/\b(clase [ces]|c klasse|e klasse|s klasse|c ?\d{3}|e ?\d{3}|s ?\d{3}|cla|a4|a6|a8|s4|s6|rs4|rs6|serie [3-7]|[3-7]er|3\d\d[deix]?|5\d\d[deix]?|passat|arteon|octavia|superb|insignia|mondeo|model 3|i4|i5|s60|s90|giulia|508)\b/.test(t)) return "berlina"
  if (/\b(sedan|limousine|berlina|saloon)\b/.test(t)) return "berlina"
  return null
}

// --- Acabado -------------------------------------------------------------------------------------------------------------

/** [patrón, acabado normalizado]. El orden importa: los más concretos primero */
const TRIMS: [RegExp, string][] = [
  [/\bamg ?line\b|\bamg ?paket\b|\bamg sport\b/, "AMG Line"],
  // Mercedes-AMG de verdad (A 35, C 63 S, GLC 63…): el acabado es «AMG», no «base» aunque no diga más
  [new RegExp(`\\bmercedes ?amg\\b|\\bamg (${AMG_CLASSES}) ?(${AMG_NUMS})\\b|\\b(${AMG_CLASSES}) ?(${AMG_NUMS}) (s )?(amg|4matic)`), "AMG"],
  [/\bavantgarde\b/, "Avantgarde"],
  [/\bexclusive\b/, "Exclusive"],
  [/\bprogressive\b/, "Progressive"],
  [/\belegance\b/, "Elegance"],
  [/\bm ?sport ?pro\b/, "M Sport"],
  [/\bm ?sport(paket)?\b|\bm ?paket\b|\bpack m\b|\bpaquete m\b|\bm sportpaket\b/, "M Sport"],
  [/\bsport ?line\b/, "Sport Line"],
  [/\bluxury ?line\b/, "Luxury Line"],
  [/\bmodern ?line\b/, "Modern Line"],
  [/\bs ?line\b|\bsline\b/, "S line"],
  [/\bblack ?line\b|\bblack edition\b/, "S line"],
  [/\bclubsport\b/, "Clubsport"],
  [/\bgti\b/, "GTI"],
  [/\bgtd\b/, "GTD"],
  [/\bgte\b/, "GTE"],
  [/\br ?line\b|\brline\b/, "R-Line"],
  // Golf R, Scirocco R, T-Roc R…: la versión deportiva (después de R-Line, que se detecta antes)
  [/\b(golf|scirocco|t ?roc|tiguan|arteon|touareg|passat|leon|cupra)( 2\.0| tsi)* r\b|\br 2\.0\b|\b\d{3} r\b|^ r\b/, "R"],
  [/\bhighline\b/, "Highline"],
  [/\bcomfortline\b/, "Comfortline"],
  [/\btrendline\b/, "Trendline"],
  [/\bst ?line\b/, "ST-Line"],
  [/\bvignale\b/, "Vignale"],
  [/\btitanium\b/, "Titanium"],
  [/\bxcellence\b/, "Xcellence"],
  [/\bfr\b/, "FR"],
  [/\bsportline\b/, "Sportline"],
  [/\bl ?& ?k\b|\blaurin\b/, "L&K"],
  [/\br ?design\b/, "R-Design"],
  [/\binscription\b/, "Inscription"],
  [/\bgt ?line\b/, "GT Line"],
  [/\badvanced\b/, "Advanced"],
  [/\bdesign\b/, "Design"],
  [/\bperformance\b/, "Performance"],
]

/** Acabados que en la práctica valen lo mismo (para comparar) */
const TRIM_EQUIV: Record<string, string> = { "Sport Line": "Sport Line", "Black line": "S line" }

export function classifyTrim(text: string): string | null {
  const t = norm(text)
  for (const [re, name] of TRIMS) if (re.test(t)) return TRIM_EQUIV[name] ?? name
  return null
}

export const sameTrim = (a: string | null, b: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase()

// --- Resto ---------------------------------------------------------------------------------------------------------------

export function classifyDrive(text: string): Classification["traccion"] {
  const t = norm(text)
  return /\b(4matic|quattro|xdrive|4motion|awd|4x4|4wd|all4|allrad|q4)\b/.test(t) ? "4x4" : null
}

export function classifyGearbox(text: string): Classification["cambio"] {
  const t = norm(text)
  if (/\b(automatic[oa]?|automatik|aut|auto|dsg|s ?tronic|steptronic|tiptronic|[0-9]g ?tronic|dct|edc|eat\d?|cvt|pdk|powershift|geartronic)\b/.test(t)) return "automatico"
  if (/\b(manual|schaltgetriebe|6v|5v)\b/.test(t)) return "manual"
  return null
}

/**
 * Cambio que da el portal, en los dos valores que se comparan: «automatico» o «manual».
 * Wallapop: «Automático», «Semiautomático» (así llama a los DSG / doble embrague) o, en inglés, «Automatic», «Semi-automatic».
 * AutoScout24: «automatic» / «manual». También DSG, S tronic, PDK, tiptronic, Automatik… null = no se sabe.
 */
export function normalizeGearbox(value: string | null | undefined): Classification["cambio"] {
  if (!value) return null
  const t = norm(String(value)).replace(/\bsemi ?/g, "semi")
  if (/\b(semiautomatic[oa]?|semiautomatik|automatic[oa]?|automatik|automat|auto|dsg|s ?tronic|tiptronic|steptronic|pdk|dct|cvt|edc)\b/.test(t)) return "automatico"
  if (/\b(manual|schaltgetriebe|handschaltung|mecanico)\b/.test(t)) return "manual"
  return null
}

// --- Anuncios que distorsionan el precio (título y descripción) ---------------------------------------------------------

const RHD = /\b(volante a la derecha|conduccion (a|por) la derecha|rhd|right hand drive|importad[oa] (de|desde) (uk|inglaterra|reino unido|gran bretana)|reino unido|matricula (inglesa|britanica)|matriculado en (uk|inglaterra|reino unido))\b/
const MODIFIED = /\b(roscadas?|suspension roscada|coilovers?|reprogramad[oa]|reprogramacion|repro|stage ?[123]|etapa ?[123]|chip(eado)?|centralita modificada|dow?npipes?|decat|sin catalizador|escape (completo )?(remus|milltek|akrapovic|scorpion|supersprint|capristo|armytrix|bastuck|eisenmann|ragazzon|magnaflow|cobra))\b/
/**
 * No es esa versión: imitaciones («réplica», «look R», «kit RS», «estética AMG») y los que presumen de llevar el motor de otra
 * («equipa el mismo motor que el R»). Sobre el texto normalizado (sin acentos ni guiones)
 */
const IMITATION = /\b(replica|imitacion|look|kit|estetica|aspecto|estilo|paquete estetico) (de |del |tipo )?(r|rs ?\d?|gti|gtd|gte|amg|m ?\d?|cupra|st|type r|clubsport|competition|s ?\d)\b|\b(equipa|lleva|monta) (el |un )?mismo motor\b|\bmismo motor (que|del|de)\b|\breplica\b/
/** Escapes de posventa (aunque no diga «escape») */
const EXHAUST_BRANDS = /\b(remus|milltek|akrapovic|scorpion exhaust|supersprint|capristo|armytrix|bastuck|eisenmann|ragazzon|magnaflow)\b/
/** «chip» que no es de potencia */
const CHIP_OK = /\b(chip (de |en )?(las? )?llaves?|llaves? (con )?chip)\b/
/** Escape Akrapovic que monta la marca de fábrica (Golf R Performance, BMW M Performance…): no es una modificación */
const FACTORY_EXHAUST = /\b(akrapovic|escape) (de serie|de fabrica|original|oficial)\b|\b(de serie|de fabrica|original de fabrica|opcional de fabrica)\b.{0,30}\bakrapovic\b|\bperformance pack\b.{0,30}\bakrapovic\b/

/**
 * Por qué un anuncio distorsiona el precio y no sirve de comparable (null = sirve): no es esa versión (imitación), volante a la derecha / importado del
 * Reino Unido, o coche modificado (suspensión roscada, reprogramación, stage 1/2, chip, downpipe, escape de posventa).
 * El motivo cita la palabra encontrada para poder revisarlo.
 */
export function distortionReason(...texts: (string | null | undefined)[]): string | null {
  const t = norm(texts.filter(Boolean).join(" \n "))
  const rhd = RHD.exec(t)
  if (rhd) return `volante a la derecha / importado de Reino Unido («${rhd[1]}»)`
  // «no es una réplica», «nada de look R»: lo niega, no cuenta
  const imit = IMITATION.exec(t.replace(/\b(no (es|son) (una |un )?|nada de |ni )(replica|imitacion|look|kit)\b/g, " "))
  if (imit) return `no es esa versión («${imit[0].trim()}»)`
  const mod = MODIFIED.exec(t)
  if (mod && !(/^chip/.test(mod[1]) && CHIP_OK.test(t)) && !(/akrapovic/.test(mod[1]) && FACTORY_EXHAUST.test(t))) return `coche modificado («${mod[1]}»)`
  const ex = EXHAUST_BRANDS.exec(t)
  if (ex && !(ex[1] === "akrapovic" && FACTORY_EXHAUST.test(t))) return `coche modificado (escape «${ex[1]}»)`
  return null
}

/** CV del texto: «194 CV», «190 PS», «143 kW» → CV */
export function classifyPower(text: string): number | null {
  const t = text.toLowerCase()
  const cv = /(\d{2,3})\s*(cv|ps|hp|caballos)\b/.exec(t)
  if (cv) return Number(cv[1])
  const kw = /(\d{2,3})\s*kw\b/.exec(t)
  return kw ? Math.round(Number(kw[1]) * 1.35962) : null
}

const DAMAGED = /\b(para reparar|necesita reparacion|caja de cambios rota|cambio roto|junta de culata|accidentad[oa]|siniestrad[oa]|siniestro total|para piezas|despiece|averiad[oa]|motor (roto|gripado|averiado)|no arranca|danado|daños|golpe fuerte|inundad[oa]|unfall|unfallwagen|motorschaden|defekt)\b/
const RENTING = /\b(renting|leasing|cuota mensual|al mes sin entrada|\/mes|€ ?\/ ?mes|alquiler)\b/

export function classifyText(text: string): Classification {
  const carroceria = classifyBody(text)
  const acabado = classifyTrim(text)
  const t = norm(text)
  return {
    carroceria, acabado,
    traccion: classifyDrive(text),
    cambio: classifyGearbox(text),
    cv: classifyPower(text),
    accidentado: DAMAGED.test(t),
    renting: RENTING.test(` ${text.toLowerCase()} `),
    seguridad: carroceria && acabado ? "alta" : carroceria || acabado ? "media" : "baja",
    fuente: "reglas",
  }
}

/** Une la clasificación de reglas con la de la IA: la IA rellena lo que faltaba, nunca contradice una regla clara */
export function mergeClassification(rules: Classification, ai: Partial<Classification> | null, fuente: "haiku" | "sonnet"): Classification {
  if (!ai) return rules
  const carroceria = rules.carroceria ?? (ai.carroceria && (BODY_TYPES as readonly string[]).includes(ai.carroceria) ? ai.carroceria : null)
  const acabado = rules.acabado ?? (typeof ai.acabado === "string" && ai.acabado.trim() ? normalizeAiTrim(ai.acabado) : null)
  return {
    ...rules,
    carroceria, acabado,
    traccion: rules.traccion ?? ai.traccion ?? null,
    cambio: rules.cambio ?? ai.cambio ?? null,
    accidentado: rules.accidentado || !!ai.accidentado,
    seguridad: (ai.seguridad as Classification["seguridad"]) ?? rules.seguridad,
    fuente,
  }
}

/** La IA devuelve el acabado con sus palabras: se pasa por las mismas reglas para que coincida con los demás */
export function normalizeAiTrim(raw: string): string | null {
  const t = raw.trim()
  if (/^(ninguno|ninguna|base|sin acabado|standard|estandar|estándar|normal)$/i.test(t)) return "base"
  if (/^(desconocido|no se sabe|n\/a|null|unknown)$/i.test(t)) return null
  return classifyTrim(t) ?? t
}

// --- Mismo modelo -----------------------------------------------------------------------------------------------------------

/**
 * ¿El anuncio es del mismo modelo? Evita mezclar un Clase C con un CLA o un Clase E (la búsqueda de Wallapop devuelve de todo).
 * Mercedes: clase + cilindrada («C 220», «Clase C … 220»). Resto: las palabras del modelo sin la carrocería («q3», «golf», «serie 3»).
 */
/**
 * Variante Mercedes-AMG del coche: «Mercedes-AMG A 35 4MATIC» → { clase: "a", num: "35" }. Si la versión no dice la clase
 * («Mercedes-AMG 35 4MATIC+»), se toma del modelo («Clase A»). null = no es un Mercedes-AMG.
 */
export function amgVariant(marca: string, modelo: string, version: string | null): { clase: string; num: string } | null {
  if (!/mercedes|amg/i.test(`${marca} ${modelo}`)) return null
  const v = norm(`${modelo} ${version ?? ""}`)
  if (!/\bamg\b/.test(v)) return null
  const m = new RegExp(`\\b(${AMG_CLASSES}) ?(${AMG_NUMS})\\b`).exec(v)
  if (m) return { clase: m[1], num: m[2] }
  const n = new RegExp(`\\bamg (${AMG_NUMS})\\b`).exec(v)
  const cls = new RegExp(`\\bclase (${AMG_CLASSES})\\b`).exec(norm(modelo))
  return n && cls ? { clase: cls[1], num: n[1] } : null
}

export function modelMatcher(marca: string, modelo: string, version: string | null): (text: string) => boolean {
  // Mercedes-AMG: «A35», «A 35», «Clase A … AMG 35» (pero no un CLA 35 ni un A 200)
  const amg = amgVariant(marca, modelo, version)
  if (amg) {
    const direct = new RegExp(`\\b${amg.clase} ?${amg.num}\\b`)
    const byClass = new RegExp(`\\b(clase ${amg.clase}|${amg.clase} klasse)\\b`)
    const byNum = new RegExp(`\\b${amg.num}\\b`)
    return (text: string) => { const t = norm(text); return direct.test(t) || (byClass.test(t) && byNum.test(t)) }
  }
  const v = norm(`${modelo} ${version ?? ""}`)
  const merc = /\b([a-z]{1,3}) ?(\d{3})\b/.exec(v)
  if (/mercedes/i.test(marca) && merc) {
    const [, cls, num] = merc
    const direct = new RegExp(`\\b${cls} ?${num}\\b`)
    const byClass = new RegExp(`\\b(clase ${cls}|${cls} klasse)\\b`)
    const byNum = new RegExp(`\\b${num}d?\\b`)
    return (text: string) => { const t = norm(text); return direct.test(t) || (byClass.test(t) && byNum.test(t)) }
  }
  const core = norm(modelo)
    .replace(/\b(sportback|coupe|estate|avant|touring|variant|cabrio|cabriolet|gran|shooting|brake|sw|st)\b/g, " ")
    .trim().split(/\s+/).filter(w => w && w !== "clase")
  if (!core.length) return () => true
  const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const serie = core[0] === "serie" && core[1] ? new RegExp(`\\b(serie ${escape(core[1])}|${escape(core[1])}er|${escape(core[1])}\\d{2}[dixe]?)\\b`) : null
  return (text: string) => {
    const t = norm(text)
    if (serie) return serie.test(t)
    return core.every(w => new RegExp(`\\b${escape(w)}(r|s|rs|gti|gtd|gte)?\\b`).test(t))
  }
}

// --- Combustible ------------------------------------------------------------------------------------------------------------

export type Fuel = "diesel" | "gasolina" | "hibrido" | "electrico"

/** Combustible a partir de un dato del portal («Diésel», «Gasoline»…) o del texto de la versión (TDI, CDI, 220 d, TFSI…) */
export function classifyFuel(...texts: (string | null | undefined)[]): Fuel | null {
  const t = norm(texts.filter(Boolean).join(" "))
  if (/\b(electric[oa]?|electrico|elektro|ev|bev)\b/.test(t) && !/\b(hibrid|hybrid|gasolina|diesel)/.test(t)) return "electrico"
  if (/\b(plug ?in|phev|hibrid[oa]|hybrid|e hybrid|tfsi ?e|gte|[0-9]{3} ?e|xe|mhev|mild)\b/.test(t) && !/\bmild\b/.test(t)) return "hibrido"
  if (/\b(diesel|tdi|cdi|hdi|bluehdi|dci|crdi|tdci|multijet|jtd|d ?4matic|[0-9]{3} ?d|[0-9]{3}d|[0-9]{2}d|bluetec|blue ?motion tdi)\b/.test(t)) return "diesel"
  if (/\b(gasolina|gasoline|petrol|benzin|tfsi|tsi|tce|ecoboost|puretech|mpi|gti|[0-9]{3} ?i|[0-9]{3}i)\b/.test(t)) return "gasolina"
  return null
}

/**
 * Combustible de un anuncio: primero el texto (C 220 d = diésel, C 300 e = híbrido enchufable) y, si no dice nada, el dato
 * del portal. Wallapop llama «Hybrid» a los diésel/gasolina microhíbridos (48 V): eso se marca aparte como mhev.
 */
export function listingFuel(portal: string | null | undefined, ...texts: (string | null | undefined)[]): { combustible: Fuel | null; mhev: boolean } {
  const fromText = classifyFuel(...texts)
  const fromPortal = classifyFuel(portal)
  const t = norm(texts.filter(Boolean).join(" "))
  const mhevText = /\b(mild|mhev|eq boost|48 ?v)\b/.test(t)
  if (fromText === "diesel" || fromText === "gasolina") return { combustible: fromText, mhev: mhevText || fromPortal === "hibrido" }
  return { combustible: fromText ?? fromPortal, mhev: mhevText }
}

/** ¿El coche es microhíbrido? (por su versión) */
export const isMhev = (version: string | null | undefined) => /\b(mild|mhev|eq boost|48 ?v)\b/.test(norm(version ?? ""))
