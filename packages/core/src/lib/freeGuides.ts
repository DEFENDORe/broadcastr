// TV guides anybody may use for free, by country, to pick from in Settings. They are not ours:
// volunteers make them, so each is off until somebody turns it on and is fetched once a day.
//
//   epgshare01.online   about three days ahead, with descriptions and pictures
//   open-epg.com        about a day and a half, mostly titles alone; a second try for what is
//                       missing elsewhere (asks for one download a day, and allows twenty)

import type { Channel } from '../types'
import { channelCountry } from './region'

export interface FreeGuide {
  country: string
  name: string
  url: string
  /** What it is, for a guide that isn't simply the country's channels */
  about?: string
  /** Goes to the end of the list instead of the top: only for channels no other guide has */
  backup?: boolean
}

export const FREE_GUIDE_HOURS = 24

// Country: the file at epgshare01, the file at Open-EPG
const FILES: Record<string, [string, string]> = {
  US: ['US2', 'unitedstates'], CA: ['CA2', 'canada'], GB: ['UK1', 'unitedkingdom'], IE: ['IE1', 'ireland'],
  AU: ['AU1', 'australia'], NZ: ['NZ1', 'newzealand'], FR: ['FR1', 'france'], DE: ['DE1', 'germany'],
  AT: ['AT1', 'austria'], CH: ['CH1', 'switzerland'], ES: ['ES1', 'spain'], PT: ['PT1', 'portugal'],
  IT: ['IT1', 'italy'], NL: ['NL1', 'netherlands'], BE: ['BE2', 'belgium'], SE: ['SE1', 'sweden'],
  NO: ['NO1', 'norway'], DK: ['DK1', 'denmark'], FI: ['FI1', 'finland'], PL: ['PL1', 'poland'],
  CZ: ['CZ1', 'czech'], HU: ['HU1', 'hungary'], RO: ['RO1', 'romania'], GR: ['GR1', 'greece'],
  TR: ['TR1', 'turkey'], MX: ['MX1', 'mexico'], BR: ['BR1', 'brazil'], AR: ['AR1', 'argentina'],
  CL: ['CL1', 'chile'], CO: ['CO1', 'colombia'], IN: ['IN1', 'india'], ZA: ['ZA1', 'southafrica'],
}

const share = (file: string) => `https://epgshare01.online/epgshare01/epg_ripper_${file}.xml.gz`

export const FREE_GUIDES: FreeGuide[] = Object.entries(FILES).flatMap(([country, [first, second]]) => [
  { country, name: `EPGShare ${country}`, url: share(first) },
  ...(country === 'US'
    ? [
        {
          country,
          name: 'EPGShare US local stations',
          url: share('US_LOCALS1'),
          about: 'ABC, CBS, NBC, FOX and PBS stations, city by city. A large download (about 55 MB).',
        },
        {
          country,
          name: 'EPGShare US teams',
          url: share('US_SPORTS1'),
          about: 'Channels of a single NBA, NFL, NHL, MLB or MLS team: its games.',
        },
      ]
    : []),
  {
    country,
    name: `Open-EPG ${country}`,
    url: `https://www.open-epg.com/files/${second}.xml.gz`,
    about: 'For channels the others don’t have. Mostly titles only.',
    backup: true,
  },
])

const byUrl = new Map(FREE_GUIDES.map((g) => [g.url, g]))
export const freeGuide = (url: string | undefined) => (url ? byUrl.get(url) : undefined)

/**
 * May a country's guide be used for this channel, going by name? There is a Discovery in both the
 * US and Canada, with different programmes. A channel that doesn't say where it is from may.
 */
export function guideSuits (country: string | undefined, c: Pick<Channel, 'name' | 'group'>): boolean {
  if (!country) return true
  // ("TV| 20/20" in "US| TV": the first is no country, the second is)
  const from = [channelCountry(c), channelCountry({ name: c.group, group: c.group })].find((x) => x && x in FILES)
  return !from || from === country
}
