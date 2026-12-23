// Live sports state: games for followed leagues + where to watch each one. Polls ESPN while the app is open.

import { createStore, useStore } from '../lib/store'
import { appStore, settingsStore, useSettings } from '../app/state'
import { isHidden, statusOf } from './spoilers'
import { backend } from '../backend'
import type { Game } from '@broadcastr/core/sports/espn'
import type { WatchOption } from '@broadcastr/core/sports/match'
import { errMsg } from '@broadcastr/core/lib/util'

export interface SportsState {
  games: Game[]
  /** Tomorrow and later (e.g. the next UFC card) */
  tomorrow: Game[]
  yesterday: Game[]
  /** From before yesterday: those that can still be watched */
  older: Game[]
  options: Map<string, WatchOption[]>
  /** `${epgKey}|${start}` → game id */
  progGame: Map<string, string>
  /** The same for programmes that show a game that is over, from the archive or once more: no score is shown there */
  replayed: Map<string, string>
  updated: number
  loading: boolean
  error: string | null
  /** Views showing scores right now (Sports view / guide) — faster polling while > 0 */
  watchers: number
}

const sportsStore = createStore<SportsState>({
  games: [],
  tomorrow: [],
  yesterday: [],
  older: [],
  options: new Map(),
  progGame: new Map(),
  replayed: new Map(),
  updated: 0,
  loading: false,
  error: null,
  watchers: 0,
})
export const useSports = <S>(sel: (s: SportsState) => S) => useStore(sportsStore, sel)
export const gameById = (id: string) => {
  const s = sportsStore.get()
  return [s.games, s.tomorrow, s.yesterday, s.older].flatMap((l) => l.find((g) => g.id === id) ?? [])[0]
}

let timer: ReturnType<typeof setTimeout> | null = null
let running = false
/** Which where-to-watch part is in the store (the server's tag for it) */
let have = ''

export async function refreshSports () {
  const s = settingsStore.get()
  if (!s.sportsEnabled || !s.sportsScores || !s.sportsLeagues.length) {
    sportsStore.set({
      games: [], tomorrow: [], yesterday: [], older: [],
      options: new Map(), progGame: new Map(), replayed: new Map(), error: null,
    })
    have = ''
    return
  }
  if (running) return
  running = true
  sportsStore.set({ loading: true })
  try {
    // The server fetches scores once for everyone and matches them to your channels. Where each game can be
    // watched is most of its answer and seldom another: it is left out while the one that is here still holds
    const { tag, ...r } = await backend.sports(have)
    have = tag
    sportsStore.set({ ...r, updated: Date.now() })
  } catch (e) {
    sportsStore.set({ error: errMsg(e) })
  } finally {
    running = false
    sportsStore.set({ loading: false })
  }
}


function schedule () {
  if (timer) clearTimeout(timer)
  const st = sportsStore.get()
  const live = st.games.some((g) => g.state === 'in')
  // Fast while someone is looking and games are live; slow otherwise; paused when the tab is hidden
  const ms = document.hidden ? 10 * 60_000 : live && st.watchers > 0 ? 30_000 : live ? 60_000 : 5 * 60_000
  timer = setTimeout(async () => { await refreshSports(); schedule() }, ms)
}

export function startSports () {
  refreshSports().then(schedule)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshSports().then(schedule) })
  // Re-match when guide/channels change
  let lastKey = ''
  appStore.subscribe(() => {
    const v = appStore.get().versions
    const key = [v.channels, v.epg, v.chanPrefs].join('.')
    if (key !== lastKey) { lastKey = key; if (sportsStore.get().updated) setTimeout(() => refreshSports(), 2000) }
  })
  settingsStore.subscribe(() => {
    const k = settingsStore.get().sportsLeagues.join(',')
      + settingsStore.get().sportsScores
      + settingsStore.get().sportsEnabled
    if (k !== leaguesKey) { leaguesKey = k; refreshSports().then(schedule) }
  })
}
let leaguesKey = ''

/** Other leagues are followed, or scores were turned on, and that is saved: asked for (again, if it was busy) */
export function followLeagues () {
  const busy = running
  void refreshSports().then(() => { if (busy) setTimeout(followLeagues, 500); else schedule() })
}

/** Call from views that show scores; returns a cleanup. */
export function watchSports () {
  sportsStore.set((s) => ({ watchers: s.watchers + 1 }))
  if (Date.now() - sportsStore.get().updated > 25_000) refreshSports().then(schedule)
  return () => sportsStore.set((s) => ({ watchers: Math.max(0, s.watchers - 1) }))
}

/** Which games' scores this person has hidden */
export function useHidden () {
  const spoilerFree = useSettings((s) => s.spoilerFree)
  const spoilerDays = useSettings((s) => s.spoilerDays)
  return (g: Game) => isHidden(g, { spoilerFree, spoilerDays })
}

/** Short score text for badges. `hidden`: without the score. */
export function scoreLine (g: Game, hidden: boolean) {
  if (g.fights) {
    const name = (g.title ?? '').replace(/:.*/, '')
    const m = g.fights[0]
    if (g.state === 'pre') {
      return `${name} · ${m.a.nickname} vs ${m.b.nickname} · ${new Date(g.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    }
    if (hidden || g.state === 'in') {
      return `${name} · ${g.state === 'in' ? 'LIVE' : 'Final'}${!hidden && g.state === 'in' ? ' · ' + g.detail : ''}`
    }
    const w = m.a.winner ? m.a : m.b.winner ? m.b : null
    return w ? `${name} · ${w.nickname} def. ${(w === m.a ? m.b : m.a).nickname}` : `${name} · Final`
  }
  if (g.state === 'pre') {
    return `${g.away.abbr || g.away.short} @ ${g.home.abbr || g.home.short} · ${new Date(g.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
  }
  if (hidden) return `${g.away.abbr} @ ${g.home.abbr} · ${g.state === 'in' ? 'LIVE' : statusOf(g, hidden)}`
  return `${g.away.abbr} ${g.away.score ?? ''}–${g.home.score ?? ''} ${g.home.abbr} · ${g.detail}`
}
