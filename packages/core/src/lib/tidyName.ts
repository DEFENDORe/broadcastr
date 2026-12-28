// A channel's name without the tag its provider put in front of it: "US| NEWS ONE HD", "|CA| TSN 1", "UK: Sky News",
// "[DE] Das Erste", "PRIME| AMC+", "VIP UK ┃ BBC One", "🇫🇷 TF1", "24/7 ALL RISE". The tag says which list a channel
// belongs to, which its group says already, and in a guide it is the first thing in every line. Only what is plainly
// a tag goes: anything before a "|" that stands right against it, a country or a language set apart by another mark,
// and "24/7". What comes before a "|" with a space on both sides is left: providers write a game's state that way
// ("ENDED | A vs B | Sun 06 Dec").

import { SIGN, flagOf, plainMarks } from './marks'

/** Countries and languages providers tag channels with, beyond any two letters before a "|" */
const PLACES = new Set((
  'AD AE AF AL AM AR AT AU AZ BA BD BE BG BH BO BR BY CA CH CL CN CO CR CU CY CZ DE DK DO DZ EC EE EG ES ET FI FR GB '
  + 'GE GH GR GT HK HN HR HU ID IE IL IN IQ IR IS IT JM JO JP KE KR KW KZ LB LK LT LU LV LY MA MD ME MK MT MX MY NG '
  + 'NI NL NO NP NZ OM PA PE PH PK PL PR PT PY QA RO RS RU SA SE SG SI SK SN SO SV SY TH TN TR TW UA UG US UY UZ VE '
  + 'VN YE ZA UK USA CAN CDN ENG EN FRA GER DEU ESP ITA POR BRA NED TUR ARA LAT EXYU AFR ASIA EU INT SWE NOR DEN FIN '
  + 'POL GRE RUS IND PAK IRN KU KUR ALB MEX ARG COL'
).split(' '))
/** Those that begin names as well, or are words: only in capitals */
const SHOUTED = new Set((
  'AUS AUT BAN BEL BIH BUL CRO CZE EGY EX-YU HEB HIN HUN IRL ISR JPN KOR KOS LATAM LATINO LATIN MAR MKD NZL PHI PUN QC '
  + 'ROM ROU SCO SLO SRB SUI SVK SVN TAM THA TUN UKR URD VIE XK '
  + 'ALBANIA ARABIC ARGENTINA AUSTRALIA AUSTRIA BALKAN BELGIUM BRASIL BRAZIL BULGARIA CANADA COLOMBIA CROATIA CZECH '
  + 'DENMARK DEUTSCH DEUTSCHLAND ESPANA ESPAÑA FINLAND FRANCE GERMANY GREECE HINDI HUNGARY INDIA IRAN IRELAND ISRAEL ITALIA '
  + 'ITALY KURDISH MEXICO NETHERLANDS NORWAY PAKISTAN POLAND POLSKA PORTUGAL PUNJABI ROMANIA RUSSIA SERBIA SLOVAKIA '
  + 'SLOVENIA SPAIN SWEDEN SWISS SWITZERLAND TAMIL TELUGU TURKEY TURKIYE TÜRKIYE TÜRKİYE UKRAINE USA'
).split(' '))
const OF_TWO_WORDS = /\b(united (?:kingdom|states)|new zealand|south africa|latin america|ex[ -]yu)\b/gi
/** Said along with a country, and no tag by itself: "VIP UK", "UK 4K", "DE (HD)" */
const BESIDE = /^(vip|premium|8k\+?|4k\+?|uhd|fhd|hd\+?|sd|hevc|raw|h\.?26[45]|50fps|60fps)$/i
/** Words of a sentence too: a group called "IN SPORTS" isn't India's */
const WORDS = /^(am|in|is|it|me|no|so|id|al|la|ma|pa|int)$/i

/** A tag that says how good the picture is belongs to the name: "4K| SPORTS 1" stays as it is */
const QUALITY = /^(8k|4k|uhd|fhd|hd|sd|hevc|raw|h\.?26[45])$/i

/** Is this a country or a language, or several, or one with a quality beside it ("UK", "BE-NL", "VIP UK", "US (4K)") */
function isPlace (said: string): boolean {
  const parts = said.trim().replace(OF_TWO_WORDS, (w) => (/ex/i.test(w) ? 'EXYU' : 'USA')).split(/[\s/()+-]+/)
    .filter(Boolean)
  let found = false
  for (const p of parts) {
    if (PLACES.has(p.toUpperCase()) || SHOUTED.has(p)) found = true
    else if (!BESIDE.test(p)) return false
  }
  return found && (parts.length === 1 || said === said.toUpperCase() || /united|new z|south af|latin am/i.test(said))
}

/** "US|", "|US|", "NHL TEAM|", "AHL-TEAM|": anything short that a "|" stands right against */
const PIPED = /^\s*\|?\s*([\p{L}\p{N}](?:[\p{L}\p{N} +&./-]{0,12}[\p{L}\p{N}+])?)\|\s*/u
/** "UK: ", "US - ", "CA | ", "DE • ", "VIP UK | ", "UK★", "UK_": a place set apart by a mark */
const MARKED = new RegExp(`^\\s*([\\p{L}\\p{N}][\\p{L}\\p{N} /()+-]{0,22}?[\\p{L}\\p{N})+])\\s*(?::|\\||\\s[-·>»~]\\s|_|${SIGN}+)\\s*`, 'u')
/** "[US] ", "(CA) ", "{DE} ", "<FR> ", "[UK] - ", "*UK* " */
const BRACKETED = /^\s*[[({<*]\s*(\p{L}[^\])}>*|]{1,18}?)\s*[\])}>*]\s*[-:|]?\s*/u
/** "NEWS ONE | UK", "NEWS ONE [UK]": the same behind the name (not in round brackets: "KTLA (CA)" is in California) */
const BEHIND = /^(.*[^\s|])\s*(?:\s\|\s*|\[)([A-Z]{2,4})\]?\s*$/u
/** A group is called by its country as well: "UK SPORTS", "Germany News" */
const GROUP = /^\s*([\p{L}-]{2,12}|united (?:kingdom|states)|new zealand)\s+(?=[\p{L}\p{N}])/iu

/** "24/7 ALL RISE", "24/7| Drama", "[24/7] Friends": a channel that shows one thing round the clock */
const ALWAYS = /^\s*[[(]?24\s?[/x-]\s?7[\])]?\s*(?:[|:]|\s[-|•·]\s|\s)\s*/i
/** Decoration around a name: "★ NEWS ONE ★", "NEWS ONE ◉", "** NEWS ONE **" */
const BEFORE = new RegExp(`^(?:\\s|#(?=[A-Z]{2,4}[:| ])|\\*{2,}|[-=]{2,}|${SIGN})+`, 'u')
const AFTER = new RegExp(`(?:\\s|\\*{2,}|[-=]{2,}|${SIGN})+$`, 'u')

interface Cut { tag: string, rest: string }

/** `first`: nothing was taken off yet. (With a tag in front, what is behind is no other: "AHL| EAGLES [COL]") */
function cut (name: string, first = true): Cut | undefined {
  const at = (n: number, tag: string) => ({ tag, rest: name.slice(n).trim() })
  const flag = flagOf(name)
  if (flag) return at(flag.length, flag.country === 'GB' ? 'UK' : flag.country)
  const s = plainMarks(name)
  const always = ALWAYS.exec(s)
  if (always) return at(always[0].length, '24/7')
  const piped = PIPED.exec(s)
  if (piped) return QUALITY.test(piped[1].trim()) ? undefined : at(piped[0].length, piped[1])
  for (const form of [MARKED, BRACKETED]) {
    const m = form.exec(s)
    if (m && isPlace(m[1])) return at(m[0].length, m[1])
  }
  const behind = first ? BEHIND.exec(s) : null
  // (a game says where it is shown, or whose time that is)
  if (behind && isPlace(behind[2]) && !/\d:\d\d|\bvs?\b|\|.*\|/i.test(s)) {
    return { tag: behind[2], rest: name.slice(0, behind[1].length).trim() }
  }
  return undefined
}

const enough = (rest: string | undefined): rest is string => !!rest && /[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(rest)
const undecorated = (s: string) => {
  const bare = s.replace(BEFORE, '').replace(AFTER, '')
  return bare !== s && enough(bare) ? bare : s
}

/**
 * The tag in front of a group's name as it is said ("US", "NHL TEAM"), and the name without it: what groups called
 * "US| NEWS" and "US| SPORTS" have in common, to list them together
 */
export function tagOf (name: string): { tag: string, rest: string } | undefined {
  const bare = undecorated(name)
  let found = cut(bare)
  if (!found) {
    const m = GROUP.exec(bare)
    const word = m?.[1] ?? ''
    const known = PLACES.has(word) ? !WORDS.test(word) : word.length > 3 && isPlace(word.toUpperCase())
    if (m && known) found = { tag: word, rest: bare.slice(m[0].length) }
  } else if (flagOf(bare)) {
    // ("🇬🇧 UK| NEWS" says it twice)
    const again = cut(found.rest, false)
    if (again && enough(again.rest)) found = again
  }
  if (!found || !enough(found.rest)) return undefined
  const tag = found.tag.replace(/[^\p{L}\p{N}+&./ -]+/gu, ' ').replace(/\s+/g, ' ').trim().toUpperCase()
  return tag ? { tag, rest: undecorated(found.rest) } : undefined
}

/** The name without its tags ("US| PRIME| AMC+" has two), or as it is when nothing of a name would be left */
export function tidyName (name: string): string {
  let out = undecorated(name)
  for (let i = 0; i < 3; i++) {
    const next = cut(out, i === 0)?.rest
    if (!enough(next)) break
    out = undecorated(next)
  }
  return out
}
