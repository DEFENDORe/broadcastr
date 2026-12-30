// Posters & details for movies and series (provider info, library artwork, TMDB).
import type { Movie, Series } from '@broadcastr/core/types'
import { appStore } from '../app/state'
import { backend } from '../backend'

const mem = new Map<string, Promise<string | undefined>>()
/** A match changed (Fix match, or matched in the background): ask again for your own titles', and where was none */
const without = new Set<string>()
let libArtSeen = -1
const forgetIfMatched = () => {
  const v = appStore.get().versions.matches ?? 0
  if (v === libArtSeen) return
  libArtSeen = v
  for (const id of [...mem.keys()]) if (id.startsWith('lib:') || without.has(id)) mem.delete(id)
  without.clear()
}
/** Poster for a grid card whose provider poster is missing or weak (TMDB). Batched on the server. */
export function fallbackPoster (kind: 'movie' | 'series', item: Movie | Series): Promise<string | undefined> {
  if (!backend.tmdbOn()) return Promise.resolve(undefined)
  forgetIfMatched()
  let p = mem.get(item.id)
  if (!p) {
    p = backend.posterFor(kind, item.id)
    mem.set(item.id, p)
    p.then((url) => { if (!url) without.add(item.id) }, () => undefined)
  }
  return p
}

/** M3U shows' posters are usually an episode still: prefer TMDB's for those (when TMDB is on). */
export const isWeakPoster = (kind: 'movie' | 'series', item: { sourceId: string }) =>
  kind === 'series' && backend.tmdbOn() && appStore.get().sources.find((s) => s.id === item.sourceId)?.type === 'm3u'

export async function posterById (kind: 'movie' | 'series', id: string): Promise<string | undefined> {
  const item = kind === 'movie' ? await backend.movie(id) : await backend.series(id)
  return item ? fallbackPoster(kind, item) : undefined
}
