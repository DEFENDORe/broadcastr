// The tag a provider puts in front of a film's or a show's name: "EN - ", "|EN|", "DE: ", "NF - ", "SC-4K - ". Only
// codes that are known count, set apart by their mark and a space: titles begin with capitals and a dash too
// ("NCIS - Los Angeles", "PT-109", "De-Lovely"), and cut short they were shown and looked up as something else.

import { SIGN, flagOf, plainMarks } from './marks'

const KNOWN = new Set((
  // Countries
  'AE AF AL AR AT AU AZ BA BD BE BG BH BO BR BY CA CH CL CN CO CR CY CZ DE DK DO DZ EC EE EG ES FI FR GB GE GH GR HK '
  + 'HR HU ID IE IL IN IQ IR IS IT JO JP KE KR KU KW KZ LB LK LT LU LV LY MA MK MT MX MY NG NL NO NP NZ OM PE PH PK PL '
  + 'PR PT PY QA RO RS RU SA SE SG SI SK SV SY TH TN TR TW UA UK US UY UZ VE VN YE ZA USA CAN AUS SWE NOR DEN FIN AFR '
  + 'ASIA EU INT MEX ARG COL BRA IND PAK IRN IRQ EGY MAR ISR BAN QC NA LA CG '
  // Languages
  + 'EN ENG ENGLISH FRE FRA FRENCH SPA ESP GER DEU ITA POR NED DUT TUR AA ARA ARAB RUS UKR POL CZE CES SVK SLO CRO SRB '
  + 'SCR EXYU EX-YU ALB BUL ROM ROU RUM HUN GRE HE HEB PER HI HIN TA TAM TE TEL MAL KAN PUN BEN URD KUR JAP JPN KOR '
  + 'CHI CHN VIE THA DAN ISL LIT LAV SC LAT LATAM QFR VF VFF VFQ VO VOST VOSTFR MULTI MULT MUL SUB SUBS DUB '
  + 'GERMAN DEUTSCH SPANISH ESPAÑOL ITALIAN TURKISH ARABIC HINDI TAMIL TELUGU RUSSIAN POLISH LATINO CASTELLANO '
  + 'TRUEFRENCH VFI VO VOSE LEG LEGENDADO DUAL '
  // How good the picture is, and what it was made from
  + '3D 4K 8K UHD FHD HD SD HQ LQ HDR HEVC CAM HDCAM HDTS TS VOD 2160P 1080P 720P '
  // Who shows it
  + 'NF NETFLIX AMZ AMZN AMAZON PRIME HBO HBOM MAX DSNP DISNEY DISNEY+ D+ APPLETV APPLETV+ ATV ATVP APTV A+ HULU '
  + 'PMTP P+ PCOK STZ SHWT CRAV OSN SHAH BBC ITV AMC CBS NBC KIDS PARAMOUNT+ PEACOCK CRUNCHYROLL '
  + 'VIAPLAY'
).split(' '))
/** Those that are said in any way of writing. The rest are only tags in capitals: "Hi - ", "Max - " begin titles */
const SPELT = new Set(('ENG ENGLISH FRE FRENCH SPA GER ITA POR USA LATAM LAT VOSTFR MULTI UHD FHD VOD NETFLIX AMZN AMAZON '
  + 'GERMAN DEUTSCH SPANISH ESPAÑOL ITALIAN TURKISH ARABIC HINDI LATINO CASTELLANO TRUEFRENCH LEGENDADO 2160P 1080P '
  + '720P PARAMOUNT+ CRUNCHYROLL HBO DSNP DISNEY DISNEY+ APPLETV APPLETV+ ATVP HULU').split(' '))

/** "|EN| ", "[US] ", "(4K) - ": with a mark on both sides it is a tag however it is written */
const WITHIN = /^\s*[|[(]\s*([^|\])[(]{1,12}?)\s*[|\])]\s*[-–:|]?\s*/
/** "EN - ", "DE: ", "EN- ", "4K | ", "EN|": the space tells it from a word with a dash in it */
const BEFORE = /^\s*([\p{L}\p{N}+/ -]{1,12}?)(?:\s*[-:]\s+|\s*\|\s*|\s*[★✦•●❖»▶]\s*)/u
/** Only tags before a bar: "VIP - …" and "New: …" may be titles */
const BARRED = /^(?:vip|new|top|vod|premium|movies?|films?|series)$/i
/** What decorates a title: "★ The Film" */
const DECOR = new RegExp(`^(?:\\s|${SIGN})+`, 'u')
/** "EN:The Film": without the space only in capitals, as a clock and "Re:Zero" have a colon as well */
const TIGHT = /^\s*([A-Z]{2,4}):(?=\p{L})/u
/** Words of a title in the first place: "IT: Chapter Two", "IT - Welcome to Derry", "NO: …" */
const WORDS = /^(?:it|no)$/i
const OF_IT = /^(?:welcome to derry|chapter (?:one|two|1|2))\b/i

function isTag (said: string, anyCase: boolean): boolean {
  const word = said.replace(/^(apple|disney) ?(tv|\+)/i, '$1$2').toUpperCase()
  const asWritten = anyCase || said === said.toUpperCase() || said === said.toLowerCase()
  if (KNOWN.has(word)) return asWritten || SPELT.has(word)
  // ("SC-4K", "SD/CAM", "EN-TOP": two in one. "PT-109" is a boat.)
  const two = /^([^-/]+)[-/]([^-/]+)$/.exec(word)
  // ("NL SUB", "AR SUBS")
  if (/^[A-Z]{2,3} (?:SUBS?|DUB|MULTI|4K|UHD|FHD|HD)$/.test(said)) return KNOWN.has(word.split(' ')[0])
  return !!two && asWritten && KNOWN.has(two[1]) && (KNOWN.has(two[2]) || /^[A-Z][A-Z0-9]{0,3}$/.test(two[2]))
}

/** Most names have none, which is seen at a glance: lists run to 100,000 of them */
const MAY_HAVE = /^(?:\s*[|[(]|.{0,17}?[-:|]|\s*[^\x00-\u024f]|.{1,12}?[★✦•●❖»▶])/

function next (raw: string): number {
  const flag = flagOf(raw)
  if (flag) return flag.length
  const name = plainMarks(raw)
  if (!MAY_HAVE.test(name)) return 0
  const decor = DECOR.exec(name)
  if (decor?.[0].trim()) return decor[0].length
  const within = WITHIN.exec(name)
  if (within) return isTag(within[1], true) ? within[0].length : 0
  const m = BEFORE.exec(name) ?? TIGHT.exec(name)
  if (m && m[0].includes('|') && BARRED.test(m[1])) return m[0].length
  if (!m || !isTag(m[1], false)) return 0
  if (WORDS.test(m[1]) && !m[0].includes('|')) {
    if (m[0].includes(':') || OF_IT.test(name.slice(m[0].length))) return 0
  }
  return m[0].length
}

/** Is there a title in this, apart from the year it was made? */
const saysSomething = (s: string) => /[\p{L}\p{N}]/u.test(s.replace(/[([]\s*(?:19|20)\d{2}\s*[)\]]/g, ''))

/** The words of a tag, a flag as its country's letters: "🇫🇷 4K - " → "FR", "4K" */
export const tagWords = (lead: string) => {
  const flag = flagOf(lead)
  const said = (flag ? `${flag.country} ${lead.slice(flag.length)}` : lead).replace(/[^\p{L}\p{N}+ ]/gu, ' ').trim()
  return said ? said.split(/\s+/) : []
}

/** What stands before a title and is no part of it, as it is written ("EN - ", "|EN| 4K - "); '' when nothing does */
export function leadTag (name: string): string {
  let at = 0
  for (let i = 0; i < 4; i++) {
    const n = next(name.slice(at))
    if (!n || !saysSomething(name.slice(at + n))) break
    at += n
  }
  return name.slice(0, at)
}

/** Without what is in square brackets, unless that is the title: "[REC] (2007)", "[REC] 2 (2009)" */
export function withoutBrackets (t: string): string {
  if (!t.includes('[')) return t
  const out = t.replace(/\[([^\]]*)\]/g, (all, inside: string) => (/^\s*rec\s*$/i.test(inside) ? all : ' '))
  return saysSomething(out) ? out : t
}
