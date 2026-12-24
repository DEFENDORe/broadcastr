// Groups quality versions of the same channel ("TSN 1 HD", "TSN 1 FHD", "TSN 1 SD", "TSN 1 (Backup)")
// into one row. The preferred version plays; the others are one click away and used as fallbacks.

import type { Channel } from '../types'
import { archiveDays } from './catchup'

export type QualityPref = 'best' | 'hd' | 'low'

// Longest first, so ᶠᴴᴰ isn't read as ᶠ + ᴴᴰ
const SUPERSCRIPT: [string, string][] = [
  ['ᶠᴴᴰ', ' fhd '],
  ['ᵁᴴᴰ', ' uhd '],
  ['ᴿᴬᵂ', ' raw '],
  ['ᴴᴰ', ' hd '],
  ['ˢᴰ', ' sd '],
  ['⁴ᴷ', ' 4k '],
]
const QUALITY_WORDS =
  /\b(8k|4k|uhd|ultra ?hd|fhd|full ?hd|hd|sd|hevc|h\.?26[45]|x26[45]|2160p?|1080[pi]?|720p?|576[pi]?|480p?|50 ?fps|60 ?fps|hdr10?|dolby ?vision|raw|backup|bkp|alt(?:ernative)?)\b/gi

function deSuper (s: string) {
  let out = s
  for (const [k, v] of SUPERSCRIPT) out = out.split(k).join(v)
  return out
}

/** "CA| TSN 1 FHD ᴴᴰ (backup)" → "ca| tsn 1" — the key versions share. */
const baseCache = new Map<string, string>()
export function baseName (name: string): string {
  let b = baseCache.get(name)
  if (b === undefined) {
    if (baseCache.size > 200000) baseCache.clear()
    b = computeBase(name)
    baseCache.set(name, b)
  }
  return b
}

function computeBase (name: string): string {
  return deSuper(name).toLowerCase()
    .replace(/[([{]\s*(?:[^)\]}]*\b(?:hd|fhd|uhd|sd|4k|backup|bkp|alt|hevc|\d{3,4}p|fps)\b[^)\]}]*)\s*[)\]}]/gi, ' ')
    .replace(QUALITY_WORDS, ' ')
    .replace(/\s*\(\s*\d\s*\)\s*$/, ' ') // "(2)" duplicates
    .replace(/[\s._\-–—:|]+$/g, '')
    .replace(/\s+/g, ' ')
    // Providers space channel numbers both ways: "TSN 1", "TSN1", "TSN-1" are one channel
    .replace(/(\p{L})[\s._\-–—]+(\d{1,2})(?!\d)/gu, '$1$2')
    .trim()
}

/** Quality label and rank: UHD 4 · FHD 3 · HD 2 · (unknown) 2 · SD 1; backups rank just below their level. */
export function qualityOf (name: string): { label: string, rank: number, backup: boolean } {
  const s = deSuper(name).toLowerCase()
  const backup = /\b(backup|bkp|alt(?:ernative)?)\b|\(\s*\d\s*\)\s*$/.test(s)
  let label = '', rank = 2
  if (/\b(8k|4k|uhd|ultra ?hd|2160p?)\b/.test(s)) {
    label = '4K'
    rank = 4
  } else if (/\b(fhd|full ?hd|1080[pi]?)\b/.test(s)) {
    label = 'FHD'
    rank = 3
  } else if (/\b(hd|720p?)\b/.test(s)) {
    label = 'HD'
    rank = 2.5
  } else if (/\b(sd|576[pi]?|480p?)\b/.test(s)) {
    label = 'SD'
    rank = 1
  }
  if (/\b(hevc|h\.?265|x265)\b/.test(s)) label = (label ? label + ' ' : '') + 'HEVC'
  if (/\b(50|60) ?fps\b/.test(s)) label = (label ? label + ' ' : '') + s.match(/\b(50|60) ?fps\b/)![1] + 'fps'
  if (backup) label = (label ? label + ' ' : '') + 'Backup'
  return { label: label || 'Default', rank: rank - (backup ? 0.2 : 0), backup }
}

function score (q: { rank: number, backup: boolean }, pref: QualityPref) {
  if (pref === 'best') return q.rank
  if (pref === 'low') return -q.rank + (q.backup ? -1 : 0)
  // 'hd': full HD / HD first, then unknown, then 4K (heavy), then SD
  const order: Record<number, number> = { 3: 5, 2.5: 4.5, 2: 4, 4: 3, 1: 2 }
  return (order[Math.round(q.rank * 2) / 2] ?? q.rank) - (q.backup ? 0.3 : 0)
}

export interface ChannelWithVariants extends Channel {
  /** All versions (this one first), when there's more than one */
  variants?: Channel[]
  quality?: string
}

/** What a channel's provider calls it: not what an admin named it, which says nothing of what it is */
export const givenName = (c: Pick<Channel, 'name' | 'given'>) => c.given ?? c.name

/** Versions of one channel have this in common */
export const versionKey = (c: Pick<Channel, 'sourceId' | 'name' | 'given'>) =>
  c.sourceId + '\u0000' + (baseName(givenName(c)) || givenName(c).toLowerCase())

/**
 * Merge versions within a list (keeps the list's order at the position of the first version). `first`: the
 * ids of versions somebody chose to play first, whatever `pref` would pick. `keyOf`: what versions have in
 * common, where that isn't only their names (channels joined by hand).
 */
export function mergeVariants (
  list: Channel[], pref: QualityPref, first?: ReadonlySet<string>, keyOf: (c: Channel) => string = versionKey
): ChannelWithVariants[] {
  const groups = new Map<string, Channel[]>()
  const order: string[] = []
  for (const c of list) {
    const key = keyOf(c)
    const g = groups.get(key)
    if (g) g.push(c)
    else { groups.set(key, [c]); order.push(key) }
  }
  return order.map((k) => {
    const g = groups.get(k)!
    if (g.length === 1) return g[0]
    const chosen = (c: Channel) => (first?.has(c.id) ? 1 : 0)
    const ranked = g.map((c) => ({ c, q: qualityOf(givenName(c)) }))
      .sort((a, b) => chosen(b.c) - chosen(a.c) || score(b.q, pref) - score(a.q, pref))
    const variants = ranked.map((r) => ({ ...r.c, quality: r.q.label } as ChannelWithVariants))
    const primary: ChannelWithVariants = { ...variants[0], variants }
    // Use a guide from any version if the preferred one has none
    if (!primary.epgKey) primary.epgKey = variants.find((v) => v.epgKey)?.epgKey
    if (!primary.logo) primary.logo = variants.find((v) => v.logo)?.logo
    // (the archive of another version is as good; the server asks for it there: Queries.withArchive)
    if (!archiveDays(primary)) primary.archiveDays = Math.max(...variants.map(archiveDays)) || undefined
    return primary
  })
}

/**
 * Id of the row that shows `channelId` (itself, or the merged row containing it). `streams`: every version of the
 * channel that plays, as a list may have the channel without the version that was changed to in the player.
 */
export function rowIdFor (list: ChannelWithVariants[], channelId: string | undefined, streams: Channel[] = []) {
  if (!channelId) return undefined
  for (const c of list) if (c.id === channelId || c.variants?.some((v) => v.id === channelId)) return c.id
  if (!streams.some((v) => v.id === channelId)) return channelId
  return list.find((c) => streams.some((v) => v.id === c.id))?.id ?? channelId
}
