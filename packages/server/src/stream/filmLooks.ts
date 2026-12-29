// What is in the file of a movie or an episode: what was found out about it before, or a look into it now, which costs
// a provider's film a connection. ahead.ts does the same before Play is pressed.

import type { MediaProbe } from '@broadcastr/core/types'
import { HOUR, MINUTE } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import { isNoRoom, type Slot } from '../net/limiter'
import { LookAhead } from './ahead'
import type { Video } from './chip'
import { ff } from './ffmpeg'
import { overOneConnection } from './oneConnection'
import { superseded } from './players'
import { probe } from './probe'
import { kindOf } from './urls'
import { mayBeDolby5, notThere, refusedFile, serverSaysOf } from './vodInfo'
import { fromServer, type VodItem } from './vodItem'

/** What was found out about a file this long ago is asked again when it doesn't play: it may be another by now */
const OLD_LOOK = 24 * HOUR
/** A media server that couldn't say more about a file is left alone for this long */
const LOOK_AGAIN = 10 * MINUTE
/** …and one of a provider, who may have been busy just then */
const LOOK_SOON = MINUTE

export class FilmLooks {
  readonly ahead: LookAhead
  /** The media servers, as far as playing needs them: a name for a message, reading one again (set by the server) */
  mediaServers?: { nameOf: (sourceId: string) => string | undefined, lookAgain: (sourceId: string) => void }
  /** The media server a film is on, as a message calls it. Undefined: a provider's film, or a file on this computer. */
  serverOf (it: { local: boolean, sourceId: string }) {
    return it.local ? undefined : this.mediaServers?.nameOf(it.sourceId)
  }

  constructor (
    private app: App,
    /** Hands the stream a look was over on to the player that waited for it (filmLanes.ts) */
    private handOn: (slot: Slot, device?: string) => void
  ) {
    this.ahead = new LookAhead(app, (id, m) => this.remember(id, m), handOn)
  }

  /**
   * What's in the file, if that is known already (asking a provider's file would take a connection). A media server
   * says little: no subtitles, nothing of how the colours are kept. What a look into the file found goes before that.
   */
  known (it: VodItem): MediaProbe | undefined {
    const told = it.media?.video || it.media?.audio?.length ? it.media : undefined
    return (told && !fromServer(it) && !mayBeDolby5(told.video) ? told : this.looked(it.id)) ?? told
  }

  /** What a look into it found, if there was one */
  private looked (id: string): MediaProbe | undefined {
    const row = this.app.db.get<{ data: string }>('SELECT data FROM probes WHERE id = ?', id)
    const m = row && JSON.parse(row.data) as MediaProbe
    // (only its length, learned as it played, or a file that made no sense: nothing to go by)
    return m?.video || m?.audio?.length ? m : undefined
  }

  /** It didn't play as what is known of it says it should: the file may have been replaced since */
  doubt (id: string) {
    this.app.db.run('DELETE FROM probes WHERE id = ? AND fetched < ?', id, Date.now() - OLD_LOOK)
  }

  /** Files that aren't here and couldn't be looked into, and until when not to try again */
  private closed = new Map<string, number>()
  /** Is there more to find out about this one than is known? */
  private worthALook (it: VodItem) {
    if ((this.closed.get(it.id) ?? 0) > Date.now()) return false
    const known = this.known(it)
    return !known || (fromServer(it) && !this.looked(it.id)) || mayBeDolby5(known.video)
  }

  private remember (id: string, m: MediaProbe) {
    this.app.db.run(
      'INSERT OR REPLACE INTO probes (id, data, fetched) VALUES (?, ?, ?)',
      id, JSON.stringify(m), Date.now()
    )
  }

  /** Its page is open: finds out what is in the file now if that is in nobody's way. Returns whether it is known. */
  async lookAhead (it: VodItem, page: AbortSignal): Promise<boolean> {
    if (!this.worthALook(it)) return true
    if (kindOf(it.input) === 'hls' || !ff().probeOk) return false
    return !!await this.ahead.look(it, page)
  }

  /**
   * What's in the file (cached; a provider file costs one connection to probe, once). `device`: about to play it, so
   * that connection stays open for its player.
   */
  async media (it: VodItem, gone?: AbortSignal, device?: string): Promise<MediaProbe | undefined> {
    this.cant.delete(it.id)
    if (!this.worthALook(it) || kindOf(it.input) === 'hls' || !ff().probeOk) return this.known(it)
    const found = await this.ahead.join(it.id, gone, device)
    if (gone?.aborted) throw superseded()
    if (found) return found
    // Two devices want the same film at once: one look is enough for both, and takes one stream
    for (let other; (other = this.looking.get(it.id));) {
      await Promise.race([other, new Promise((r) => gone?.addEventListener('abort', r, { once: true }))])
      if (gone?.aborted) throw superseded()
      if (!this.worthALook(it)) return this.known(it)
    }
    const look = this.lookInto(it, gone, device)
    const over = look.then(() => undefined, () => undefined)
    this.looking.set(it.id, over)
    try { return await look } finally { if (this.looking.get(it.id) === over) this.looking.delete(it.id) }
  }

  /** The looks into files going on right now, by the film's id */
  private looking = new Map<string, Promise<void>>()

  private async lookInto (it: VodItem, gone?: AbortSignal, device?: string): Promise<MediaProbe | undefined> {
    const known = this.known(it)
    // A provider file costs a connection (or two, when ffprobe seeks); on a busy account try twice
    for (let attempt = 0; attempt < 2; attempt++) {
      let slot: Slot | null = null
      try {
        if (!it.local) {
          slot = await this.app.limiter.acquire(
            it.sourceId, 'probe ' + it.title, { timeout: 4000, kind: 'probe', soon: true, signal: gone }
          )
        }
        const m = await probe(slot ? await overOneConnection(slot, it.input) : it.input, {
          userAgent: this.app.settings.userAgent,
          // (what a media server said of it will do, if it takes long)
          timeout: known ? 8000 : 20_000,
          signal: gone,
        })
        this.remember(it.id, m)
        if (slot && device && !gone?.aborted) { this.handOn(slot, device); slot = null }
        return m
      } catch (e) {
        // (nobody waits for it any more: the stream goes to whatever that player asks for next)
        if (gone?.aborted) throw superseded()
        // (somebody else has the stream: looking again only makes it longer until whoever asked hears of it)
        if (isNoRoom(e)) break
        const said = (e as Error).message
        this.app.log('warn', `probe failed for ${it.title}: ${said}`)
        const server = this.serverOf(it)
        const why = server ? serverSaysOf(server, said) : !it.local && notThere(said) ? refusedFile(404) : undefined
        if (why) {
          this.cant.set(it.id, { why, status: notThere(said) ? 404 : 502 })
          if (server && notThere(said)) this.mediaServers?.lookAgain(it.sourceId)
          break
        }
      } finally {
        slot?.release()
      }
      if (known) { this.closed.set(it.id, Date.now() + LOOK_AGAIN); break }
      // (a file here, or on a media server of your own: asking again is no different)
      if (it.local || this.serverOf(it)) break
      await this.app.limiter.waitSettle(it.sourceId)
      await new Promise((r) => setTimeout(r, 1500))
      if (gone?.aborted) throw superseded()
      // (twice was enough for now: whoever asks for it next, or watches along, plays it by what it looks like)
      if (attempt) this.closed.set(it.id, Date.now() + LOOK_SOON)
    }
    return known
  }

  /**
   * What can't be had at all, going by the last look into it, and why: a provider lists it and hasn't got it, or
   * the media server it is on has lost it, refuses, or doesn't answer
   */
  cant = new Map<string, { why: string, status: number }>()

  /**
   * The picture about to be converted. A file on this computer is looked at first when nothing is known
   * of it yet (a moment, once); a provider's only if it already was.
   */
  async picture (it: VodItem): Promise<Video | undefined> {
    const m = this.known(it) ?? (it.local ? await this.media(it) : undefined)
    // Looked at by a version that didn't ask whether it was filmed sideways: the graphics chip has to know
    const ask = it.local && m?.video?.turned === undefined && /mov|mp4/.test(m?.container ?? '')
    if (!ask || this.app.settings.hwaccel === 'none') return m?.video
    return (await probe(it.input, { timeout: 5000 }).catch(() => undefined))?.video ?? m?.video
  }
}
