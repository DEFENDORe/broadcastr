// A provider's film for ffmpeg to read, over one connection. ffmpeg jumps about in a file: to the index at its
// end, to the place that was asked for. It opens the connection for the next place before it lets go of the last
// one, and a provider that means it when it says one stream refuses that: then nothing came, and no error either.
// So ffmpeg reads the film from here, on this computer, and here the last connection is closed first. What it
// reads every time it starts is remembered, and the provider only asked for the rest (sendFilm.ts).

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { Slot } from '../net/limiter'
import { NotTheFilm, noAnswer } from './askFilm'
import { FilmReader } from './filmReader'
import { sendFilm } from './sendFilm'

/**
 * ffmpeg was given all that is remembered from some place on. Last time it went elsewhere from there, and will
 * again in a moment; only if it stays this long (ms) does it want more, and the provider is asked. Before it
 * goes to a place in the middle it may have an index of some size to take in; at the start it hasn't.
 */
const STAYS = { start: 100, middle: 400 }

/**
 * `address`: for the login of its slot.
 * `begun`: ffmpeg has some of it.
 * `itself`: ffmpeg has to fetch this one itself after all.
 */
interface Film {
  address: string
  slot: Slot
  /** The device whose player this is for */
  device?: string
  /** It reads through another one's reader (watching together), which is not its own to close */
  guest?: boolean
  reader: FilmReader
  stays: number
  lost?: () => void
  open?: AbortController
  begun?: boolean
  itself?: boolean
}
/** What each stream is read through: one that is handed on from ffprobe to a player brings what it has read */
const readers = new WeakMap<Slot, FilmReader>()
export const readerOf = (slot: Slot): FilmReader | undefined => readers.get(slot)

/** By the key in their address here, which nobody can guess */
const films = new Map<string, Film>()
let port: Promise<number> | undefined

/**
 * Where ffmpeg finds a provider's film (`address`, for this slot's login), until the slot is given back.
 * `t`: the place it will start from, in seconds.
 * `lost`: ffmpeg has some of the film, and the provider won't give the rest. It goes on all the same, with what is
 * remembered: the beginning, then the last seconds, and that is the film. So whoever started it has to stop it.
 */
export async function overOneConnection (
  slot: Slot,
  address: string,
  t = 0,
  lost?: () => void,
  device?: string
): Promise<string> {
  const shared = guestReader(slot)
  const had = readerOf(slot)
  const film: Film = {
    address: slot.url(address),
    slot,
    device,
    guest: !!shared,
    reader: shared ?? (had?.film === address && !had.closed ? had
      : new FilmReader(address, () => Promise.resolve(slot))),
    stays: t > 0 ? STAYS.middle : STAYS.start,
    lost,
  }
  const at = /^https?:/i.test(address) && URL.canParse(film.address) && await (port ??= listen()).catch(() => 0)
  if (!at) return film.address
  const key = randomBytes(16).toString('hex')
  films.set(key, film)
  if (!shared) readers.set(slot, film.reader)
  slot.onRelease(() => { films.delete(key); film.open?.abort(); if (!film.guest) film.reader.close() })
  // (the name of the file helps ffmpeg to tell what it is)
  const name = new URL(film.address).pathname.split('/').pop() || 'film'
  return `http://127.0.0.1:${at}/${key}/${name}`
}

/**
 * Watching together, where a provider allows one stream: a device that keeps in step with another reads the film
 * through that one's reader. The two are at the same place in it, and what the first has read is on the disk
 * (filmKept.ts), so there is one connection for both. This stands in for the slot such a device would otherwise
 * take: nothing is asked of the provider for it, and giving it back gives nothing back.
 */
export type GuestSlot = Slot & { reader: FilmReader }
export function guestSlot (reader: FilmReader, of: { sourceId: string, label: string }): GuestSlot {
  const after: (() => void)[] = []
  let given = false
  return {
    reader,
    sourceId: of.sourceId,
    label: of.label,
    login: 0,
    soon: false,
    release: () => { if (!given) { given = true; for (const fn of after.splice(0)) fn() } },
    onRelease: (fn) => { if (given) fn(); else after.push(fn) },
    hungUp: () => undefined,
    came: () => undefined,
    rest: () => 0,
    refused: () => undefined,
    note: () => undefined,
    full: () => undefined,
    wasFull: () => false,
    url: (address) => address,
    rename: () => undefined,
  }
}
const guestReader = (slot: Slot) => (slot as Partial<GuestSlot>).reader

/** The reader ffmpeg has of this film for a device's player, if it has one */
export const readerFor = (device: string, address: string): FilmReader | undefined =>
  [...films.values()].find((f) =>
    !f.guest && f.device === device && f.reader.film === address && !f.reader.closed)?.reader

/** A text with the real addresses of the films in it, for telling people what ffmpeg is reading */
export const realAddresses = (text: string) =>
  text.replace(/http:\/\/127\.0\.0\.1:\d+\/([0-9a-f]{32})\/[^\s'"]*/g, (here, key) => films.get(key)?.address ?? here)

function listen () {
  return new Promise<number>((resolve, reject) => {
    const server = createServer((req, res) => { void pass(req, res) })
    server.on('error', (e) => { port = undefined; reject(e) })
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
    server.unref()
  })
}

async function pass (req: IncomingMessage, res: ServerResponse) {
  const film = films.get(req.url?.split('/')[1] ?? '')
  if (!film) { res.writeHead(404).end(); return }
  const { slot } = film
  const sendThere = () => { film.itself = true; res.writeHead(307, { location: film.address }).end() }
  if (film.itself) { sendThere(); return }
  // Wherever it was reading, it is done there, though it hasn't let go yet
  const jumped = !!film.open
  film.open?.abort()
  const ctrl = film.open = new AbortController()
  const { signal } = ctrl
  res.on('close', () => ctrl.abort())
  try {
    await sendFilm(res, {
      reader: film.reader,
      range: req.headers.range,
      signal,
      jumped,
      stays: film.stays,
      guest: film.guest,
      // (what it lists is found from the address it has at the provider)
      playlist: () => { ctrl.abort(); sendThere() },
      onBytes: () => { film.begun = true },
      broken: () => film.lost?.(),
    })
  } catch (e) {
    // (a guest's reader is gone with the device that had it: its player asks for the rest, and gets another)
    const over = film.guest && film.reader.closed
    if (!signal.aborted && film.begun && (over || e instanceof NotTheFilm || noAnswer(e))) film.lost?.()
    if (signal.aborted || res.headersSent || noAnswer(e)) { res.destroy(); return }
    if (e instanceof NotTheFilm) { res.writeHead(e.status).end(); return }
    // (a guest has no stream of its own to fetch it with: whoever it reads with will have met the same)
    if (film.guest) { res.destroy(); return }
    // ffmpeg gets along with servers that Node doesn't (an expired certificate, answers that aren't quite
    // HTTP), and if not it says why
    slot.hungUp()
    setTimeout(sendThere, slot.rest())
  }
}
