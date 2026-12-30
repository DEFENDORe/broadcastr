// Lists the views show. The server does the work;
// results are cached here per data version so going back to a list is instant.

import type { Channel, ItemKind, Movie, Series } from '@broadcastr/core/types'
import type { GroupEntry } from '@broadcastr/core/prefs'
import { appStore, settingsStore } from '../app/state'
import { backend } from '../backend'

const enabledSourceIds = () => appStore.get().sources.filter((s) => s.enabled).map((s) => s.id)

/** So many titles and channels are kept in all */
const MOST = 250_000
/** By what a list is of; a newer one takes the older one's place, which nobody can ask for any more (`as`) */
const cache = new Map<string, { p: Promise<unknown>, n: number, as: string }>()
function cached<T> ([key, as]: [string, string], build: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit?.as === as) {
    cache.delete(key)
    cache.set(key, hit)
    return hit.p as Promise<T>
  }
  const entry = { p: build(), n: 0, as }
  cache.delete(key)
  cache.set(key, entry)
  entry.p.then((v) => {
    entry.n = Array.isArray(v) ? v.length : 1
    let total = 0
    for (const e of cache.values()) total += e.n
    for (const k of [...cache.keys()]) {
      if (total <= MOST || cache.size <= 1 || k === key) continue
      total -= cache.get(k)!.n
      cache.delete(k)
    }
  }, () => { if (cache.get(key) === entry) cache.delete(key) })
  return entry.p as Promise<T>
}

/** `of`: which list; `versions`: what it was made from, with everything else that is */
const listKey = (of: unknown[], ...versions: unknown[]): [string, string] => {
  const v = appStore.get().versions, s = settingsStore.get()
  return [of.join('|'), [
    ...versions,
    v.sources,
    v.chanPrefs,
    v.favorites,
    v.mygroups,
    v.picks,
    v.epg,
    v.pins,
    s.combineVariants,
    s.qualityPref,
    s.hideNoGuide,
    s.showHidden,
    s.hideAdult,
    s.lang,
    s.showPicks,
    enabledSourceIds().join(','),
  ].join('|')]
}

export function groupsFor (kind: ItemKind): Promise<GroupEntry[]> {
  const v = appStore.get().versions
  return cached(
    listKey(['g', kind], v.groups, v.plays, v[kind === 'live' ? 'channels' : kind === 'movie' ? 'movies' : 'series']),
    () => backend.groups(kind)
  )
}

export function channelsFor (groupKey: string, sort: 'provider' | 'name' = 'provider'): Promise<Channel[]> {
  const v = appStore.get().versions
  if (groupKey === 'recent') return backend.channels(groupKey, sort)
  return cached(listKey(['ch', groupKey, sort], v.channels), () => backend.channels(groupKey, sort))
}

export function vodFor (
  kind: 'movie' | 'series',
  groupKey: string,
  sort: 'provider' | 'name' | 'added' = 'provider',
  plots = false
): Promise<(Movie | Series)[]> {
  const v = appStore.get().versions
  // (matches: a TMDB match changed: titles from your own folders show it, and matched copies are one card)
  return cached(listKey([kind, groupKey, sort, plots], kind === 'movie' ? v.movies : v.series, v.matches), () =>
    backend.vod(kind, groupKey, sort, plots))
}

/** The rows of Movies and Series: kept, so that coming back from a title has them at once */
export function discoverFor (kind: 'movie' | 'series') {
  const v = appStore.get().versions
  const key = listKey(['disc', kind], kind === 'movie' ? v.movies : v.series, v.matches)
  return cached(key, () => backend.discover(kind))
}

export const toggleFavorite = (itemId: string, kind: ItemKind) => backend.toggleFavorite(itemId, kind)
export const search = (q: string) => backend.search(q)
export const searchBetter = (q: string) => backend.searchBetter(q)
export const searchProgrammes = (q: string) => backend.searchProgrammes(q)
