// The episodes of a show in order, and which of them somebody goes on with.

import type { Episode, Progress } from '../types'
import { collator } from './util'

type Place = Pick<Episode, 'season' | 'episode' | 'title'>

/** As they were shown */
export const inOrder = (a: Place, b: Place) =>
  a.season - b.season || a.episode - b.episode || collator.compare(a.title, b.title)

/** Seen: past 95%, or into the last 2 minutes of something long (credits) */
export const isFinished = (p: Pick<Progress, 'position' | 'duration'>) =>
  p.position / p.duration > 0.95 || (p.duration > 1200 && p.position >= p.duration - 120)

/** The seasons there are. Specials (season 0) come last: nobody begins a show with them. */
export const seasonsOf = (episodes: Pick<Episode, 'season'>[]) =>
  [...new Set(episodes.map((e) => e.season))].sort((a, b) => (a || Infinity) - (b || Infinity) || 0)

/**
 * What the button of a show plays: the episode somebody is in the middle of, or the one after the last they
 * finished. `started` is false for a show that begins from its first episode, also because all of it was seen.
 */
export function carryOnWith<E extends Place & { id: string }> (
  episodes: E[],
  progress: ReadonlyMap<string, Progress>
): { episode: E, started: boolean } | undefined {
  const all = [...episodes].sort(inOrder)
  // (of several seen at the same moment, a season marked at once, the furthest)
  const last = all.map((e) => progress.get(e.id)).filter((p) => !!p).reverse().sort((a, b) => b.updated - a.updated)[0]
  if (last) {
    const i = all.findIndex((e) => e.id === last.itemId)
    const episode = isFinished(last) ? all[i + 1] : all[i]
    if (episode) return { episode, started: true }
  }
  const episode = all.find((e) => e.season > 0) ?? all[0]
  return episode && { episode, started: false }
}
