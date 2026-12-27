// The connection a film was looked into over, kept for whoever is about to play it. Play is pressed, ffprobe reads the
// beginning of the film, and a moment later the player asks for what comes right after that. Hung up in between, the
// provider had to be left alone for a while and asked anew: a second and a half in which nothing was seen. So the
// connection stays, with what it has read, for as long as a player takes to ask.

import type { Slot } from '../net/limiter'
import type { FilmReader } from './filmReader'

/** A player that was told how a film is played asks for it at once; one that doesn't within this time (ms) won't */
const KEPT_MS = 6000

interface Handed { device: string, slot: Slot, reader: FilmReader, timer: ReturnType<typeof setTimeout> }

export class HandedOn {
  private kept = new Map<string, Handed>()

  /** For the player on this device, until it asks. (Whoever else needs the stream meanwhile gets it: `giveWay`.) */
  keep (device: string, slot: Slot, reader: FilmReader) {
    this.drop(device)
    const timer = setTimeout(() => this.drop(device), KEPT_MS)
    timer.unref?.()
    this.kept.set(device, { device, slot, reader, timer })
  }

  /** The player asks: what was kept for it, if it is of this film. Giving back the slot is then the caller's. */
  take (device: string | undefined, film: string): Omit<Handed, 'timer'> | undefined {
    const h = this.kept.get(device ?? '')
    if (!h) return undefined
    if (h.reader.film !== film || h.reader.closed) { this.drop(h.device); return undefined }
    clearTimeout(h.timer)
    this.kept.delete(h.device)
    return h
  }

  /** (giving the slot back closes the reader too: oneConnection.ts) */
  drop (device: string) {
    const h = this.kept.get(device)
    if (!h) return
    clearTimeout(h.timer)
    this.kept.delete(device)
    h.slot.release()
  }

  using (sourceId: string) { return [...this.kept.values()].some((h) => h.slot.sourceId === sourceId) }
  giveWay (sourceId: string, login?: number) {
    const h = [...this.kept.values()].find((x) =>
      x.slot.sourceId === sourceId && (login === undefined || x.slot.login === login))
    if (h) this.drop(h.device)
    return !!h
  }
}
