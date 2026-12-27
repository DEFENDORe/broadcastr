// What each player reads of a provider's film: its lane. A lane has the one reader (filmReader.ts), and with it
// the provider's stream, for everything that player asks for of the film at once; it outlives a request, and
// gives its stream to whoever else needs it while nobody reads. Watching together, the devices have one stream
// between them: whoever asked first has the reader, and the others read through it.

import { keepsFilms } from './filmKept'
import { setTimeout as sleep } from 'node:timers/promises'
import type { App } from '../app'
import type { Slot } from '../net/limiter'
import { FilmReader } from './filmReader'
import { guestSlot, readerFor, readerOf } from './oneConnection'
import { HandedOn } from './handedOn'

/** While a provider says that all its streams are in use, it is asked for this much longer (ms, one after another) */
const PATIENCE = [4000]
/** So long does a device that keeps in step wait for the one that leads to have the film, which it then shares (ms) */
const LEADER_FIRST = 5000
/** An ffmpeg that read along has ended: its player may be back with another (ms) */
const GUEST_GONE = 10_000

export interface Lane {
  /** Which player's it is */
  key: string
  sourceId: string
  /** The device whose player it is; none: it reads through another one's reader */
  device?: string
  reader: FilmReader
  slot?: Slot
  /** The open requests: what to do for each once there is a stream, and whose it is */
  open: Map<() => void, { key: string, device?: string }>
  ending?: ReturnType<typeof setTimeout>
  end: () => void
}

/** What a lane has to know of a film */
interface Film { id: string, sourceId: string, input: string, title: string }

export class FilmLanes {
  private lanes = new Map<string, Lane>()
  /** Watching together (set by the server: data/remotes.ts): the device this one keeps in step with, if any */
  leaderOf: (device?: string) => string | undefined = () => undefined
  /** …everybody else who watches the same together, the one that leads first */
  others: (device?: string) => string[] = () => []
  /** …and whether that one is just now asking for this film */
  opening: (leader: string, id: string) => boolean = () => false

  private handedOn = new HandedOn()

  constructor (private app: App) {}

  /**
   * A film was looked into over this stream because somebody pressed Play on it: it stays open for the player on that
   * device. Not if there is nobody to keep it for, or somebody waits for a stream: then it goes back.
   */
  handOn (slot: Slot, device: string | undefined) {
    const reader = readerOf(slot)
    if (!device || !reader || reader.closed || this.app.limiter.wanted(slot.sourceId)) slot.release()
    else this.handedOn.keep(device, slot, reader)
  }

  /** What was kept open for this device of this film, if anything; from now on it is `label` that has it */
  handed (device: string | undefined, film: string, label: string) {
    const h = this.handedOn.take(device, film)
    if (!h) return undefined
    h.slot.rename(label, 'vod')
    h.reader.patience = PATIENCE
    return h
  }

  /** What another device that watches along reads this film through: its lane, or the reader its ffmpeg has */
  private shared (device: string | undefined, film: string): { lane?: Lane, reader: FilmReader } | undefined {
    for (const d of this.others(device)) {
      const lane = [...this.lanes.values()].find((l) => l.device === d && l.reader.film === film && !l.reader.closed)
      const reader = lane?.reader ?? readerFor(d, film)
      if (reader) return { lane, reader }
    }
    return undefined
  }

  /**
   * A device that keeps in step asks for a film the one that leads is still asking for: first the one that leads,
   * then this one through its reader. The other way round it had the provider's only stream, and the one that leads
   * was refused.
   */
  async leaderFirst (device: string | undefined, it: Film, signal?: AbortSignal) {
    const leader = this.leaderOf(device)
    if (!leader) return
    const until = Date.now() + LEADER_FIRST
    while (!this.shared(device, it.input) && this.opening(leader, it.id) && Date.now() < until) {
      await sleep(100, undefined, { signal })
    }
  }

  /**
   * The lane a request is answered from: the player's own (`key`), a new one when it has gone on to another film,
   * or that of a device it watches together with. Those are at the same place in it, which is what a reader is good
   * at, and where a provider allows one stream there is no other way for all of them to have the film.
   */
  laneFor (key: string, device: string | undefined, it: Film, who?: string): Lane {
    const had = this.lanes.get(key)
    const mine = had?.reader.film === it.input && !had.reader.closed ? had : undefined
    // Provider: another film on the same player ends the last one (single-connection accounts)
    if (!mine) this.leave(had)
    const theirs = this.shared(device, it.input)
    // (the one that leads keeps what it has, unless only the other one has a stream)
    const stay = mine && (!theirs || (!this.leaderOf(device) && (!!mine.slot || !theirs.lane?.slot)))
    if (stay || (mine && mine.reader === theirs?.reader)) return mine
    if (theirs) {
      this.leave(mine)
      return theirs.lane ?? this.guestLane(key, it.sourceId, theirs.reader)
    }
    return this.newLane(key, it.sourceId, it.input, `${who ?? 'someone'}: ${it.title}`, device)
  }

  /**
   * Somebody reads from a lane now, until what is returned is called. `open`: what to do once there is a stream.
   * `backIn`: how long the lane then waits for them to come back (ms). A player that skips does so in a moment.
   */
  enter (lane: Lane, by: { key: string, device?: string }, backIn: number, open: () => void = () => undefined) {
    lane.open.set(open, by)
    clearTimeout(lane.ending)
    return () => {
      if (!lane.open.delete(open) || lane.open.size) return
      // Until then whoever else needs the stream may have it (quietFilms)
      if (this.app.limiter.wanted(lane.sourceId)) lane.end()
      else lane.ending = setTimeout(() => lane.end(), backIn)
    }
  }

  /** This player has closed its film, or goes on to something else */
  end (userId: string, lane: string) {
    const mine = this.lanes.get(`${userId}:${lane}`)
    this.leave(mine)
    return mine ? 1 : 0
  }

  /** Its player is done with it. The one that leads may be reading through it: then it is that one's from now on. */
  private leave (lane: Lane | undefined) {
    if (!lane) return
    const leader = this.leaderOf(lane.device)
    const by = leader && [...lane.open.values()].find((o) => o.device === leader)
    if (!by) { lane.end(); return }
    this.lanes.delete(lane.key)
    this.lanes.get(by.key)?.end()
    lane.key = by.key
    lane.device = by.device
    this.lanes.set(lane.key, lane)
  }

  /** The one that leads goes on to something else (`input`): what those who follow have open is not in its way */
  goAlong (devices: string[], input?: string) {
    for (const l of [...this.lanes.values()]) {
      if (l.device && devices.includes(l.device) && l.reader.film !== input) l.end()
    }
  }

  /** A lane for a player that reads through another device's reader: it has no stream, and ending it ends nothing */
  private guestLane (key: string, sourceId: string, reader: FilmReader): Lane {
    const lane: Lane = {
      key,
      sourceId,
      reader,
      open: new Map(),
      end: () => {
        clearTimeout(lane.ending)
        if (this.lanes.get(key) === lane) this.lanes.delete(key)
      },
    }
    this.lanes.set(key, lane)
    return lane
  }

  /**
   * Watching together, on a provider with one stream: ffmpeg reads the film through the reader another device has,
   * whichever way that one plays it, instead of taking a stream of its own (oneConnection.ts). What the first has
   * read is on the disk, so they only meet at the place they all play. Not with nothing kept: then they would pull
   * the one connection to and fro between them.
   */
  guest (device: string | undefined, it: Omit<Film, 'id'>) {
    const theirs = keepsFilms() ? this.shared(device, it.input) : undefined
    if (!theirs) return undefined
    const slot = guestSlot(theirs.reader, { sourceId: it.sourceId, label: it.title })
    // (somebody reads there as long as this ffmpeg runs: a browser hangs up whenever it has enough in hand, and the
    // reader went with it, under the other device's film)
    const by = { key: `guest:${device}:${it.input}`, device }
    if (theirs.lane) slot.onRelease(this.enter(theirs.lane, by, GUEST_GONE))
    return slot
  }

  private newLane (key: string, sourceId: string, film: string, label: string, device?: string): Lane {
    const handed = this.handed(device, film, label)
    const lane: Lane = {
      key,
      sourceId,
      device,
      open: new Map(),
      slot: handed?.slot,
      reader: handed?.reader ?? new FilmReader(film, async (signal) => {
        const slot = await this.app.limiter.acquire(sourceId, label, {
          timeout: 6000,
          kind: 'vod',
          // (skipped on while it waited: out of the queue, or the next one waits for this one's turn as well)
          signal,
          soon: true,
        })
        // (this player has asked for something else meanwhile, or gone)
        if (signal.aborted || this.lanes.get(lane.key) !== lane) {
          slot.release()
          throw new DOMException('No longer wanted', 'AbortError')
        }
        lane.slot = slot
        for (const open of lane.open.keys()) open()
        return slot
      }, PATIENCE),
      end: () => {
        clearTimeout(lane.ending)
        if (this.lanes.get(lane.key) === lane) this.lanes.delete(lane.key)
        lane.reader.close()
        lane.slot?.release()
      },
    }
    this.lanes.set(key, lane)
    return lane
  }

  /** Films no player is reading just now: their streams are for whoever asks (see Tuners.yielding) */
  readonly quietFilms = {
    using: (sourceId: string) => this.handedOn.using(sourceId) || this.quiet(sourceId).length > 0,
    giveWay: (sourceId: string, login?: number) => {
      if (this.handedOn.giveWay(sourceId, login)) return true
      const lane = this.quiet(sourceId, login)[0]
      lane?.end()
      return !!lane
    },
  }

  private quiet (sourceId: string, login?: number) {
    return [...this.lanes.values()].filter((l) =>
      l.sourceId === sourceId && l.slot && !l.open.size && (login === undefined || l.slot.login === login))
  }
}
