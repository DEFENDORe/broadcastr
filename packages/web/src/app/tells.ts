// What this page tells the server's log by itself, to find out afterwards what went wrong on a TV nobody was looking
// at: how each thing it played went (player/diary.ts), faults in the page, and that it had lost the server. It goes to
// the broadcastr server it is on and nowhere else. What a press asked for and the server refused is also said on the
// screen, where the page itself didn't (untold.ts).

import { post } from '../backend/http'
import { Diary, type Told } from '../player/diary'
import { itemId, playerStore } from '../player/state'
import { appStore, toast } from './state'
import { untold } from './untold'

/** So many faults of a page are told: one that comes back with every frame says nothing new */
const MOST = 12
/** Not faults: a request given up, the server out of reach (which is told by itself), a browser's own grumbling */
const NOTHING = /AbortError|aborted|Can't reach the broadcastr server|Failed to fetch|Load failed|ResizeObserver loop|play\(\) request/i

const told = new Set<string>()

/** Something went wrong in the page itself */
function fault (what: string, detail: string) {
  if (NOTHING.test(detail) || told.has(detail) || told.size >= MOST || appStore.get().auth !== 'ok') return
  told.add(detail)
  tellPage(what, detail)
}

export function tellPage (what: string, detail: string) {
  void post('/api/play/problem', { what, detail, kind: 'page' }).catch(() => undefined)
}

/** What was thrown, and where: the first places in our own files */
function said (e: unknown) {
  if (!(e instanceof Error)) return String(e)
  const where = (e.stack ?? '').split('\n').filter((l) => /\.js/.test(l)).slice(0, 2)
    .map((l) => l.trim().replace(/https?:\/\/[^/]+\//, '').replace(/^at /, ''))
  return `${e.name}: ${e.message}${where.length ? ` (${where.join(' < ')})` : ''}`
}

/** `pinAsked`: is somebody being asked for the PIN right now? (Handed in, as what asks leads back here.) */
export function installTells (pinAsked: () => boolean) {
  window.addEventListener('error', (e) => {
    if (e.error || e.message) fault('hit an error', said(e.error ?? e.message))
  })
  // (a controller's and a remote's buttons arrive as keys and clicks too)
  let pressed = -Infinity
  for (const on of ['pointerdown', 'keydown', 'click', 'change']) {
    window.addEventListener(on, () => { pressed = performance.now() }, true)
  }
  window.addEventListener('unhandledrejection', (e) => {
    fault('hit an error', said(e.reason))
    const words = untold({
      reason: e.reason, since: performance.now() - pressed, shown: appStore.get().toast?.text,
    })
    if (words) toast(words, 'error')
  })

  const diary = new Diary()
  // (what it says of itself has gone from the player by the time that something has ended)
  let about = { key: '', kind: '', id: '', how: '', quality: '', size: '' }
  /** One play, however many times it is told of */
  let n = 0
  const page = Math.random().toString(36).slice(2, 10)
  const send = (t: Told) => {
    const { key, ...rest } = t
    const known = about.key === key ? { ...about, key: undefined } : {}
    const body = JSON.stringify({ ...rest, play: `${page}-${n}`, ...known })
    if (t.what === 'ended') n++
    // (`keepalive`: it arrives also when the page is closing)
    void fetch('/api/play/diary', {
      method: 'POST', body, keepalive: true, credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
    }).catch(() => undefined)
  }
  const look = (gone = false) => {
    const s = playerStore.get()
    const id = s.item ? itemId(s.item) : ''
    const key = s.item ? `${s.item.kind} ${id} ${s.item.kind === 'catchup' ? s.item.programme.start : ''}` : null
    const seen = { key: gone ? null : key, status: s.status, waiting: s.waiting, error: s.error, asks: pinAsked() }
    // (what ended is told with what was known of it, before what comes next takes its place)
    const all = diary.look(Date.now(), seen)
    for (const t of all.filter((x) => x.what === 'ended')) send(t)
    if (s.item && key) {
      about = {
        key, kind: s.item.kind, id, how: s.playMode, quality: s.quality,
        size: s.width ? `${s.width} × ${s.height}` : about.key === key ? about.size : '',
      }
    }
    for (const t of all.filter((x) => x.what !== 'ended')) send(t)
  }
  playerStore.subscribe(() => look())
  setInterval(() => { if (playerStore.get().item) look() }, 5000)
  window.addEventListener('pagehide', () => look(true))

  // The server was out of reach: Wi-Fi, mostly, which looks like a fault of the player's
  let lost = 0
  appStore.subscribe(() => {
    const { online } = appStore.get()
    if (!online && !lost && !document.hidden) lost = Date.now()
    if (online && lost) {
      tellPage('had lost the server', `for ${Math.round((Date.now() - lost) / 1000)} s`)
      lost = 0
    }
  })
}
