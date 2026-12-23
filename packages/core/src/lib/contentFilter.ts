// Smart content filter: decides which playlist groups (and items) to keep based on the
// languages and regions the user wants, by reading the tags IPTV providers put in names:
//   "|EN| ENGLISH SERIES"  → language English
//   "US| ESPN+ PPV"        → region USA (English implied)
//   "CA| FRENCH"           → region Canada, language French (the word wins)
//   "|QC| SERIES"          → Quebec: Canada, French
//   "SWEDEN SOCCER PPV"    → region Sweden
//   "NETFLIX MOVIES"       → no tag ("unlabeled"), handled by its own switch
// It runs inside the import worker, so skipped items never touch the database.

export interface FilterPrefs {
  enabled: boolean
  /** ISO 639-1 language codes to keep, e.g. ['en'] */
  langs: string[]
  /** Region codes to keep, e.g. ['CA', 'US']. Empty = any region with a wanted language. */
  regions: string[]
  /** Keep groups with no language/region tag (Netflix, 24/7, sports events…) */
  unlabeled: boolean
  adult: boolean
  /** Old-style keyword rules (case-insensitive, matched anywhere in the group name) */
  includeWords: string[]
  excludeWords: string[]
  /** Per-group decisions made by hand in the group manager: name → keep? */
  overrides: Record<string, boolean>
}

export interface GroupInfo {
  langs: string[]
  regions: string[]
  /** Languages explicitly stated (tag or word), vs. implied by the country */
  explicitLang: boolean
  tagged: boolean
  multi: boolean
  adult: boolean
  /** Short human label, e.g. "Canada · French" */
  label: string
}

interface Code {
  langs?: string[]
  regions?: string[]
  explicit?: boolean
  multi?: boolean
  adult?: boolean
  neutral?: boolean
}

// Language-only tags (explicit language, no country)
const L = (l: string): Code => ({ langs: [l], explicit: true })
// Country tags (language implied)
const C = (r: string, langs: string[]): Code => ({ regions: [r], langs })

const CODES: Record<string, Code> = {
  EN: L('en'),
  ENG: L('en'),
  FR: { langs: ['fr'], regions: ['FR'], explicit: true },
  FRE: L('fr'),
  DE: { langs: ['de'], regions: ['DE'], explicit: true },
  GER: L('de'),
  ES: { langs: ['es'], regions: ['ES'], explicit: true },
  SPA: L('es'),
  IT: { langs: ['it'], regions: ['IT'], explicit: true },
  PT: { langs: ['pt'], regions: ['PT'], explicit: true },
  NL: { langs: ['nl'], regions: ['NL'], explicit: true },
  PL: { langs: ['pl'], regions: ['PL'], explicit: true },
  GR: { langs: ['el'], regions: ['GR'], explicit: true },
  RU: { langs: ['ru'], regions: ['RU'], explicit: true },
  TR: { langs: ['tr'], regions: ['TR'], explicit: true },
  AR: L('ar'),
  ARA: L('ar'),
  HE: L('he'),
  SE: { langs: ['sv'], regions: ['SE'], explicit: true },
  SV: L('sv'),
  DK: { langs: ['da'], regions: ['DK'], explicit: true },
  NO: { langs: ['no'], regions: ['NO'], explicit: true },
  FI: { langs: ['fi'], regions: ['FI'], explicit: true },
  QC: { langs: ['fr'], regions: ['CA'], explicit: true },
  QFR: { langs: ['fr'], regions: ['CA'], explicit: true },
  US: C('US', ['en']),
  USA: C('US', ['en']),
  CA: C('CA', ['en', 'fr']),
  CAN: C('CA', ['en', 'fr']),
  UK: C('GB', ['en']),
  GB: C('GB', ['en']),
  IE: C('IE', ['en']),
  IR: C('IE', ['en']),
  AU: C('AU', ['en']),
  NZ: C('NZ', ['en']),
  NA: { regions: ['US', 'CA'], langs: ['en'] },
  IN: { langs: ['hi'], regions: ['IN'] },
  PK: { langs: ['ur'], regions: ['PK'] },
  BAN: { langs: ['bn'], regions: ['BD'] },
  BR: C('BR', ['pt']),
  LA: { langs: ['es'], regions: ['LATAM'], explicit: true },
  LAT: { langs: ['es'], regions: ['LATAM'], explicit: true },
  MX: C('MX', ['es']),
  AT: C('AT', ['de']),
  CH: C('CH', ['de', 'fr', 'it']),
  BE: C('BE', ['nl', 'fr']),
  IS: C('IL', ['he']),
  ISR: C('IL', ['he']),
  EXYU: { langs: ['sh'], regions: ['BALKAN'] },
  RS: C('RS', ['sh']),
  HR: C('HR', ['sh']),
  BH: C('BA', ['sh']),
  CG: C('ME', ['sh']),
  MK: C('MK', ['mk']),
  AL: C('AL', ['sq']),
  RO: C('RO', ['ro']),
  HU: C('HU', ['hu']),
  CZ: C('CZ', ['cs']),
  SK: C('SK', ['sk']),
  BG: C('BG', ['bg']),
  UA: C('UA', ['uk']),
  IRN: C('IR', ['fa']),
  AF: C('AF', ['fa']),
  CRB: C('CARIB', ['en', 'fr', 'es']),
  AFR: { regions: ['AFRICA'], langs: [] },
  ASIA: { regions: ['ASIA'], langs: [] },
  SCA: { regions: ['NORDIC'], langs: [], multi: true },
  MULTI: { multi: true },
  MU: { neutral: true },
  SPT: { neutral: true },
  WC: { neutral: true },
  EU: { regions: ['EUROPE'], langs: [] },
  CY: C('CY', ['el']),
  SL: C('SI', ['sl']),
  SI: C('SI', ['sl']),
  MT: C('MT', ['mt']),
  AM: C('AM', ['hy']),
  AFG: C('AF', ['fa']),
  NP: C('NP', ['ne']),
  KU: C('KURD', ['ku']),
  SO: C('SO', ['so']),
  '18': { adult: true },
  XXX: { adult: true },
}

// Words in group names
const LANG_WORDS: [RegExp, string][] = [
  [/\b(english|eng)\b/, 'en'],
  [/\b(french|francais|français|fran[cç]ais)\b/, 'fr'],
  [/\b(spanish|espanol|español|castellano|latino|latin|univision|unimas|telemundo|vix\+?|deportes)\b/, 'es'],
  [/\b(german|deutsch)\b/, 'de'],
  [/\b(italian|italiano)\b/, 'it'],
  [/\b(portuguese|portugues|português)\b/, 'pt'],
  [/\b(arabic|arab)\b/, 'ar'],
  [/\b(turkish|turk)\b/, 'tr'],
  [/\b(hindi|bollywood)\b/, 'hi'],
  [/\b(tamil)\b/, 'ta'],
  [/\b(telugu|telegu)\b/, 'te'],
  [/\b(malayalam)\b/, 'ml'],
  [/\b(kannada)\b/, 'kn'],
  [/\b(marathi)\b/, 'mr'],
  [/\b(punjabi)\b/, 'pa'],
  [/\b(bengali|bangla|bangal)\b/, 'bn'],
  [/\b(gujarati)\b/, 'gu'],
  [/\b(urdu)\b/, 'ur'],
  [/\b(polish|polskie)\b/, 'pl'],
  [/\b(russian)\b/, 'ru'],
  [/\b(hebrew)\b/, 'he'],
  [/\b(greek)\b/, 'el'],
  [/\b(swedish|svensk)\b/, 'sv'],
  [/\b(danish|danske)\b/, 'da'],
  [/\b(norwegian|norsk)\b/, 'no'],
  [/\b(finnish)\b/, 'fi'],
  [/\b(dutch|nederlands)\b/, 'nl'],
  [/\b(korean)\b/, 'ko'],
  [/\b(japanese)\b/, 'ja'],
  [/\b(chinese|mandarin|cantonese)\b/, 'zh'],
  [/\b(sinhala)\b/, 'si'],
  [/\b(farsi|persian)\b/, 'fa'],
  [/\b(somali)\b/, 'so'],
  [/\b(filipino|tagalog|pinoy)\b/, 'tl'],
]
const REGION_WORDS: [RegExp, string, string[]][] = [
  [/\b(sweden|sverige)\b/, 'SE', ['sv']],
  [/\b(denmark|danmark)\b/, 'DK', ['da']],
  [/\b(norway|norge)\b/, 'NO', ['no']],
  [/\b(finland|suomi)\b/, 'FI', ['fi']],
  [/\b(iceland)\b/, 'IS', ['is']],
  [/\b(canada|canadian)\b/, 'CA', ['en', 'fr']],
  [/\b(usa|united states|america)\b/, 'US', ['en']],
  [/\b(united kingdom|britain|british)\b/, 'GB', ['en']],
  [/\b(australia)\b/, 'AU', ['en']],
  [/\b(ireland|irish)\b/, 'IE', ['en']],
  [/\b(germany)\b/, 'DE', ['de']],
  [/\b(france)\b/, 'FR', ['fr']],
  [/\b(spain|espana|españa)\b/, 'ES', ['es']],
  [/\b(mexico)\b/, 'MX', ['es']],
  [/\b(italy|italia)\b/, 'IT', ['it']],
  [/\b(portugal)\b/, 'PT', ['pt']],
  [/\b(brazil|brasil)\b/, 'BR', ['pt']],
  [/\b(greece)\b/, 'GR', ['el']],
  [/\b(poland)\b/, 'PL', ['pl']],
  [/\b(india|indian)\b/, 'IN', ['hi']],
  [/\b(pakistan|pakistani)\b/, 'PK', ['ur']],
  [/\b(turkey)\b/, 'TR', ['tr']],
  [/\b(israel)\b/, 'IL', ['he']],
  [/\b(netherlands|holland)\b/, 'NL', ['nl']],
  [/\b(belgium)\b/, 'BE', ['nl', 'fr']],
  [/\b(africa|african)\b/, 'AFRICA', []],
  [/\b(asia|asian)\b/, 'ASIA', []],
  [/\b(arab|arabic)\b/, 'ARAB', ['ar']],
  [/\b(caribbean|haiti|jamaica)\b/, 'CARIB', ['en']],
]
/**
 * A category for adults, going by its name, in the languages providers write them in ("ADULTES", "+18", "Erotik").
 * Everything that hides or refuses such a category asks this one, so that what isn't listed doesn't play either.
 */
export const ADULT = /\b(adult|xxx|18 ?\+|porn|eroti)|[eé]rotique|\+ ?18\b/i

const TAG_RE = /^\s*(?:\|\s*([A-Z0-9]{2,5})\s*\||\[([A-Z0-9]{2,5})\]|([A-Z0-9]{2,5})\s*(?:\||:|\s-\s))/

/** Reads the language/region tags out of a group name. */
export function analyzeGroup (name: string): GroupInfo {
  const m = TAG_RE.exec(name)
  const code = m ? (m[1] || m[2] || m[3]).toUpperCase() : ''
  // A tag we don't know (e.g. "XY|") is still a country/region tag, not "untagged"
  const c: Code | undefined = code
    ? (CODES[code] ?? (/^[A-Z]{2,4}$/.test(code) && !/^\d/.test(code) ? { regions: [code], langs: [] } : undefined))
    : undefined
  const lower = name.toLowerCase()
  let langs = [...(c?.langs ?? [])]
  let explicitLang = !!c?.explicit
  const regions = new Set(c?.regions ?? [])
  for (const [re, l] of LANG_WORDS) {
    if (re.test(lower)) {
      if (!explicitLang) langs = []
      langs.push(l)
      explicitLang = true
    }
  }
  // With an explicit language tag ("|EN| ASIAN SERIES"), country words describe the content, not the channel
  if (!c?.explicit) {
    for (const [re, r, implied] of REGION_WORDS) {
      if (re.test(lower)) { regions.add(r); if (!langs.length) langs.push(...implied) }
    }
  }
  langs = [...new Set(langs)]
  const adult = !!c?.adult || ADULT.test(lower)
  const multi = !!c?.multi
  const tagged = !!c && !c.neutral && !c.multi && !c.adult || regions.size > 0 || explicitLang
  const parts: string[] = []
  if (regions.size) parts.push([...regions].map(regionName).join('/'))
  if (langs.length) parts.push(langs.map(langName).join('/'))
  if (multi) parts.push('Multi-language')
  if (adult) parts.push('Adult')
  return { langs, regions: [...regions], explicitLang, tagged, multi, adult, label: parts.join(' · ') || 'No tag' }
}

/** Should this group be kept? */
export function keepGroup (name: string, info: GroupInfo, p: FilterPrefs): boolean {
  if (name in p.overrides) return p.overrides[name]
  if (!p.enabled) return true
  const lower = name.toLowerCase()
  if (p.excludeWords.some((w) => w && lower.includes(w.toLowerCase()))) return false
  if (p.includeWords.some((w) => w && lower.includes(w.toLowerCase()))) return true
  if (info.adult) return p.adult
  if (!info.tagged) return p.unlabeled
  const langOk = !p.langs.length || info.langs.some((l) => p.langs.includes(l))
  const regionOk = !p.regions.length || !info.regions.length || info.regions.some((r) => p.regions.includes(r))
  if (info.explicitLang) return langOk && regionOk
  // Country tag only (language implied): the country decides when regions are chosen
  if (info.regions.length && p.regions.length) return info.regions.some((r) => p.regions.includes(r))
  return langOk
}

/**
 * Item-level check for mixed groups: titles like "DE - Show S01 E01" or "QFR - Film" carry their
 * own language tag. Items tagged with an unwanted language are dropped.
 */
export function keepTitle (title: string, p: FilterPrefs): boolean {
  if (!p.enabled || !p.langs.length) return true
  const m = /^\s*\|?([A-Z]{2,4})\s*(?:\||-|:)\s/.exec(title)
  if (!m) return true
  const c = CODES[m[1]]
  if (!c || !c.explicit || !c.langs?.length) return true
  return c.langs.some((l) => p.langs.includes(l))
}

const LANG_NAMES: Record<string, string> = {
  en: 'English',
  fr: 'French',
  es: 'Spanish',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese',
  ar: 'Arabic',
  tr: 'Turkish',
  hi: 'Hindi',
  ta: 'Tamil',
  te: 'Telugu',
  ml: 'Malayalam',
  kn: 'Kannada',
  mr: 'Marathi',
  pa: 'Punjabi',
  bn: 'Bengali',
  gu: 'Gujarati',
  ur: 'Urdu',
  pl: 'Polish',
  ru: 'Russian',
  he: 'Hebrew',
  el: 'Greek',
  sv: 'Swedish',
  da: 'Danish',
  no: 'Norwegian',
  fi: 'Finnish',
  nl: 'Dutch',
  ko: 'Korean',
  ja: 'Japanese',
  zh: 'Chinese',
  si: 'Sinhala',
  fa: 'Persian',
  so: 'Somali',
  tl: 'Filipino',
  sh: 'Ex-Yu (Serbian/Croatian/Bosnian)',
  mk: 'Macedonian',
  sq: 'Albanian',
  ro: 'Romanian',
  hu: 'Hungarian',
  cs: 'Czech',
  sk: 'Slovak',
  bg: 'Bulgarian',
  uk: 'Ukrainian',
  is: 'Icelandic',
  sl: 'Slovenian',
  mt: 'Maltese',
  hy: 'Armenian',
  ne: 'Nepali',
  ku: 'Kurdish',
}
const REGION_NAMES: Record<string, string> = {
  CA: 'Canada',
  US: 'USA',
  GB: 'UK',
  IE: 'Ireland',
  AU: 'Australia',
  NZ: 'New Zealand',
  FR: 'France',
  DE: 'Germany',
  ES: 'Spain',
  IT: 'Italy',
  PT: 'Portugal',
  NL: 'Netherlands',
  BE: 'Belgium',
  PL: 'Poland',
  GR: 'Greece',
  RU: 'Russia',
  TR: 'Turkey',
  SE: 'Sweden',
  DK: 'Denmark',
  NO: 'Norway',
  FI: 'Finland',
  IS: 'Iceland',
  IN: 'India',
  PK: 'Pakistan',
  BD: 'Bangladesh',
  BR: 'Brazil',
  MX: 'Mexico',
  LATAM: 'Latin America',
  AT: 'Austria',
  CH: 'Switzerland',
  IL: 'Israel',
  BALKAN: 'Balkans',
  RS: 'Serbia',
  HR: 'Croatia',
  BA: 'Bosnia',
  ME: 'Montenegro',
  MK: 'North Macedonia',
  CARIB: 'Caribbean',
  AFRICA: 'Africa',
  ASIA: 'Asia',
  NORDIC: 'Nordic',
  ARAB: 'Arabic world',
  IR: 'Iran',
  AF: 'Afghanistan',
  EUROPE: 'Europe',
  CY: 'Cyprus',
  SI: 'Slovenia',
  MT: 'Malta',
  AM: 'Armenia',
  NP: 'Nepal',
  KURD: 'Kurdistan',
  SO: 'Somalia',
}
export const langName = (l: string) => LANG_NAMES[l] ?? l.toUpperCase()
export const regionName = (r: string) => REGION_NAMES[r] ?? r

export const COMMON_LANGS = [
  'en', 'fr', 'es', 'de', 'it', 'pt', 'ar', 'hi', 'tr', 'pl', 'nl', 'el', 'sv', 'da', 'no', 'fi', 'he', 'ru',
  'ur', 'ta', 'sh',
]
export const COMMON_REGIONS = [
  'CA', 'US', 'GB', 'IE', 'AU', 'NZ', 'FR', 'DE', 'ES', 'IT', 'PT', 'NL', 'BE', 'SE', 'DK', 'NO', 'FI', 'PL',
  'GR', 'TR', 'IN', 'PK', 'BR', 'LATAM', 'MX', 'BALKAN', 'IL', 'ARAB', 'CARIB', 'AFRICA', 'ASIA',
]

/** Sensible starting point from the browser's language (e.g. en-CA → English, Canada + USA). */
export function defaultPrefs (): FilterPrefs {
  const nav = (typeof navigator !== 'undefined' ? navigator.language : 'en-US') || 'en-US'
  const [lang, region = ''] = nav.split('-')
  const regions = region.toUpperCase() === 'CA' || region.toUpperCase() === 'US' ? ['CA', 'US']
    : region ? [region.toUpperCase()]
    : []
  return {
    enabled: true,
    langs: [lang.toLowerCase()],
    regions,
    unlabeled: true,
    adult: false,
    includeWords: [],
    excludeWords: [],
    overrides: {},
  }
}

/** Provider "header" entries like "##### ENGLISH #####" or "===== SPORTS =====" aren't real channels. */
export const isSeparator = (title: string) =>
  /^\s*([#=*~_\-●★♦]{3,}|[•|]{2,}).*?\1?\s*$/.test(title) && /^[\s#=*~_\-●★♦•|]{3}/.test(title)
