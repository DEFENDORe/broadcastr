// What was read of a provider's films lately, kept in memory. Every time ffmpeg starts in a film, for each skip,
// it reads its beginning and its index again, each over a connection of its own, before it goes to the place that
// was asked for. With those at hand, only that place is left to ask the provider for.

import { HOUR } from '@broadcastr/core/lib/util'
import { forgetKept } from './filmKept'

const MB = 1024 * 1024
/** The longest stretch worth keeping: the index of a very long film. More than that is the film being played. */
export const LONGEST_PIECE = 12 * MB
/** For all films together; what wasn't used for longest goes first */
const ROOM = 48 * MB
/** Nothing read for this long: nobody is watching one any more */
const FORGET_AFTER = 3 * HOUR

interface Piece { at: number, data: Buffer, used: number }
interface Film { size: number, type: string, pieces: Piece[] }

/** By the film's address */
const films = new Map<string, Film>()
let uses = 0
let forgetting: ReturnType<typeof setTimeout> | undefined

/** How long a film is (bytes) and what kind of file, if something of it is known */
export const knownFilm = (film: string): { size: number, type: string } | undefined => films.get(film)

/** The provider said how long it is, and gives any part of it */
export function noteFilm (film: string, about: { size: number, type: string }) {
  if (!films.has(film)) films.set(film, { ...about, pieces: [] })
  clearTimeout(forgetting)
  forgetting = setTimeout(() => films.clear(), FORGET_AFTER)
  forgetting.unref()
}

/** What is known of a film from `at` on: as much as there is in one piece */
export function pieceFrom (film: string, at: number): Buffer | undefined {
  let best: Piece | undefined
  for (const p of films.get(film)?.pieces ?? []) {
    if (p.at <= at && endOf(p) > at && (!best || endOf(p) > endOf(best))) best = p
  }
  if (!best) return undefined
  best.used = ++uses
  return best.data.subarray(at - best.at)
}

/** Keeps a stretch of a film of this size (bytes) that was read from `at` on */
export function keepPiece (film: string, size: number, at: number, read: Uint8Array[]) {
  const data = Buffer.concat(read)
  const known = films.get(film)
  if (!data.length || data.length > LONGEST_PIECE || known?.size !== size) return
  const piece = { at, data, used: ++uses }
  if (known.pieces.some((p) => p.at <= at && endOf(p) >= endOf(piece))) return
  known.pieces = [...known.pieces.filter((p) => p.at < at || endOf(p) > endOf(piece)), piece]
  makeRoom()
}

/** It isn't the same file any more: what was kept of the other one on the disk is no use either */
export const forgetFilm = (film: string) => { films.delete(film); forgetKept(film) }

const endOf = (p: Piece) => p.at + p.data.length

function makeRoom () {
  const all = [...films.values()].flatMap((f) => f.pieces).sort((a, b) => a.used - b.used)
  let taken = all.reduce((n, p) => n + p.data.length, 0)
  const gone = new Set<Piece>()
  for (const p of all) {
    if (taken <= ROOM) break
    gone.add(p)
    taken -= p.data.length
  }
  if (!gone.size) return
  for (const [name, f] of films) {
    f.pieces = f.pieces.filter((p) => !gone.has(p))
    if (!f.pieces.length) films.delete(name)
  }
}
