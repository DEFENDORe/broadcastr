// An episode's number as it is read and said: one file may hold several ("S01E02-E03").

import type { Episode } from '../types'

/** An episode's number, or those of all that are in its file: "2", "2-3" */
export const numberOf = (e: Pick<Episode, 'episode' | 'last'>) => e.last ? `${e.episode}-${e.last}` : String(e.episode)
/** "S1E2", "S1E2-3" */
export const episodeLabel = (e: Pick<Episode, 'season' | 'episode' | 'last'>) => `S${e.season}E${numberOf(e)}`
/** Every number in its file */
export const numbersIn = (e: Pick<Episode, 'episode' | 'last'>) =>
  Array.from({ length: Math.max(1, (e.last ?? 0) - e.episode + 1) }, (_, i) => e.episode + i)

/** The most episodes a file has that says so in full ("E01-E26"), and that only has another number behind it */
const MOST = 50, MOST_BARE = 8
/**
 * The last episode of a file whose name goes on after its first: "E03", "-E03E04", "-S01E03", "-03". Undefined:
 * what is there is no other episode ("S01E02-100 Miles").
 */
export function lastEpisode (first: number, more: string | undefined): number | undefined {
  let last = first
  for (const m of (more ?? '').replace(/s\d+\s*(?=e)/gi, '').matchAll(/(e?)\s*(\d+)/gi)) {
    const n = Number(m[2])
    if (n <= last || n - first >= (m[1] ? MOST : MOST_BARE)) return undefined
    last = n
  }
  return last > first ? last : undefined
}
