// Search results that are on the page keep their places: when better names and posters come for them, and when the
// lists here change while they are looked at.

import type { Movie, Series } from '@broadcastr/core/types'
import type { SearchResults } from '../backend/types'

function dressed<T extends Movie | Series> (list: T[], better: T[]): T[] {
  // (what are two cards here may be one there: each is found by any of its copies)
  const by = new Map<string, T>()
  for (const x of better) for (const c of [x, ...(x.versions ?? [])]) by.set(c.id, x)
  return list.map((x) => {
    const b = by.get(x.id)
    return b?.title ? { ...x, title: b.title, year: b.year, poster: b.poster } : x
  })
}

export const inPlace = (was: SearchResults, better: SearchResults): SearchResults => ({
  ...was, movies: dressed(was.movies, better.movies), series: dressed(was.series, better.series),
})

/** A row of results as they are now, those that were there first and in the same order, new ones behind them */
function goneOn<T extends { id: string }> (was: T[], now: T[], copies: (x: T) => { id: string }[] | undefined): T[] {
  const by = new Map<string, T>()
  for (const x of now) for (const c of [x, ...(copies(x) ?? [])]) by.set(c.id, x)
  // (two that were cards of their own may be one now, and one that is gone is gone)
  const kept = was.map((x) => by.get(x.id)).filter((x): x is T => !!x)
  return [...new Set([...kept, ...now])]
}

/** The same search again, after an import or a scan */
export const refreshed = (was: SearchResults, now: SearchResults): SearchResults => ({
  ...now,
  channels: goneOn(was.channels, now.channels, (c) => c.variants),
  movies: goneOn(was.movies, now.movies, (m) => m.versions),
  series: goneOn(was.series, now.series, (s) => s.versions),
})
