// Watching together: this device keeps in step with another one ("Picture here too" on its remote), or leads
// those that keep in step with it. The sums and what is said are in core/src/together.ts;
// the server passes it on (data/remotes.ts).
//
// Whoever follows plays the thing itself, like anything else it plays, and steers its own player: a jump when
// it is far off, then a little faster or slower until the same frame is on both screens at the same moment.
// Where a frame is, is read from the video as it is drawn, where the browser tells (requestVideoFrameCallback).
// What a device can't know is how late its loudspeakers are (a TV's sound processing, Bluetooth): for that
// there is a setting by hand, kept on the device (`nudge`).

import {
  asTheyCount, closeEnough, comparable, dueNow, ENOUGH_SOON, JUMP_SOON, leadAfter, OPENING, openingTakes,
  overtaken, sameItem,
  settled, steer, worthAsking,
  type Beat,
} from '@broadcastr/core/together'
import type { RemoteCommand, RemoteItem } from '@broadcastr/core/remote'
import { errMsg } from '@broadcastr/core/lib/util'
import { enc, post } from '../backend/http'
import { player, SPARE, type PersonDid } from '../player/controller'
import { nativeHlsOnly } from '../player/engines'
import { playerStore, watching } from '../player/state'
import { findItem } from './driven'
import { itemRef, remotesStore } from './remotes'
import { askClock, clockKnown, keepClock, serverNow, videoTime, watchFrames } from './stepClock'
import { hush, togetherStore } from './togetherStore'
import { toast } from './state'

// ---------------------------------------------------------------- Where this player is

/**
 * A player that takes badly to being steered: an iPhone's. A change of speed is heard there, and a jump takes
 * it a second. (The setting is for trying this out on a computer.)
 */
const stiff = () => {
  try { if (localStorage.getItem('bcr.together.stiff') === '1') return true } catch { /* storage off */ }
  return nativeHlsOnly()
}

/**
 * Changes the speed. A little faster or slower is done by playing the sound that much higher or lower, which
 * nobody hears at a few per cent: kept at its pitch, it is cut up and put together again, and that is heard.
 */
function speed (rate: number) {
  const v = player.video
  v.preservesPitch = rate === 1 || Math.abs(rate - 1) > 0.06
  if (v.playbackRate !== rate) v.playbackRate = rate
}

const middle = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1]
/** How far what is on screen is ahead of the server's clock (s), as it was at the last looks */
let offs: number[] = []

/** A look at where the player is. One look wavers, on a phone by a frame or two: what is told is the middle of some */
function sample (now: number) {
  const base = player.sharedBase()
  const v = player.video
  const running = base !== undefined && playerStore.get().status === 'playing' && !v.paused && v.playbackRate === 1
  if (!running || trimUntil || now < steady) { offs = []; return }
  const off = base + videoTime(now) - serverNow(now) / 1000
  // (somewhere else all of a sudden: it jumped, and what was seen before says nothing)
  if (offs.length && Math.abs(off - middle(offs)) > 0.12) offs = []
  offs.push(off)
  if (offs.length > 10) offs.shift()
}

/** The place on the shared clock (s) at `now`; undefined: there is no such clock for what plays */
function ownExact (now: number): number | undefined {
  const base = player.sharedBase()
  if (base === undefined) return undefined
  return offs.length >= 4 ? middle(offs) + serverNow(now) / 1000 : base + videoTime(now)
}

// ---------------------------------------------------------------- Leading

/** The connection the server knows this page by */
let client: number | undefined
/** How many keep in step with this device */
let followers = 0
let beats: ReturnType<typeof setInterval> | undefined
let looks: ReturnType<typeof setInterval> | undefined
let soon: ReturnType<typeof setTimeout> | undefined
let quiet: (() => void) | undefined
/** Said at once, not with the next beat: what plays has changed, or it has gone somewhere else in it */
const atOnce = () => { clearTimeout(soon); soon = setTimeout(() => void beat(), 30) }

/** The server says how many follow this device, and which */
export function followed (by: number, names: string[] = []) {
  followers = by
  player.leads = by > 0
  togetherStore.set({ led: by ? names : [], meeting: by ? togetherStore.get().meeting : false })
  if (by && !beats) {
    watchFrames(true)
    keepClock(true)
    beats = setInterval(() => void beat(), 1000)
    looks = setInterval(() => { const now = performance.now(); sample(now); paced(now) }, 200)
    let was = ''
    // (what plays, or whether it does, has changed: said at once, not a second later)
    quiet = playerStore.subscribe(() => {
      const p = playerStore.get()
      const is = `${p.item ? keyOf(itemRef(p.item)) : ''}|${p.status}`
      if (is === was) return
      was = is
      atOnce()
    })
    // (a skip within what it has in hand changes nothing but the place)
    player.video.addEventListener('seeked', atOnce)
    void askClock().then(beat)
  } else if (!by && beats) {
    clearInterval(beats)
    clearInterval(looks)
    beats = undefined
    pace = null
    if (!togetherStore.get().with) { trimUntil = 0; speed(1) }
    quiet?.()
    quiet = undefined
    player.video.removeEventListener('seeked', atOnce)
    settle()
  }
}

/** This device leads, and has had enough of it: nobody keeps in step with it any more */
export function endFollowers () {
  void post('/api/remotes/followers/end', { client }).catch(() => undefined)
}

async function beat () {
  if (!followers || client === undefined || !clockKnown()) return
  const p = playerStore.get()
  // (a film that has come to its end is still what is on here, and so is one that waits for its provider: whoever
  // follows waits for what comes next, or for it to go on)
  const on = p.item
  const at = performance.now()
  const item = on ? itemRef(on) : undefined
  if (item && on?.kind === 'catchup') item.from = on.programme.start + Math.max(0, p.position) * 1000
  const said: Beat = {
    item,
    playing: !!on && p.status === 'playing' && !player.video.paused,
    loading: (!!on && /loading|buffering|error/.test(p.status)) || undefined,
    position: Math.max(0, p.position),
    timeshift: p.timeshift,
    exact: on ? ownExact(at) : undefined,
    at: serverNow(at),
    stiff: stiff() || undefined,
  }
  await post('/api/remotes/beat', { client, beat: said }).catch(() => undefined)
}

/** Where a device that follows this one is, whose player can't be steered: this one keeps time with it */
let pace: { b: Beat, at: number } | null = null
/** As far as this one goes to meet it (s); and when it has only just begun, on a channel */
const PACED = 2
const JOIN_REACH = 30
/** …and jumps only when it is further off than this (s): people are looking at it. Closer, it is played off */
const GENTLY = 1

export function heardPace (b: Beat) {
  // (one that follows somebody itself, or can't be steered either, stays as it is)
  if (togetherStore.get().with || stiff()) return
  if (overtaken(b, pace?.b)) return
  const at = performance.now()
  // (the first word from it: it has only just begun)
  if (!pace) hurry(at)
  pace = { b, at }
}

function paced (now: number) {
  if (!pace) return
  const v = player.video
  const p = playerStore.get()
  const on = watching(p)
  const base = player.sharedBase()
  const { b } = pace
  const fits = now - pace.at < 4000 && !!on && sameItem(itemRef(on), b.item) && p.status === 'playing'
    && b.playing && b.exact !== undefined && base !== undefined
  if (!fits) {
    // (what it said before the picture here stood still says nothing of where it is after that: jumped to, it was
    // the wrong place. Its next word counts as its first: that is the moment to get in step, and not ten seconds on)
    if (now - pace.at >= 4000 || p.status !== 'playing') pace = null
    trimUntil = 0
    if (v.playbackRate !== 1) speed(1)
    afresh(now + 400)
    meeting(false)
    return
  }
  // Somebody who skips here means it: only a little is made up for, except right after the other has begun
  const reach = b.joining && on!.kind === 'live' ? JOIN_REACH : PACED
  step(base! + videoTime(now) - dueNow(b, serverNow(now), true), true, now, reach, GENTLY)
  // (while it hurries to where a phone is, the picture jumps: people looking at it are told why)
  meeting(inHurry(now))
}
const meeting = (on: boolean) => { if (togetherStore.get().meeting !== on) togetherStore.set({ meeting: on }) }

/** Nothing here needs the frames or the clock any more */
function settle () {
  const busy = !!beats || !!togetherStore.get().with
  if (!busy) { watchFrames(false); keepClock(false) }
}

// ---------------------------------------------------------------- Following

const keyOf = (it: RemoteItem) => `${it.kind}:${it.id}:${it.kind === 'catchup' ? it.start : ''}`

let heard: Beat | null = null
let heardAt = 0
let loop: ReturnType<typeof setInterval> | undefined
/** What was started here for it, the newest first; and the one being looked up or loaded */
let ours: string[] = []
let starting = ''
let startedAt = 0
/** What was measured since the last thing done about it (s; + ahead) */
let errs: number[] = []
/** The speed is changed until then (performance.now()); 0: it isn't */
let trimUntil = 0
/** A jump comes out late by about this much (s), learned from what the last one left */
let lead = 0
/** The last thing done was a jump, and what it left hasn't been looked at yet; and how many left too much */
let jumped = false
let misses = 0
/** How far off it was before that jump: one that only fell short of live did help */
let jumpedFrom = 0
/**
 * …and for that jump the stream was asked for again, which begins a moment late and on the keyframe before: what
 * it left says nothing of how late a jump comes out. Until `patient`, the next one waits for the place to be in
 * hand rather than ask once more (two of those in a row was most of what following a skip took).
 */
let reopened = false
/** …but it says how long that takes (s) */
let opening = OPENING
let patient = 0
const PATIENT = 3000
/** This device's own doing (not the person's), while it is being done */
let own = false
const run = (on: boolean) => { own = true; try { player.run(on) } finally { own = false } }
/** Told to play again: until then it is given time to begin, before it is told once more (performance.now()) */
let begins = 0
const BEGINS = 1500
/** The person here paused or played: until then that stands, and by then the other device has done the same */
let willed = 0
/** What the other device has been told to do and hasn't answered yet */
let asked = 0
let asking: Promise<unknown> = Promise.resolve()
/** The other device does what the person here does (not so once it didn't) */
let drives = true
/** A phone that can't be steered, and the other device keeps time with another one: it gets there by itself */
let alone = false
const ALONE = 0.4
/** Jumps don't land where they are sent (a phone's playlist): none until then */
let noJumps = 0
const NO_JUMPS = 20_000
/** Since when the leader says it isn't playing: a stall of a moment there is no pause here */
let stopped = 0
/** How often a jump was made to get to the frame the leader stands on */
let nearer = 0
const STOPPED_FOR = 700
/** Ahead of the leader with nothing behind to jump back to: standing still until it has caught up */
let holding = false
/** Behind it with nothing ahead to jump to: this much faster, which is as fast as it gets */
const HURRY = 1.1
/** After a jump the player needs a moment before where it is means anything */
let steady = 0
let began = 0
/** A device that can't be steered: until then it has only just begun, and when it last said where it is */
let joinUntil = 0
let pacedAt = 0
const JOINING = 20_000
/** A phone's channel that stood still by itself had too little in hand: from then on it keeps this much more (s) */
const MORE = 2
const MOST = 14
const BESIDE_PHONE = 2.5
let dry = false

/** How long a jump or a start is given (ms); and in a hurry, when it also waits for the jump to be over */
const SETTLE = 1500
const SETTLE_SOON = 700
/**
 * It has only just begun, or somebody skipped: until then (performance.now()) being in step soon counts for
 * more than how the picture looks on the way. It ends when it is in step, and by itself after a while.
 */
let soonUntil = 0
/** …and how many jumps that hurry has had: they land a little beside, so after a few the rest is played off */
let soonJumps = 0
const SOON_FOR = 15_000
const hurry = (now: number) => { soonUntil = now + SOON_FOR; soonJumps = 0; errs = [] }
const inHurry = (now: number) => now < soonUntil
const settleFor = (now: number) => (inHurry(now) ? SETTLE_SOON : SETTLE)
const START = 20_000
/** The server hears this often (ms) that this device still follows, or it is counted out (data/remotes.ts) */
const STILL_THERE = 15_000
let saidSo = 0
/** Nothing has played there for this long (ms): that was it. Hours later nobody expects this device to join in. */
const OVER = 600_000
let idleSince = 0
/** What played here before it followed: that isn't somebody's choice against following */
let before = ''
/** Nothing heard for this long (ms): the device is gone */
const GONE = 90_000

/** One after the other: "no longer that one" overtaken by "now this one" would end the new one */
let telling: Promise<unknown> = Promise.resolve()
function tellFollow (id: string, on: boolean) {
  const said = telling.then(() => post<{ ok: boolean }>(`/api/remotes/${enc(id)}/follow`, { client, on }))
  telling = said.catch(() => undefined)
  return said
}

/** From now on this device shows what that one shows, when it shows it */
export async function follow (d: { id: string, name: string }) {
  if (togetherStore.get().with) unfollow(true)
  heard = null
  ours = []
  starting = ''
  forget()
  stopped = 0
  nearer = 0
  soonUntil = 0
  willed = 0
  drives = true
  alone = false
  began = saidSo = performance.now()
  idleSince = 0
  const now = playerStore.get().item
  before = now ? keyOf(itemRef(now)) : ''
  joinUntil = began + JOINING
  pacedAt = 0
  togetherStore.set({ with: d, state: 'starting', off: null })
  try {
    const r = await tellFollow(d.id, true)
    if (!r.ok) throw new Error('This page has lost its connection to the server. Try again in a moment.')
  } catch (e) {
    // (another device was picked while this one was asked)
    if (togetherStore.get().with?.id !== d.id) return
    toast(errMsg(e), 'error')
    togetherStore.set({ with: null })
    return
  }
  if (togetherStore.get().with?.id !== d.id) return
  watchFrames(true)
  keepClock(true)
  void askClock()
  clearInterval(loop)
  loop = setInterval(keep, 200)
  player.person = person
  player.led = true
  if (togetherStore.get().quiet) hush(true)
}

/** The player is about to be steered for something new: what was learned of it before is forgotten */
function forget () {
  offs = []
  errs = []
  trimUntil = 0
  lead = 0
  jumped = false
  misses = 0
  noJumps = 0
  holding = false
  begins = 0
  reopened = false
  opening = OPENING
  patient = 0
}

/**
 * The person here pauses, skips or picks a place: that is for both. The other device does it, and this one goes
 * along as with anything it does. A pause is done here too, at once: waiting for the other to say so is felt.
 */
function person (did: PersonDid): boolean {
  const d = togetherStore.get().with
  // (nothing plays there: what is done here is for what plays here)
  if (!d || own || !drives || togetherStore.get().state === 'waiting') return false
  const tell = (command: RemoteCommand) => {
    // (one after the other: a pause that overtook the play after it left both standing)
    asked++
    asking = asking.then(() => post(`/api/remotes/${enc(d.id)}`, command)).catch(() => { drives = false })
      .finally(() => { asked--; if (willed) willed = Math.max(willed, performance.now() + 1000) })
  }
  if (did.what === 'play' || did.what === 'pause') {
    const on = did.what === 'play'
    // (what the other one does already, there is nothing to wait for)
    willed = heard?.playing === on ? 0 : performance.now() + 2000
    // (it stood still for the other one to get there: that is looked at again)
    holding = false
    begins = 0
    tell({ do: 'player', what: did.what })
    return false
  }
  tell(did.what === 'skip' ? { do: 'player', what: 'skip', by: did.by }
    : did.what === 'seek' ? { do: 'player', what: 'seek', to: asTheyCount(did.to, heard, playerStore.get().timeshift) }
      : did.what === 'episode' || did.what === 'channel' ? { do: 'player', what: 'channel', by: did.by }
        : { do: 'player', what: 'live' })
  togetherStore.set({ state: 'catching up' })
  return true
}

/** The device this one kept in step with has ended it */
export function unfollowed (device: string) {
  const d = togetherStore.get().with
  if (d?.id !== device) return
  unfollow(true)
  toast(`No longer in step: ${d.name} ended it.`)
}

/** On its own again. `silent`: nobody needs telling */
export function unfollow (silent = false) {
  const was = togetherStore.get().with
  if (!was) return
  clearInterval(loop)
  loop = undefined
  heard = null
  speed(1)
  // (it stood still for the other one to get there, which nobody waits for any more)
  if (holding) run(true)
  player.person = () => false
  player.led = false
  hush(false)
  togetherStore.set({ with: null, off: null })
  settle()
  void tellFollow(was.id, false).catch(() => undefined)
  if (!silent) toast(`No longer in step with ${was.name}.`)
}

// It is part of being that device's remote, and ends with it
remotesStore.subscribe(() => {
  const d = togetherStore.get().with
  if (d && remotesStore.get().driving !== d.id) unfollow(true)
})

/** What the device that leads shows */
export function heardBeat (device: string, b: Beat) {
  if (togetherStore.get().with?.id !== device || overtaken(b, heard)) return
  heard = b
  heardAt = performance.now()
  keep()
}

/** Connected to the server (again): it knows nothing of this page yet */
export function reconnected (id: number) {
  client = id
  const d = togetherStore.get().with
  if (d) void tellFollow(d.id, true).catch(() => { if (togetherStore.get().with?.id === d.id) unfollow() })
}

async function start (b: Beat, name: string) {
  const ref = { ...b.item! }
  const key = keyOf(ref)
  starting = key
  startedAt = performance.now()
  ours = [key, ...ours.filter((k) => k !== key)].slice(0, 3)
  const due = dueNow(b, serverNow(), false)
  if (ref.kind === 'catchup') ref.from = Math.min(ref.stop! - 1000, ref.start! + Math.max(0, due) * 1000)
  const item = await findItem(ref).catch(() => undefined)
  if (starting !== key || !togetherStore.get().with) return
  if (!item) {
    toast(`What plays on ${name} isn't in this profile's library or channel list.`, 'error')
    unfollow(true)
    return
  }
  const p = playerStore.get()
  const film = ref.kind === 'movie' || ref.kind === 'episode'
  const at = film ? Math.max(0, due + (b.playing ? opening : 0)) : undefined
  void player.play(item, { here: true, mode: p.item ? p.mode : 'full', at })
}

/** Something plays here that neither came from there nor was on before: somebody has moved on */
function choseOther () {
  const on = playerStore.get().item
  const mine = on ? keyOf(itemRef(on)) : ''
  if (before !== mine) before = ''
  return !!mine && mine !== before && mine !== starting && !ours.includes(mine)
}

/** Nothing plays there, so nothing here goes by it: skips and the next episode are this device's own again */
function waits () {
  player.led = false
  togetherStore.set({ state: 'waiting', off: null })
}

function keep () {
  const t = togetherStore.get()
  const d = t.with
  if (!d || !clockKnown()) return
  const now = performance.now()
  const b = heard
  if (now - saidSo > STILL_THERE) {
    saidSo = now
    void tellFollow(d.id, true).catch(() => undefined)
  }
  if (!b || now - heardAt > 6000) {
    if (choseOther()) { unfollow(); return }
    if (now - Math.max(heardAt, began) > GONE) { unfollow(); return }
    speed(1)
    if (now - began > 4000) waits()
    return
  }
  sample(now)
  const p = playerStore.get()
  // (not `watching`: what has come to its end here, or failed, is still what this device has on)
  const on = p.item
  const mine = on ? keyOf(itemRef(on)) : ''
  if (!b.item) {
    // It stopped there: what was started here for it stops too
    if (on && ours.includes(mine)) void player.stop()
    else if (choseOther()) { unfollow(); return }
    // (what plays here is told from what somebody picks here only while it is remembered)
    if (!on) ours = []
    starting = ''
    idleSince ||= now
    if (now - idleSince > OVER) { unfollow(true); return }
    waits()
    return
  }
  idleSince = 0
  player.led = true
  const theirs = keyOf(b.item)
  // The other one still waits for its film. It has it first and this one after it: asked for by both at once, a
  // provider that allows one stream gave it to whoever was quicker, and refused the other.
  const film = b.item.kind === 'movie' || b.item.kind === 'episode'
  const loads = film && !!b.loading
  if (!on || !sameItem(itemRef(on), b.item)) {
    const loading = starting === theirs && now - startedAt < START
    if (loading) return
    // Closed here, or something else picked here: that is somebody's own choice
    if (on ? ours.length > 0 && !ours.includes(mine) : ours.includes(theirs)) { unfollow(); return }
    if (loads) { togetherStore.set({ state: 'loading there', off: null }); return }
    togetherStore.set({ state: 'starting', off: null })
    void start(b, d.name)
    return
  }
  if (starting === theirs) {
    player.spare = SPARE
    starting = ''; joinUntil = now + JOINING; hurry(now); afresh(now + SETTLE_SOON)
    // (how long a film takes to begin here is seen from how far off this start was)
    jumped = reopened = film && b.playing
  }
  if (!ours.includes(theirs)) ours = [theirs, ...ours].slice(0, 3)
  const v = player.video
  // It has run to its end here. Gone back in there, it is asked for again; else what comes next comes from there.
  if (!watching(p) && p.status !== 'error') {
    if (!loads && dueNow(b, serverNow(now), false) < p.duration - 5 && film) void start(b, d.name)
    else togetherStore.set({ state: 'waiting', off: null })
    return
  }
  if (p.status === 'loading' || p.status === 'buffering' || p.status === 'error' || p.status === 'idle') {
    if (p.status === 'buffering' && stiff() && !b.stiff && !dry && now > steady && !jumped) {
      dry = true
      player.spare = Math.min(MOST, player.spare + MORE)
    }
    speed(1)
    trimUntil = 0
    noJumps = 0
    afresh(now + settleFor(now))
    if (jumped && p.status === 'loading') { reopened = true; patient = now + PATIENT }
    return
  }
  dry = false
  // (another phone doesn't come to meet it: where that one plays, this one can too)
  if (b.stiff) player.spare = BESIDE_PHONE
  // Paused there is paused here, and the other way round. A stall of a moment there (a channel that waits for
  // its next piece) is no pause: a phone takes long enough over stopping and starting to be heard doing it.
  // Nor is a channel that has to load again there: this one has its picture, and goes on with it. (It used to wait,
  // and when the other one was stuck, neither played.)
  if (b.playing || (b.loading && !film)) stopped = 0
  else stopped ||= now
  const paused = !b.playing && now - stopped > STOPPED_FOR
  if (!b.playing && !paused) {
    if (b.loading && !film) {
      if (holding) { holding = false; run(true); begins = now + BEGINS }
      trimUntil = 0
      speed(1)
      afresh(now + 300)
    }
    return
  }
  if (loads) {
    if (p.status === 'playing') run(false)
    afresh(now + 300)
    togetherStore.set({ state: 'loading there', off: null })
    return
  }
  // (what the person here just did stands until the other device has done it too)
  if (asked || now < willed) return
  willed = 0
  if (b.playing && p.status === 'paused' && !holding) {
    if (now < begins) return
    // (gone somewhere else there meanwhile: there first, and not some seconds of the old place)
    const away = film ? dueNow(b, serverNow(now), false) - player.placeNow() : 0
    if (Math.abs(away) > 2 && went(player.shift(away + lead, false, opening), now)) hurry(now)
    if (playerStore.get().status === 'paused') { run(true); begins = now + BEGINS }
    afresh(now + 500)
    return
  }
  if (paused && p.status === 'playing') { run(false); afresh(now + 300) }

  const base = player.sharedBase()
  const due = serverNow(now)
  const unit = p.timeshift ? 1000 : 1
  // (the player looks where it is twice a second: for its own count, look now)
  const { places, clocks } = comparable(b, p.timeshift)
  const rough = places ? player.placeNow() / unit - dueNow(b, due, false) : NaN
  let err = clocks && b.exact !== undefined && base !== undefined ? base + videoTime(now) - dueNow(b, due, true) : NaN
  // A channel in another quality is another stream with a clock of its own: then the two counts disagree
  // (and some providers count each copy of a programme from nought: then they disagree by less, but they do)
  const apart = b.item.kind === 'catchup' ? 3 : 20
  const exact = Number.isFinite(err) && !(Number.isFinite(rough) && Math.abs(err - rough) > apart)
  if (!exact) err = rough
  if (!Number.isFinite(err)) { speed(1); togetherStore.set({ state: 'close', off: null }); return }
  err -= t.nudge / 1000
  const shown = exact ? Math.round(err * 1000) : null
  if (holding) {
    // (it starts a moment after it is told to: so a little before the other is there)
    if (b.playing && p.status === 'paused' && err > 0.15) {
      togetherStore.set({ state: 'catching up', off: shown })
      return
    }
    holding = false
    if (b.playing) { run(true); begins = now + BEGINS; afresh(now + 800) }
    return
  }
  // Standing still there: the very frame, which a jump or two gets (not more: some players land beside it)
  if (paused) {
    if (now < steady) return
    const beside = exact && Math.abs(err) > 0.04 && nearer < 3
    const far = Math.abs(err) > (exact ? 0.35 : 3) && nearer < 3
    // (a film that would have to be asked for again: only when it is really somewhere else)
    if (beside || far) { nearer++; player.shift(-err, !far); afresh(now + SETTLE) }
    togetherStore.set({ state: beside || far ? 'catching up' : exact ? 'in step' : 'close', off: shown })
    return
  }
  nearer = 0
  // This player can't be steered, and the one that leads can: it comes here. This one only says where it is,
  // and goes there itself when that is too far for the other to come.
  if (stiff() && exact && !b.stiff) {
    // (not in the middle of a jump: where it is then isn't where it will be, and the other one went by that)
    if (now < steady || v.seeking) pacedAt = 0
    else if (now - pacedAt > 1000) sayWhere(now, b.item, p.status === 'playing')
    if (!trimUntil && v.playbackRate !== 1 && v.playbackRate !== HURRY) speed(1)
    const said = look(err, now)
    if (!said) return
    const far = Math.abs(said.off)
    const off = Math.round(said.off * 1000)
    if (far <= PACED) joinUntil = 0
    // (the other device comes this far to meet it; not at all when it keeps time with another phone)
    const live = b.item.kind === 'live'
    const reach = alone ? ALONE : live && now < joinUntil ? JOIN_REACH : PACED
    if (far <= reach) {
      if (v.playbackRate !== 1) speed(1)
      const there = alone || far < closeEnough(said.wavers) + 0.02
      togetherStore.set({ state: there ? 'in step' : 'catching up', off })
      return
    }
    togetherStore.set({ state: 'catching up', off })
    if (now > noJumps && went(player.shift(-said.off + lead, now < patient, opening), now)) return
    if (now < patient && !(film && said.off > 0)) return
    // (nearer to live than this phone can be: it stays where it is, and the other one comes back to it)
    if (live && said.off < 0 && !alone) { joinUntil = now + JOINING; return }
    elsewise(said.off, p.status === 'playing')
    return
  }
  const did = step(err, exact, now)
  if (!did.said) {
    if (did.trimming) togetherStore.set({ state: 'catching up' })
    return
  }
  const off = exact ? Math.round(did.said.off * 1000) : null
  if (did.stuck) elsewise(did.said.off, p.status === 'playing')
  togetherStore.set({ state: !exact ? 'close' : did.near ? 'in step' : 'catching up', off })
}

/** A jump was made, if it was. True: then it is waited for. */
function went (how: ReturnType<typeof player.shift>, now: number): boolean {
  if (!how) return false
  jumped = true
  reopened = how === 'again'
  if (reopened) patient = now + PATIENT
  afresh(now + settleFor(now))
  return true
}

/** Nothing to jump to. Ahead of it: stand still until it is here. Behind it: hurry after it. */
function elsewise (off: number, playing: boolean) {
  if (off > 0) {
    holding = true
    if (playing) run(false)
  } else if (player.video.playbackRate !== HURRY) speed(HURRY)
}

/** Says where this player is, to the device that leads */
function sayWhere (now: number, item: RemoteItem, playing: boolean) {
  pacedAt = now
  const exact = ownExact(now)
  if (exact === undefined) return
  const p = playerStore.get()
  const said: Beat = {
    item,
    playing,
    position: Math.max(0, p.position),
    timeshift: p.timeshift,
    // (where it is to be, for its sound to come at the right moment)
    exact: exact - togetherStore.get().nudge / 1000,
    at: serverNow(now),
    stiff: true,
    joining: now < joinUntil || undefined,
  }
  // (the other device keeps time with one phone: if that is another one, this one gets there by itself)
  void post<{ kept?: boolean }>('/api/remotes/pace', { client, beat: said })
    .then((r) => { alone = r.kept === false }, () => undefined)
}

/** What a run of looks says (null: not yet), and what the last jump left */
function look (err: number, now: number) {
  // (a jump that isn't over yet says nothing of where the player will be)
  if (now < steady || player.video.seeking) { errs = []; return null }
  // Somewhere else all of a sudden: somebody skipped there. What was seen before says nothing, and a second
  // look that says the same starts the hurry
  if (errs.length && Math.abs(err - errs[errs.length - 1]) > 0.5) errs = []
  errs.push(err)
  if (errs.length === 2 && Math.abs(err) > 0.5 && !inHurry(now)) { soonUntil = now + SOON_FOR; soonJumps = 0 }
  const said = settled(errs, inHurry(now) ? ENOUGH_SOON : undefined)
  if (!said) return null
  errs = []
  // (how late a jump comes out here, and whether jumps land at all)
  if (jumped) {
    jumped = false
    // (not after the stream was asked for again: that one began late and early at once)
    if (reopened) opening = openingTakes(opening, said.off)
    else {
      lead = leadAfter(lead, said.off)
      misses = Math.abs(said.off) > 1 && Math.abs(said.off) > Math.abs(jumpedFrom) * 0.7 ? misses + 1 : 0
      if (misses >= 2) { misses = 0; noJumps = now + NO_JUMPS }
    }
    reopened = false
  }
  jumpedFrom = said.off
  return said
}

/**
 * Steers this player by how far off it is (`err`, s; + ahead): a jump, or the speed changed once and held.
 * `reach`: further off than this, nothing is done here. `stuck`: it should jump and can't.
 */
function step (err: number, exact: boolean, now: number, reach = Infinity, jumpOver?: number): {
  said?: { off: number, wavers: number }
  trimming?: boolean
  near?: boolean
  stuck?: boolean
} {
  const v = player.video
  // The speed is changed for as long as was worked out, and nothing is measured meanwhile
  if (trimUntil) {
    // (unless it is far off all at once: somebody skipped, and that doesn't wait for this to be over)
    if (now < trimUntil && Math.abs(err) < 1.5) return { trimming: true }
    trimUntil = 0
    speed(1)
    afresh(now + 400)
    return {}
  }
  const said = look(err, now)
  if (!said) return {}
  if (Math.abs(said.off) > reach) {
    if (v.playbackRate !== 1) speed(1)
    // (the other one comes here by itself, and lands a little beside: that is then closed soon)
    hurry(now)
    return { said }
  }
  const soon = inHurry(now)
  const to = steer(said.off, exact, said.wavers, soon && soonJumps < 3 ? JUMP_SOON : jumpOver, soon)
  if ('jump' in to) {
    // (just asked for again, and a little beside: the place is in hand in a moment, and worth waiting for)
    if (now > noJumps && went(player.shift(-said.off + lead, now < patient, opening), now)) {
      soonJumps++
      return { said }
    }
    // (a film that can't jump by a little plays that off, and ahead of the other one it waits at once: neither gets any
    // better with what is in hand)
    const film = /movie|episode/.test(playerStore.get().item?.kind ?? '')
    if (film && exact && said.off < 0 && !worthAsking(-said.off)) {
      speed(HURRY)
      trimUntil = now - said.off / (HURRY - 1) * 1000
      return { said, trimming: true }
    }
    return now < patient && !(film && said.off > 0) ? { said } : { said, stuck: true }
  }
  if (to.for) {
    speed(to.rate)
    trimUntil = now + to.for
    return { said, trimming: true }
  }
  soonUntil = 0
  if (v.playbackRate !== 1 && v.playbackRate !== HURRY) speed(1)
  if (v.playbackRate === HURRY && Math.abs(said.off) < 0.35) speed(1)
  return { said, near: exact && Math.abs(said.off) < closeEnough(said.wavers) }
}

/** Nothing is judged until then: what was measured before no longer holds */
function afresh (at: number) {
  steady = at
  errs = []
}
