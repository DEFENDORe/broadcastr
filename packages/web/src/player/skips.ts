// "Skip intro": which parts of what is playing can be skipped (the server knows, see
// core/src/lib/skips.ts), which of them it is in now, and skipping it.

import type { Skip } from '@broadcastr/core/lib/skips'
import { createStore } from '../lib/store'
import { settingsStore } from '../app/state'
import { get } from '../backend/http'
import { backend } from '../backend'
import { player } from './controller'
import { playerStore, type PlayItem } from './state'

interface State {
  /** The part it is in now, when there is something to offer */
  now: Skip | null
  /** The credits, with another episode after them */
  next: boolean
  /** Only just come to it: the button shows by itself, later only with the controls */
  fresh: boolean
}
export const skipStore = createStore<State>({ now: null, next: false, fresh: false })

/** The button is there by itself for this long (ms) */
const FRESH = 10_000
/** Not worth it any more this close to the end of it (s) */
const ALMOST = 2

let item: PlayItem | null = null
let skips: Skip[] = []
let next = false
/** Skipped by themselves already: somebody who goes back to the intro wants to see it */
let done = new Set<Skip>()
let timer: ReturnType<typeof setTimeout> | undefined

/** The part that `at` is in */
const partAt = (list: Skip[], at: number) => list.find((s) => at >= s.from && at < s.to - ALMOST)

async function load (it: PlayItem) {
  skips = []
  next = false
  done = new Set()
  if (it.kind !== 'movie' && it.kind !== 'episode') return
  const id = it.kind === 'movie' ? it.movie.id : it.episode.id
  const found = await get<Skip[]>(`/api/vod/${it.kind}/${encodeURIComponent(id)}/skips`).catch(() => [])
  if (item !== it || !found.length) return
  if (it.kind === 'episode') {
    const all = await backend.episodes(it.series.id).catch(() => [])
    if (item !== it) return
    next = all.findIndex((e) => e.id === it.episode.id) < all.length - 1
  }
  skips = found
}

function look () {
  const s = playerStore.get()
  // (only once it really plays: the server then knows what is in the file)
  if (s.item !== item && (!s.item || s.status === 'playing')) {
    item = s.item
    skips = []
    if (item) void load(item)
  }
  const how = settingsStore.get().skipIntros
  let now = how === 'off' || s.item !== item || s.status === 'loading' ? undefined : partAt(skips, s.position)
  // Nothing comes after it: then there is nothing to skip to
  if (now?.last && !next) now = undefined
  // (keeping in step with another device, that is for the other one to do)
  if (now && how === 'auto' && !player.led && now.kind !== 'credits' && !done.has(now) && s.status === 'playing') {
    done.add(now)
    player.seek(now.to)
    return
  }
  if ((now ?? null) === skipStore.get().now) return
  clearTimeout(timer)
  skipStore.set({ now: now ?? null, next: !!now?.last, fresh: !!now })
  if (now) timer = setTimeout(() => skipStore.set({ fresh: false }), FRESH)
}
playerStore.subscribe(look)

/** Does what the button says. False when there is none. */
export function skipNow (): boolean {
  const { now, next } = skipStore.get()
  if (!now) return false
  skipStore.set({ now: null })
  if (next) player.finish()
  else player.goTo(now.to)
  return true
}
