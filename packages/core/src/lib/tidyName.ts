// A channel's name without the tag its provider put in front of it: "US| NEWS ONE HD", "|CA| TSN 1", "UK: Sky News",
// "[DE] Das Erste", "PRIME| AMC+", "24/7 ALL RISE". The tag says which list a channel belongs to, which its group
// says already, and in a guide it is the first thing in every line. Only what is plainly a tag goes: anything
// before a "|" that stands right against it, a country or a language set apart by another mark, and "24/7". What
// comes before a "|" with a space on both sides is left: providers write a game's state that way
// ("ENDED | A vs B | Sun 06 Dec").

/** Countries and languages providers tag channels with, beyond any two letters before a "|" */
const PLACES = new Set((
  'AD AE AF AL AM AR AT AU AZ BA BD BE BG BH BO BR BY CA CH CL CN CO CR CU CY CZ DE DK DO DZ EC EE EG ES ET FI FR GB '
  + 'GE GH GR GT HK HN HR HU ID IE IL IN IQ IR IS IT JM JO JP KE KR KW KZ LB LK LT LU LV LY MA MD ME MK MT MX MY NG '
  + 'NI NL NO NP NZ OM PA PE PH PK PL PR PT PY QA RO RS RU SA SE SG SI SK SN SO SV SY TH TN TR TW UA UG US UY UZ VE '
  + 'VN YE ZA UK USA CAN CDN ENG EN FRA GER DEU ESP ITA POR BRA NED TUR ARA LAT EXYU AFR ASIA EU INT SWE NOR DEN FIN '
  + 'POL GRE RUS IND PAK IRN KU KUR ALB MEX ARG COL'
).split(' '))

/** A tag that says how good the picture is belongs to the name: "4K| SPORTS 1" stays as it is */
const QUALITY = /^(8k|4k|uhd|fhd|hd|sd|hevc|raw|h\.?26[45])$/i

/** "US|", "|US|", "NHL TEAM|", "AHL-TEAM|": anything short that a "|" stands right against */
const PIPED = /^\s*\|?\s*([\p{L}\p{N}](?:[\p{L}\p{N} +&./-]{0,12}[\p{L}\p{N}+])?)\|\s*/u
/** "UK: ", "US - ", "CA | ", "DE • ": a place set apart by a mark */
const MARKED = /^\s*([A-Za-z]{2,4})\s*(?::|\s[-–—|•·★◉]\s)\s*/
/** "[US] ", "(CA) ", "[UK] - " */
const BRACKETED = /^\s*[[(]\s*([A-Za-z]{2,4})\s*[\])]\s*[-–—:|]?\s*/

/** "24/7 ALL RISE", "24/7| Drama", "24-7 - Comedy": a channel that shows one thing round the clock */
const ALWAYS = /^\s*24\s?[/-]\s?7\s*(?:[|:]|\s[-–—|•·]\s|\s)\s*/

function without (name: string): string | undefined {
  const always = name.match(ALWAYS)
  if (always) return name.slice(always[0].length)
  const piped = name.match(PIPED)
  if (piped) return QUALITY.test(piped[1].trim()) ? undefined : name.slice(piped[0].length)
  for (const form of [MARKED, BRACKETED]) {
    const m = name.match(form)
    if (m && PLACES.has(m[1].toUpperCase())) return name.slice(m[0].length)
  }
  return undefined
}

const enough = (rest: string | undefined): rest is string => !!rest && /[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(rest)

/**
 * The tag in front of a name as it is said ("US", "NHL TEAM"), and the name without it: what groups called
 * "US| NEWS" and "US| SPORTS" have in common, to list them together
 */
export function tagOf (name: string): { tag: string, rest: string } | undefined {
  const rest = without(name)?.trim()
  if (!enough(rest)) return undefined
  const tag = name.slice(0, name.length - rest.length).replace(/[^\p{L}\p{N}+&./ -]+/gu, ' ').trim()
    .replace(/\s*-$/, '').toUpperCase().replace(/^24\s?[/-]\s?7$/, '24/7')
  return tag ? { tag, rest } : undefined
}

/** The name without its tags ("US| PRIME| AMC+" has two), or as it is when nothing of a name would be left */
export function tidyName (name: string): string {
  let out = name
  for (let i = 0; i < 2; i++) {
    const next = without(out)?.trim()
    if (!enough(next)) break
    out = next
  }
  return out
}
