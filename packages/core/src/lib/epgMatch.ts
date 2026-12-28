// Channel ↔ guide matching (shared by the import worker and the app).
//
// Providers rarely agree on names: "UK: BBC One HD", "|EN| BBC ONE FHD", "BBC One" and the
// XMLTV id "bbc1.uk" should all land on the same guide. Names are normalized aggressively, and a
// channel is looked up by tvg-id first, then by its names from the surest to the loosest:
//
//   "foodnetwork"   the whole name
//   "~food"         without the words one side adds and the other leaves out
//   "#wcbs"         a US station's call sign, however much city and network is written around it

import { RAISED, SIGN, flagOf, plainMarks, withoutSigns } from './marks'

/** Goes up when guides have to be read again for a change here to show (what is kept of one depends on it) */
export const MATCHING = 7

const QUALITY =
  /\b(?:full[ -]?hd|ultra[ -]?hd|(?:uhd|fhd|qhd|hd|8k|4k)(?:\+(?!\w)|\b)|(?:sd|hevc|[hx]\.?26[45]|hdr(?:10)?|(?:25|30|50|60) ?fps|1080[pi]?(?:50|60)?|(?:3840|2160|720)p?|(?:1440|576|540|480|360|240)[pi]|backup|bkp|vip|raw|lq|hq|multi(?:-?audio)?)\b)/g
// Leading provider and country tags: "|EN| ", "EN| ", "UK: ", "US - ", "[DE] ", "(FR) ", "PRIME| ",
// "NBA TEAM| "
const TAG = /^\s*(\|[^|]{1,8}\|\s*|[\[(][^\])]{1,8}[\])]\s*|[a-z]{2,4}\s*[:|]\s*|[a-z][a-z+]{1,7}(?:[ -]teams?)?\s*\|\s*|[a-z]{2,3}\s+-\s+|(?:vip|4k|uhd|fhd|hd)\s+[a-z]{2,3}\s*[:|]\s*|[a-z]{2,3}\s+(?:vip|4k|uhd|fhd|hd)\s*[:|]\s*)/
// Words that one side writes and the other leaves out. "East" is the feed meant when none is
// named; "West" is a different schedule, so it stays.
const OPTIONAL = /\b(the|tv|channel|network|us|usa|canada|east|feed)\b/g

/** A name as plain lower-case words, without tags, quality and punctuation */
function words (raw: string): string {
  // (small raised letters are always a tag: ᴴᴰ ᴿᴬᵂ ⁶⁰ᶠᵖˢ)
  let s = plainMarks(raw).replace(RAISED, ' ')
  const flag = flagOf(s)
  // ("UK ★ NEWS": the star is what sets the tag apart)
  s = (flag ? s.slice(flag.length) : s).replace(MARKED, '$1| ')
  s = withoutSigns(s).replace(/_/g, ' ').toLowerCase().replace(TAG, '')
  // Brackets say which feed it is, too: "HBO (Pacific)" is HBO West, "ESPN2 (Alternate)" isn't ESPN2
  s = s.replace(/\(?\b(?:pacific|west)\b\)?/g, ' west ').replace(/\(alternate\)/g, ' alternate ')
  s = s.replace(/[\[(][^\])]*[\])]/g, ' ') // (anything in brackets)
  s = s.replace(QUALITY, ' ')
  s = s.normalize('NFKD').replace(/[̀-ͯ]/g, '')
  s = s.replace(/&/g, ' and ').replace(/\+/g, ' plus ').replace(/['’`]/g, '')
  // (letters of every script: with only ours left, "Россия 1" and "ΕΡΤ 1" were both "1", and had one guide)
  return s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

const joined = (s: string) => s.replace(/ /g, '')

/** A country, set apart from the name by a sign */
const MARKED = new RegExp(`^(?:\\s|${SIGN})*([A-Za-z]{2,3})(?:\\s*${SIGN})+\\s*(?=[\\p{L}\\p{N}])`, 'u')

export function normalizeName (raw: string): string {
  return joined(words(raw))
}

function looseName (raw: string): string | undefined {
  const k = joined(words(raw).replace(OPTIONAL, ' '))
  return k.length >= 3 && k !== 'west' ? '~' + k : undefined
}

// A call sign counts only beside the name of a network, so "WILD" or "KIDS" isn't taken for one
const CALL = /(?:^|[^A-Za-z])(?!WEST)([WK][A-Z]{3})(?:-?DT?([2-9]))?(?![A-Za-z])/
const NETWORK = /\b(ABC|CBS|NBC|FOX|CW|PBS|ION|MY ?TV|MYNETWORK|TELEMUNDO|UNIVISION|UNIMAS)\b/i

const namesOf = new Map<string, readonly string[]>()
/**
 * Everything a playlist channel can be found by, the surest first. Kept: channels are looked up again whenever a
 * guide or a list was read, by the names they had before, and taking those apart was most of the time.
 */
export function channelNames (name: string): readonly string[] {
  let names = namesOf.get(name)
  if (!names) {
    if (namesOf.size > 200_000) namesOf.clear()
    namesOf.set(name, names = namesIn(name))
  }
  return names
}

function namesIn (name: string): string[] {
  const out: string[] = []
  const exact = normalizeName(name)
  if (exact) out.push(exact)
  const [, call, sub] = (NETWORK.test(name) && name.match(CALL)) || []
  // (the full-power station, else the low-power one of that name)
  if (call) out.push(...(sub ? [sub] : ['', '-ld']).map((end) => '#' + call.toLowerCase() + end))
  const loose = looseName(name)
  if (loose) out.push(loose)
  return out
}

/** Names to index for an XMLTV channel: its display names, plus its id without a country suffix. */
export function epgChannelNames (id: string, displayNames: string[]): string[] {
  const names = [
    ...displayNames.map((n) => n.replace(/\.[a-z]{2}$/, '')),
    id.toLowerCase().replace(/\.[a-z]{2,3}(_[a-z]+)?\d?$/, ''),
  ]
  const out = new Set<string>()
  for (const n of names) { const k = normalizeName(n); if (k) out.add(k) }
  for (const n of names) {
    const loose = looseName(n)
    if (loose) out.add(loose)
    // (WCBS-DT2 is a channel of its own beside WCBS-DT)
    const [, call, power, sub] = n.match(/^(?!west)([wk][a-z]{3})(?:[-. ]?(dt|tv|cd|ld))?([2-9])?$/i) ?? []
    if (call) out.add('#' + call.toLowerCase() + (sub ?? (/cd|ld/i.test(power ?? '') ? '-ld' : '')))
  }
  return [...out]
}
