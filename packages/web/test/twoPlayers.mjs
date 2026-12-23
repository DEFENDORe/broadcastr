// Two pretend devices on one pretend clock, for the tests of watching together: the real code of both
// (app/together.ts) and of the server in between (server/src/data/remotes.ts), with players that do what real ones
// do: take a moment to begin, land a jump beside the place, run dry near live. A minute takes a tenth of a second.

import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const at = (p) => fileURLToPath(new URL(p, import.meta.url))

/** What together.ts takes from the page is handed to it by the device (`env`) */
const STUBS = {
  '../backend/http': 'export const enc = encodeURIComponent; export const post = env.post',
  '../player/controller': 'export const player = env.player; export const SPARE = 6',
  '../player/engines': 'export const nativeHlsOnly = () => env.phone',
  '../player/state': 'export const playerStore = env.playerStore; export const watching = env.watching',
  './driven': 'export const findItem = env.findItem',
  './remotes': 'export const itemRef = (i) => ({ kind: i.kind, id: (i.channel ?? i.movie).id }); export const remotesStore = env.remotesStore',
  './stepClock': `export const askClock = async () => {}; export const clockKnown = () => true
    export const keepClock = () => {}; export const watchFrames = () => {}
    export const serverNow = env.serverNow; export const videoTime = env.videoTime`,
  './state': 'export const toast = env.toast; export const settingsStore = env.settingsStore',
}
const stubs = {
  name: 'stubs',
  setup (b) {
    b.onResolve({ filter: /^\./ }, (a) => (STUBS[a.path] && /\/app\//.test(a.importer) ? { path: a.path, namespace: 'stub' } : null))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: STUBS[a.path], loader: 'js' }))
  },
}
const page = (await esbuild.build({
  stdin: { contents: "export * from './together'; export { togetherStore } from './togetherStore'", resolveDir: at('../src/app'), sourcefile: at('../src/app/page.ts') },
  bundle: true, write: false, format: 'iife', globalName: 'page', plugins: [stubs],
})).outputFiles[0].text
const { Remotes } = await import('data:text/javascript;base64,' + Buffer.from((await esbuild.build({
  entryPoints: [at('../../server/src/data/remotes.ts')], bundle: true, write: false, format: 'esm', platform: 'node',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire('/')" },
})).outputFiles[0].text).toString('base64'))

/** The same numbers every time, so what fails can be looked at */
export function dice (seed) {
  let a = seed
  return () => {
    a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const TICK = 20
const SEGMENT = 2

/** `film`: that is what plays, and it lasts this long (s). `rough`: a network on which some of what is said takes long */
export function world ({ seed = 1, phone = true, leaderPhone = false, film = 0, rough = false } = {}) {
  const roll = dice(seed)
  let now = 1_000_000
  let timers = []
  let n = 0
  const add = (fn, ms, every) => { timers.push({ id: ++n, at: now + ms, fn, every }); return n }
  const drop = (id) => { timers = timers.filter((t) => t.id !== id) }
  const clock = {
    setTimeout: (fn, ms = 0) => add(fn, ms), setInterval: (fn, ms) => add(fn, ms, ms), clearTimeout: drop, clearInterval: drop,
    performance: { now: () => now, timeOrigin: 0 },
  }
  const wire = () => 10 + roll() * 60 + (rough && roll() < 0.06 ? 200 + roll() * 2500 : 0)
  const later = (ms, fn) => new Promise((ok, no) => add(() => { try { ok(fn()) } catch (e) { no(e) } }, ms))

  /** When each channel was opened: nothing older than that is kept */
  const opened = new Map()
  const devices = []
  const pages = []
  /** (what is said down one connection arrives in the order it was said) */
  const tell = (c, e) => {
    // (the list of devices comes by a real clock, at another moment each time, and nobody here reads it)
    if (e.type === 'remotes') return
    const d = devices.find((x) => x.id === c.device)
    d.told = Math.max(now + wire(), (d.told ?? 0) + 0.01)
    add(() => d.hear(e), d.told - now)
  }
  const remotes = new Remotes({
    events: { open: () => pages, to: tell },
    auth: { signedIn: () => true },
  }, { brief: (id) => ({ name: id, kind: 'tv' }) })
  clearInterval(remotes.sweep)

  function device (id, isPhone) {
    const listeners = new Set()
    let state = { item: null, status: 'idle', live: false, timeshift: !isPhone && !film, position: 0, duration: 0, mode: 'full' }
    const set = (p) => { state = { ...state, ...p }; for (const f of [...listeners]) f() }
    const d = {
      id, log: [], jumps: 0, stood: 0, toasts: [], phone: isPhone, place: 0, asked: 0, down: 0, seeks: new Set(), dry: false, busy: 0, base: 0, drift: 0,
    }
    const video = {
      playbackRate: 1, preservesPitch: true, muted: false, paused: true, seeking: false,
      get currentTime () { return d.place },
      addEventListener: (e, f) => { if (e === 'seeked') d.seeks.add(f) }, removeEventListener: (e, f) => d.seeks.delete(f),
    }
    /** A film: from where on it was asked for, and since when. It comes several times as fast as it plays. */
    let from = 0
    let since = 0
    const got = () => Math.min(film, from + Math.max(0, now - since) / 1000 * 4, isPhone ? Infinity : d.place + 30)
    const edge = () => now / 1000 - (isPhone ? 1 : 0)
    /** An iPhone has whole segments, and only once they are written */
    const end = () => (film ? got() : isPhone ? Math.floor(edge() / SEGMENT) * SEGMENT : edge())
    const start = () => film ? from : Math.max(opened.get(state.item?.channel.id) ?? 0, isPhone ? end() - 60 : 0)
    d.end = end
    const jump = (to, takes, lands) => {
      video.seeking = true
      d.busy = now + takes
      d.place = to + lands
      d.log.push([now, 'jump'])
      d.jumps++
    }
    const env = {
      phone: isPhone,
      playerStore: { get: () => ({ ...state, position: isPhone || film ? d.place : d.place * 1000 }), set, subscribe: (f) => { listeners.add(f); return () => listeners.delete(f) } },
      watching: (s) => s.item,
      findItem: (ref) => later(wire(), () => (film ? { kind: 'movie', movie: { id: ref.id } } : { kind: 'live', channel: { id: ref.id } })),
      remotesStore: { get: () => ({ driving: null }), subscribe: () => {} },
      toast: (t) => d.toasts.push(t),
      serverNow: (t = now) => t + d.drift,
      videoTime: () => d.place + (roll() - 0.5) * (isPhone ? 0.05 : 0.01),
      player: {
        video, person: () => false, led: false, spare: 6, elsewhere: () => false,
        sharedBase: () => (state.item && state.status !== 'loading' ? d.base : undefined),
        placeNow: () => (isPhone || film ? d.place : d.place * 1000),
        silence () {},
        play (item, { at } = {}) {
          const id = (item.channel ?? item.movie).id
          if (!opened.has(id)) opened.set(id, now / 1000 - 3)
          d.asked = now
          video.paused = false
          video.playbackRate = 1
          d.busy = 0
          video.seeking = false
          set({ item, status: 'loading', live: !film, duration: film })
          const turn = d.turn = (d.turn ?? 0) + 1
          add(() => {
            if (d.turn !== turn) return
            if (film) { from = d.place = Math.max(0, (at ?? 0) - roll() * 2); since = now } // (from the keyframe before)
            else d.place = Math.max(start(), end() - (isPhone ? 6 : 2 + roll() * 3))
            set({ status: video.paused ? 'paused' : 'playing' })
          }, (isPhone ? 2500 : 700) + roll() * 1500)
        },
        stop () { d.turn = (d.turn ?? 0) + 1; video.paused = true; set({ item: null, status: 'idle' }) },
        togglePlay () { env.player.run?.(video.paused) },
        // (a video says that it has stopped a moment after it was told to, and that it plays once it does: a phone's
        // takes a while over that. Until then it is still shown as it was.)
        run (on) {
          env.player.person({ what: on ? 'play' : 'pause' })
          if (video.paused === !on) return
          video.paused = !on
          const turn = d.told2 = (d.told2 ?? 0) + 1
          d.starts = on ? now + (isPhone ? 200 + roll() * 700 : 30 + roll() * 100) : 0
          add(() => {
            if (turn === d.told2 && state.item && state.status !== 'loading') set({ status: on ? 'playing' : 'paused' })
          }, on ? d.starts - now : 5 + roll() * 20)
        },
        shift (seconds, within = false, opening = 0) {
          const to = d.place + seconds
          if (film) {
            if (to >= start() && to < end() - (isPhone ? 1 : 0.5)) {
              jump(to, isPhone ? 300 + roll() * 700 : 60 + roll() * 150, isPhone ? (roll() - 0.5) * 0.3 : 0)
              return 'there'
            }
            if (within || (seconds <= 1.5 && seconds >= -6)) return false
            env.player.play(state.item, { at: Math.min(film - 3, Math.max(0, to + opening)) })
            return 'again'
          }
          if (isPhone) {
            const goes = Math.max(start() + 0.6, Math.min(to, Math.max(d.place, end() - env.player.spare)))
            if (Math.abs(goes - d.place) < Math.min(1, Math.abs(seconds)) || (goes < d.place) !== (seconds < 0)) return false
            jump(goes, 500 + roll() * 900, (roll() - 0.5) * 0.5)
            return 'there'
          }
          if (to < start() || to > end() - 1.5) return false
          const has = seconds > 0 || seconds > -20
          if (!has && within) return false
          if (has) jump(to, 60 + roll() * 150, 0)
          else { jump(to, 600 + roll() * 900, -roll() * 2); set({ status: 'buffering' }) }
          return has ? 'there' : 'again'
        },
      },
    }
    env.post = (path, body) => later(wire(), () => {
      const [, , , a, b] = path.split('/')
      if (a === 'beat') return { followers: remotes.beat('u', id, body.client, body.beat) }
      if (a === 'pace') return { kept: remotes.pace('u', id, body.client, body.beat) === 'kept' }
      if (a === 'followers') return { ended: remotes.endFollowers('u', id, body.client) }
      if (b === 'follow') return { ok: remotes.follow('u', id, body.client, a, body.on) }
      remotes.send('u', id, a, body)
      return {}
    })
    const it = new Function('env', ...Object.keys(clock), 'document', 'localStorage', 'structuredClone', page + '\nreturn page')(
      env, ...Object.values(clock), { hidden: false, addEventListener () {} }, { getItem: () => null, setItem () {} }, structuredClone)
    /** What a person does on it, or a remote */
    d.skip = (by) => {
      if (env.player.person({ what: 'skip', by })) return
      if (!state.item || state.status === 'loading') return
      if (film) { if (!env.player.shift(by)) env.player.play(state.item, { at: Math.max(0, Math.min(film - 3, d.place + by)) }); return }
      const to = Math.min(end() - (isPhone ? 6 : 2), Math.max(start(), d.place + by))
      jump(to, isPhone ? 900 : 150, 0)
    }
    d.live = () => { if (!env.player.person({ what: 'live' })) d.skip(1e6) }
    d.toggle = () => env.player.togglePlay()
    d.play = () => env.player.run(true)
    d.pause = () => env.player.run(false)
    d.channel = (id) => env.player.play(film ? { kind: 'movie', movie: { id } } : { kind: 'live', channel: { id } })
    d.stall = (ms) => { d.down = now + ms }
    d.hear = (e) => {
      if (e.type === 'beat') it.heardBeat(e.device, e.beat)
      if (e.type === 'pace') it.heardPace(e.beat)
      if (e.type === 'followed') it.followed(e.by, e.names)
      if (e.type === 'unfollowed') it.unfollowed(e.device)
      if (e.type === 'remote' && e.command.do === 'player') {
        const { what, by } = e.command
        if (what === 'toggle') d.toggle()
        if (what === 'play' || what === 'pause') env.player.run(what === 'play')
        if (what === 'skip') d.skip(by)
        if (what === 'live') d.live()
      }
    }
    /** Its connection for events broke and came back */
    d.connect = () => {
      const old = pages.findIndex((p) => p.device === id)
      const was = old >= 0 ? pages.splice(old, 1)[0] : undefined
      const c = { id: ++n, userId: 'u', device: id, token: 'x' }
      if (was) remotes.app.events.onClients(was, false)
      pages.push(c)
      remotes.app.events.onClients(c, true)
      it.reconnected(c.id)
    }
    d.step = () => {
      const s = state.status
      if (video.seeking && now >= d.busy) {
        video.seeking = false
        if (s === 'buffering') set({ status: 'playing' })
        for (const f of [...d.seeks]) f()
      }
      if (!state.item || s === 'loading' || video.paused || video.seeking || now < (d.starts ?? 0)) return
      const left = end() - d.place
      if (now < d.down || (d.dry ? left < (isPhone ? 3 : 0.5) : left < 0.05)) {
        d.dry = true
        d.stood += TICK
        if (s !== 'buffering') set({ status: 'buffering' })
        return
      }
      d.dry = false
      if (s === 'buffering') set({ status: 'playing' })
      d.place += TICK / 1000 * video.playbackRate
    }
    d.state = () => state
    d.rate = () => video.playbackRate
    d.paused = () => video.paused
    d.spare = () => env.player.spare
    d.page = it
    devices.push(d)
    return d
  }
  const tv = device('tv', leaderPhone)
  const other = device('other', phone)
  tv.drift = (roll() - 0.5) * 10
  other.drift = (roll() - 0.5) * 10
  remotes.app.events.onClients ??= () => {}
  tv.connect()
  other.connect()

  const w = {
    tv, other, roll, remotes, now: () => now,
    /** How far the other is ahead of the first (s); undefined: they don't both play the same */
    off () {
      const [a, b] = [tv.state(), other.state()]
      return a.item && (a.item.channel ?? a.item.movie).id === (b.item?.channel ?? b.item?.movie)?.id && a.status === 'playing' && b.status === 'playing'
        ? other.place - tv.place : undefined
    },
    async run (ms, each = () => {}) {
      for (const until = now + ms; now < until;) {
        now += TICK
        for (const t of timers.filter((x) => x.at <= now).sort((a, b) => a.at - b.at)) {
          if (!timers.includes(t)) continue
          if (t.every) t.at += t.every; else drop(t.id)
          t.fn()
        }
        for (const d of devices) d.step()
        // (what was waited for goes on)
        await new Promise((r) => setImmediate(r))
        if (each(w) === false) return false
      }
      return true
    },
    /** How long until they are in step and stay so for three seconds (ms); Infinity: not within `max` */
    async settle (near, max = 40_000) {
      const from = now
      let since = 0
      await w.run(max, () => {
        const off = w.off()
        if (off === undefined || Math.abs(off) > near) since = 0
        else since ||= now
        return !(since && now - since >= 3000)
      })
      return since && now - since >= 3000 ? since - from : Infinity
    },
    close: () => remotes.close(),
  }
  return w
}
