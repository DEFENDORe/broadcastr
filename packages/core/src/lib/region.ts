// Where the user is (for "prefer local streams") and which country a channel belongs to.

import type { Channel } from '../types'
import { flagOf, plainMarks } from './marks'
import { tagOf } from './tidyName'

const CANADA_TZ =
  /^America\/(Toronto|Montreal|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Moncton|Whitehorse|Yellowknife|Iqaluit|Glace_Bay|Goose_Bay|Swift_Current|Dawson_Creek|Fort_Nelson|Rankin_Inlet|Cambridge_Bay|Inuvik|Atikokan|Thunder_Bay|Nipigon|Rainy_River|Blanc-Sablon|Creston|Dawson)$/
const UK_TZ = /^Europe\/(London|Belfast)$/

/** Two-letter country the user is in: Settings override, else browser language region, else time zone. */
export function userCountry (homeCountry?: string): string {
  return homeCountry && homeCountry !== 'auto' ? homeCountry : autoCountry()
}

/** Country guessed from the browser (time zone first for Canada/UK, then language). */
export function autoCountry (): string {
  let tz = ''
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone } catch { /* ignore */ }
  if (CANADA_TZ.test(tz)) return 'CA' // en-US browsers are common in Canada, so the time zone wins here
  if (UK_TZ.test(tz)) return 'GB'
  const nav = (globalThis as { navigator?: { languages?: readonly string[], language?: string } }).navigator
  const lang = (nav?.languages?.[0] ?? nav?.language ?? '').split('-')[1]
  if (lang && /^[A-Za-z]{2}$/.test(lang)) return lang.toUpperCase()
  if (/^America\//.test(tz)) return 'US'
  return 'US'
}

const ALIAS: Record<string, string> = {
  USA: 'US', UK: 'GB', CAN: 'CA', CDN: 'CA', ENG: 'GB',
  GER: 'DE', DEU: 'DE', FRA: 'FR', ESP: 'ES', ITA: 'IT', NED: 'NL', POR: 'PT', SWE: 'SE', NOR: 'NO', DEN: 'DK',
  FIN: 'FI',
  POL: 'PL', TUR: 'TR', MEX: 'MX', BRA: 'BR', AUS: 'AU', IRL: 'IE', NZL: 'NZ', GRE: 'GR', AUT: 'AT', SUI: 'CH',
}
// Broadcasters that are clearly from one country (for channels with no country tag)
const NETWORK_COUNTRY: [RegExp, string][] = [
  [
    /\b(tsn ?\d?|sportsnet|sn ?(1|one|360|now|world|east|west|ontario|pacific)|tva sports|rds ?\d?|rds info|cbc|ctv|citytv|global(?! news)|crave|super ecran)\b/i,
    'CA',
  ],
  [
    /\b(espn ?\d?|espnu|fox sports ?\d?|fs[12]|nbc sports|nbcsn|cbs sports|tnt|tbs|trutv|nfl network|nhl network|mlb network|nba tv|bally|msg|nesn|yes network|abc|nbc|cbs|fox)\b/i,
    'US',
  ],
  [/\b(sky sports|bt sport|tnt sports uk|premier sports)\b/i, 'GB'],
]

/**
 * Country a channel is for, from "CA|", "|US|", "UK:" style tags in its name or group, or a well-known
 * broadcaster name.
 */
export function channelCountry (c: Pick<Channel, 'name' | 'group'>): string | undefined {
  for (const s of [c.name, c.group]) {
    if (!s) continue
    const flag = flagOf(s)?.country
    if (flag) return flag
    const m = plainMarks(s).match(/^\s*[|[(]?\s*([A-Z]{2,3})\s*[|\]):-]/)
    if (m) {
      const code = ALIAS[m[1]] ?? m[1]
      if (code.length === 2) return code
    }
    // ("UK ★ NEWS", "VIP UK | NEWS")
    const words = m ? [] : tagOf(s)?.tag.split(/[ /()+-]+/) ?? []
    const code = words.filter((w) => !/^(VIP|HD|SD|FHD|UHD|[48]K|RAW|TV)$/.test(w)).map((w) => ALIAS[w] ?? w)
      .find((w) => /^[A-Z]{2}$/.test(w))
    if (code) return code
  }
  if (/\bcanad(a|ian)\b/i.test(c.group ?? '')) return 'CA'
  if (/\b(usa|united states)\b/i.test(c.group ?? '')) return 'US'
  for (const [re, code] of NETWORK_COUNTRY) if (re.test(c.name)) return code
  return undefined
}

export const COUNTRY_NAMES: Record<string, string> = {
  CA: 'Canada',
  US: 'United States',
  GB: 'United Kingdom',
  AU: 'Australia',
  IE: 'Ireland',
  NZ: 'New Zealand',
  FR: 'France',
  DE: 'Germany',
  ES: 'Spain',
  IT: 'Italy',
  NL: 'Netherlands',
  MX: 'Mexico',
  BR: 'Brazil',
  IN: 'India',
}
