// This device as the one that is driven: it does what another device of the same profile asks (a
// phone used as its remote, or "play this over there"), and tells what its player is doing, so the
// other one can show it. The other side is app/remotes.ts; the words are in core/src/remote.ts.

import { positionNow, type RemoteCommand, type RemoteItem, type RemoteState } from '@broadcastr/core/remote'
import { backend } from '../backend'
import { post } from '../backend/http'
import { channelsFor } from '../data/queries'
import type { Channel } from '@broadcastr/core/types'
import { isCouch } from '../input/couch'
import { distantKey } from '../input/distant'
import { typingStore } from '../input/keyboard'
import { usingController } from '../input/mode'
import { enterPage } from '../input/spatial'
import { errMsg } from '@broadcastr/core/lib/util'
import { itemSub } from '../player/about'
import { reachNow, seekOnBar } from '../player/bar'
import { leaveFull, player } from '../player/controller'
import { itemId, itemTitle, playerStore, watching, type PlayItem } from '../player/state'
import { partLabel } from '../player/SkipButton'
import { skipNow, skipStore } from '../player/skips'
import { wakeUp } from '../player/sleep'
import { inFront, onShellMessage } from '../shell/shell'
import { toast } from './state'
import { navigate } from './nav'
import { itemRef, onOthers, remotesStore, stopDriving } from './remotes'
import { listIs } from '../player/listGroup'
import { sameChannel } from '../player/trail'

// ---------------------------------------------------------------- Doing what is asked

export function obey (c: RemoteCommand, by: string) {
  switch (c.do) {
    case 'tap': case 'hold': case 'up':
      if (c.key !== 'search' && c.key !== 'video') distantKey(c.do, c.key)
      else if (c.do === 'tap') (c.key === 'search' ? search : picture)()
      break
    case 'text': {
      const box = typingStore.get().open
      box?.type(c.text)
      if (c.done) box?.done()
      break
    }
    case 'player':
      control(c)
      break
    case 'play':
      void start(c.item, c.at, by)
      break
  }
}

function control ({ what, by = 0, to = 0 }: RemoteCommand & { do: 'player' }) {
  switch (what) {
    case 'toggle': player.togglePlay(); break
    case 'play': case 'pause': player.run(what === 'play'); break
    case 'stop': player.stop(); break
    case 'skip': player.skip(by); break
    case 'seek': if (playerStore.get().live) seekOnBar(to); else player.goTo(to); break
    case 'volume': player.volumeStep(by > 0 ? 1 : -1); break
    case 'mute': player.setMuted(to > 0); break
    case 'channel':
      if (playerStore.get().item?.kind === 'episode') void player.episodeStep(by > 0 ? 1 : -1)
      else player.channelStep(by > 0 ? 1 : -1)
      break
    case 'live': player.goLive(); break
    case 'part': skipNow(); break
  }
}

function search () {
  if (playerStore.get().mode === 'full' && playerStore.get().item) leaveFull()
  usingController(true)
  navigate('search')
  if (isCouch()) enterPage()
}

/** The picture over the whole screen, or back to the pages */
function picture () {
  const { item, mode } = playerStore.get()
  if (!item) return
  if (mode === 'full') leaveFull()
  else player.setMode('full')
}

/** What an id stands for, asked of the server like anything else that is played here */
export async function findItem (it: RemoteItem): Promise<PlayItem | undefined> {
  switch (it.kind) {
    case 'live': {
      const channel = await backend.channel(it.id)
      return channel && { kind: 'live', channel }
    }
    case 'movie': {
      const movie = await backend.movie(it.id)
      return movie && { kind: 'movie', movie }
    }
    case 'episode': {
      const [series, episodes] = await Promise.all([backend.series(it.series!), backend.episodes(it.series!)])
      const episode = episodes.find((e) => e.id === it.id)
      return series && episode && { kind: 'episode', episode, series }
    }
    case 'recording': {
      const recording = (await backend.recordings()).find((r) => r.id === it.id)
      return recording && { kind: 'recording', recording }
    }
    case 'catchup': {
      const channel = await backend.channel(it.id)
      const programme = {
        epgKey: channel?.epgKey ?? '',
        start: it.start!,
        stop: it.stop!,
        title: it.title || 'Catch-up',
      }
      return channel && { kind: 'catchup', channel, programme, from: it.from ?? it.start! }
    }
  }
}

/** Two sent one after the other: only the last one plays, whichever is found first */
let asked = 0

async function start (what: RemoteItem, at: number | undefined, by: string) {
  const turn = ++asked
  wakeUp()
  try {
    const item = await findItem(what)
    if (turn !== asked) return
    if (!item) throw new Error('It is no longer in the library or the channel list.')
    // (being driven, it isn't driving anything itself)
    stopDriving()
    const on = watching(playerStore.get())
    if (on && at === undefined && on.kind === item.kind && itemId(on) === itemId(item) && item.kind !== 'catchup') {
      player.setMode('full')
      return
    }
    toast(`${itemTitle(item)}, from ${by}`)
    void player.play(item, { mode: 'full', at, here: true })
    if (item.kind === 'live') void lineup(item, what.group)
  } catch (e) {
    toast(`Could not play what ${by} sent: ${errMsg(e)}`, 'error')
  }
}

/** The channels it was picked from, or else those of its group, so that channel up and down go on from here */
async function lineup (item: PlayItem & { kind: 'live' }, group?: string) {
  const has = (list: Channel[]) =>
    list.some((c) => sameChannel(c, item.channel))
  let key = group
  let list = key ? await channelsFor(key).catch(() => []) : []
  if (!has(list)) {
    key = await backend.channelGroupKey(item.channel)
    list = await channelsFor(key).catch(() => [])
  }
  if (key) listIs(list, key)
  const on = playerStore.get().item
  if (list.length && on?.kind === 'live' && on.channel.id === item.channel.id) playerStore.set({ lineup: list })
}

// ---------------------------------------------------------------- Telling what it does

/** The app is out of sight: Android's Home button */
let gone = false
/** The desktop app's window is closed (or was never opened, when it started with the computer): it isn't listed */
let closed = false
function isClosed (is: boolean) {
  if (closed === is) return
  closed = is
  // (at once: what a page out of sight puts off comes a second or two late)
  if (client !== undefined) say()
}

function now (): RemoteState {
  const p = playerStore.get()
  const typing = typingStore.get().open
  return {
    item: p.item ? itemRef(p.item) : undefined,
    title: p.item ? itemTitle(p.item) : '',
    sub: p.error || (p.item ? itemSub(p.item) : ''),
    status: p.item ? p.status : 'idle',
    live: p.live,
    timeshift: p.timeshift,
    atLive: p.atLive,
    position: p.position,
    from: p.timeshift ? (p.live && reachNow()?.min) || p.bufferStart : 0,
    to: p.timeshift ? p.liveEdge : p.duration,
    volume: p.volume,
    muted: p.muted,
    full: !!p.item && p.mode === 'full',
    hidden: gone || document.visibilityState === 'hidden' || !inFront(),
    closed: closed || undefined,
    part: partLabel(skipStore.get()),
    typing: typing ? { label: typing.label, secret: typing.secret, digits: typing.digits } : undefined,
    stills: p.stills || undefined,
    // (a provider's film has pictures of the parts read here, and only this device knows which those are)
    stillsOf: p.stills && p.stillsOfSeen ? player.seen.all() : undefined,
    // (a channel's line may begin in the archive, of which there are no pictures)
    stillsFrom: p.stills && p.timeshift && p.live ? p.bufferStart : undefined,
  }
}

/** The connection the server knows this page by */
let client: number | undefined
let said: { state: RemoteState, at: number } | null = null
let timer: ReturnType<typeof setTimeout> | undefined
/** At most this often (ms) */
const PACE = 250
/** Off by more than this from where the others take it to be (s), it is told again */
const DRIFT = 2

/** Is there anything to tell that the others can't work out by themselves? */
function news (state: RemoteState) {
  if (!said) return true
  const { state: was, at } = said
  // (the parts that have pictures grow as it plays: told again every twenty seconds or so of that, not each one)
  const rest = (s: RemoteState) => JSON.stringify({
    ...s,
    position: 0,
    from: 0,
    to: s.live ? 0 : s.to,
    stillsFrom: 0,
    stillsOf: s.stillsOf?.map(([a, b]) => [Math.floor(a / 20), Math.floor(b / 20)]),
  })
  if (rest(state) !== rest(was)) return true
  const unit = state.timeshift ? 1000 : 1
  return Math.abs(state.position - positionNow(was, performance.now() - at)) > DRIFT * unit
}

function tell () {
  if (timer || client === undefined) return
  // (that it is closed is said even with nobody there: whoever comes next mustn't see it at all)
  if (!remotesStore.get().devices.length && !closed && !said?.state.closed) return
  if (!news(now())) return
  timer = setTimeout(say, said ? PACE : 0)
}

function say () {
  clearTimeout(timer)
  timer = undefined
  const state = now()
  said = { state, at: performance.now() }
  // (not heard: the next change, or the next connection, says it all again)
  post('/api/remotes/me', { client, state }).catch(() => { said = null })
}

/** Connected for events (again): the server knows nothing of this page yet */
export function connected (id: number) {
  client = id
  said = null
  tell()
}

onOthers(() => { said = null; tell() })
playerStore.subscribe(tell)
skipStore.subscribe(tell)
typingStore.subscribe(tell)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') gone = closed = false
  tell()
})
onShellMessage((message) => {
  if (message === 'gone') gone = true
  if (message === 'here') gone = false
  if (message === 'gone' || message === 'here' || message === 'away') setTimeout(tell)
})
const desktop = window.broadcastrDesktop
desktop?.onHidden?.(() => isClosed(true))
desktop?.onShown?.(() => isClosed(false))
void desktop?.info().then((i) => { if (i.open === false) isClosed(true) })
