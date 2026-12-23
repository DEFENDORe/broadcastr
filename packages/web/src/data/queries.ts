// Lists the views show. The server does the work;
// results are cached here per data version so going back to a list is instant.

import type { Channel, ItemKind, Movie, Series } from '@broadcastr/core/types'
import type { GroupEntry } from '@broadcastr/core/prefs'
import { appStore, settingsStore } from '../app/state'
import { backend } from '../backend'

const enabledSourceIds = () => appStore.get().sources.filter((s) => s.enabled).map((s) => s.id)

const cache = new Map<string, { p: Promise<unknown>, n: number }>()
function cached<T> (key: string, build: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return hit.p as Promise<T>
  }
  const entry = { p: build(), n: 0 }
  cache.set(key, entry)
  entry.p.then((v) => {
    entry.n = Array.isArray(v) ? v.length : 1
    let total = 0
    for (const e of cache.values()) total += e.n
    for (const k of [...cache.keys()]) {
      if (total <= 250_000 || cache.size <= 1 || k === key) continue
      total -= cache.get(k)!.n
      cache.delete(k)
    }
  }, () => cache.delete(key))
  return entry.p as Promise<T>
}

const listKey = (...parts: unknown[]) => {
  const v = appStore.get().versions, s = settingsStore.get()
  return [
    ...parts,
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
    s.libraryGroups.join(','),
    enabledSourceIds().join(','),
  ].join('|')
}

export function groupsFor (kind: ItemKind): Promise<GroupEntry[]> {
  const v = appStore.get().versions
  return cached(
    listKey('g', kind, v.groups, v.plays, v[kind === 'live' ? 'channels' : kind === 'movie' ? 'movies' : 'series']),
    () => backend.groups(kind)
  )
}

export function channelsFor (groupKey: string, sort: 'provider' | 'name' = 'provider'): Promise<Channel[]> {
  const v = appStore.get().versions
  if (groupKey === 'recent') return backend.channels(groupKey, sort)
  return cached(listKey('ch', groupKey, sort, v.channels), () => backend.channels(groupKey, sort))
}

export function vodFor (
  kind: 'movie' | 'series',
  groupKey: string,
  sort: 'provider' | 'name' | 'added' = 'provider',
  plots = false
): Promise<(Movie | Series)[]> {
  const v = appStore.get().versions
  // (matches: a TMDB match changed: titles from your own folders show it, and matched copies are one card)
  return cached(listKey(kind, groupKey, sort, plots, kind === 'movie' ? v.movies : v.series, v.matches), () =>
    backend.vod(kind, groupKey, sort, plots))
}

export const toggleFavorite = (itemId: string, kind: ItemKind) => backend.toggleFavorite(itemId, kind)
export const search = (q: string) => backend.search(q)
export const searchProgrammes = (q: string) => backend.searchProgrammes(q)
