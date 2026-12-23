// Order "where to watch" options for display: your country's broadcasts first, then the most reliable
// matches; quality versions of the same channel collapse into one entry.

import { tier, type WatchOption } from './match'
import { channelCountry } from '../lib/region'
import { mergeVariants, type QualityPref } from '../lib/variants'

export interface RankedOption extends WatchOption { country?: string, local: boolean }

export function rankOptions (
  opts: WatchOption[],
  country: string,
  combine: boolean,
  pref: QualityPref
): RankedOption[] {
  const ranked: RankedOption[] = opts.map((o) => {
    const c = channelCountry(o.channel)
    return { ...o, country: c, local: c === country }
  })
  ranked.sort((a, b) =>
    (a.local === b.local ? 0 : a.local ? -1 : 1) || tier(a) - tier(b) || a.channel.name.localeCompare(b.channel.name))
  if (!combine) return ranked
  const merged = mergeVariants(ranked.map((r) => r.channel), pref)
  const byId = new Map(ranked.map((r) => [r.channel.id, r]))
  return merged.map((ch) => {
    // the option of whichever version came first in the ranking decides the position & label
    const first = (ch.variants ?? [ch]).map((v) => byId.get(v.id)!)
      .filter(Boolean)
      .sort((a, b) => ranked.indexOf(a) - ranked.indexOf(b))[0]
      ?? byId.get(ch.id)!
    return { ...first, channel: ch }
  })
}
