// A title's artwork and versions, kept up to date, and getting it ready to play.

import { useState, useEffect, useMemo } from 'react'
import { isOwnSource } from '@broadcastr/core/lib/util'
import type { Movie, Series } from '@broadcastr/core/types'
import type { Art } from '@broadcastr/core/lib/artInfo'
import { backend } from '../../backend'
import { useSettings } from '../../app/state'
import { useDataVersion, useFollowed } from '../../lib/hooks'
import { alike } from '../../lib/alike'

/** A page that is only passed on the way to another is not worth asking the provider for */
const STAYED_MS = 600

/** While its page is open: what its button would play is looked into already, so it starts sooner */
export function useLookAhead (kind: 'movie' | 'episode', id: string | undefined) {
  useEffect(() => {
    if (!id) return
    const page = new AbortController()
    const t = setTimeout(() => { backend.lookAhead(kind, id, page.signal).catch(() => undefined) }, STAYED_MS)
    return () => { clearTimeout(t); page.abort() }
  }, [kind, id])
}

/** What changes a title's page while it is open: an import, a folder's scan, its match with TMDB */
const useTitleVersion = (kind: 'movie' | 'series') =>
  useDataVersion(kind === 'movie' ? 'movies' : 'series', 'sources', 'matches', 'parental')

/** The title of a page. A server that doesn't answer for a moment takes nothing off it. */
export function useTitle<T extends Movie | Series> (kind: 'movie' | 'series', id: string, tries: number) {
  return useFollowed(() => backend.title<T>(kind, id), [id, tries], useTitleVersion(kind), undefined)
}

/** Provider details + (optional) TMDB for a movie/series; re-renders when they arrive. */
export function useArt (kind: 'movie' | 'series', item: Movie | Series | undefined, deps: unknown[] = []) {
  const [state, setState] = useState<{ id: string, art: Art } | null>(null)
  const version = useDataVersion('art', 'matches')
  useEffect(() => {
    if (!item) return
    let live = true
    const id = item.id
    backend.enrich(kind, item).then((art) => {
      const now = { id, art }
      if (live) setState((was) => (alike(was, now) ? was : now))
    }).catch(() => undefined)
    return () => { live = false }
  }, [item?.id, version, ...deps]) // eslint-disable-line react-hooks/exhaustive-deps
  return state && item && state.id === item.id ? state.art : null
}

/** Every copy of this movie/show in the library (just this one when combining is off) */
export function useVersions<T extends Movie | Series> (kind: 'movie' | 'series', item: T | undefined): T[] {
  const pref = useSettings((s) => s.qualityPref)
  const on = useSettings((s) => s.combineVariants)
  const [list] = useFollowed(
    () => item && on ? backend.versions(kind, item) : Promise.resolve(item ? [item] : []),
    [item?.id, pref, on],
    useTitleVersion(kind),
    [] as T[]
  )
  // Stable identity (other hooks depend on it)
  return useMemo(() => (list.length ? list : item ? [item] : []), [list, item])
}

/**
 * One page for every copy of a title. The details (title, poster, description, cast) come from one
 * lead copy, the same whichever copy you opened it from: your own (Local, Plex, Jellyfin, Emby) if
 * you have one. Picking a version only changes which copy plays.
 */
export function usePicked<T extends Movie | Series> (id: string, opened: T | undefined, versions: T[]) {
  const [pickId, setPick] = useState(id)
  useEffect(() => setPick(id), [id])
  const lead = versions.find((v) => isOwnSource(v.sourceId)) ?? versions[0] ?? opened
  const picked = versions.find((v) => v.id === pickId) ?? opened
  return { lead, picked, setPick }
}
