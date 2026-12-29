// The subtitles of what plays: the video's tracks, the lines that come a stretch at a time, a channel's captions, and
// how much later or earlier they were set to be. Which of them is on is chosen in controller.ts.

import type { SubtitleInfo } from '@broadcastr/core/play'
import { playerStore, itemId } from './state'
import { cueKey, parseVtt } from './vtt'
import { keepSubDelay, moveLines, subDelayOf } from './subTiming'
import { LiveCaptions } from './liveCaptions'
import type { PlayerController } from './controller'

/** A provider's film: its subtitles are asked for this often (ms), from this long before where it plays (s) */
const SUBS_EVERY = 8000
const SUBS_BEFORE = 6
/** The stretch of subtitles asked for last: from where, how far it goes if that was said, and whether it is here */
interface SubsAsked { track: TextTrack, from: number, to: number, times: number, asking?: AbortController }
/** An answer still on its way is waited for while the picture is within so much of where it begins */
const SUBS_ONE = 40
/** With less than this left of a stretch that is here, the next one is asked for */
const SUBS_SOON = 15

const get = playerStore.get

export class SubtitleTracks {
  constructor (private readonly player: PlayerController) {}

  /** Text subtitles from the server (WebVTT), offset to where a 'stream' plan starts */
  addSubtitleTracks (subs: SubtitleInfo[], base: number) {
    for (const t of Array.from(this.player.video.querySelectorAll('track'))) t.remove()
    const want = get().subtitle
    // (those that are pictures come last in the list, and are no track here: the server draws them in)
    subs.filter((sub) => !sub.burn).forEach((sub, i) => {
      const t = document.createElement('track')
      t.kind = 'subtitles'
      t.label = sub.label
      if (sub.lang) t.srclang = sub.lang.slice(0, 2)
      // (a provider's film has its lines put on the track a stretch at a time: see feedSubs)
      t.addEventListener('load', () => this.timeSubtitles())
      if (!sub.kept) t.src = base ? `${sub.url}?t=${Math.round(base * 1000) / 1000}` : sub.url
      t.default = i === want
      this.player.video.appendChild(t)
    })
    this.subBase = base
    this.subFed.clear()
    clearInterval(this.subTimer)
    if (subs.some((sub) => sub.kept)) this.subTimer = setInterval(() => void this.feedSubs(), SUBS_EVERY)
    setTimeout(() => this.applySubtitle(), 50)
  }

  applySubtitle () {
    const want = get().subtitle
    const tracks = this.player.video.textTracks
    // (`hidden`: the track keeps its lines and says which are due; the app draws them itself, see Subtitles.tsx)
    for (let i = 0; i < tracks.length; i++) tracks[i].mode = i === want ? 'hidden' : 'disabled'
    this.timeSubtitles()
    void this.feedSubs()
  }

  /** Moves the lines that are here by what was set for this title. (Those on their way are when they are here.) */
  private timeSubtitles () {
    const { item } = get()
    if (!item || get().subtitles[0]?.live) return
    const delay = subDelayOf(itemId(item))
    for (const el of Array.from(this.player.video.querySelectorAll('track'))) {
      if (!el.src || el.readyState === HTMLTrackElement.LOADED) moveLines(el.track, delay)
    }
  }

  /** Subtitles later than the file has them (s; less than nothing: earlier), for this title from now on */
  setSubDelay (delay: number) {
    const { item } = get()
    if (!item) return
    keepSubDelay(itemId(item), delay)
    this.timeSubtitles()
    this.subAsked = undefined
    void this.feedSubs()
  }

  /** A live channel's closed captions, asked for where the picture is, and timed by the stream's own clock */
  private captionsOf: LiveCaptions | null = null
  get captions () {
    return this.captionsOf ??= new LiveCaptions(this.player.video, () => {
      const base = this.player.remote ? this.player.sharedBase() : undefined
      if (!this.player.remote || base === undefined) return undefined
      const at = Math.round(this.player.placeNow())
      return { url: `/api/tuners/${this.player.remote.id}/captions?v=${this.player.remote.viewer}&at=${at}`, base }
    })
  }

  /** Where the video's own clock begins in the film (s): a converted film's begins where it was asked for from */
  private subBase = 0
  private subFed = new Set<string>()
  subTimer: ReturnType<typeof setInterval> | undefined
  private subAsked: SubsAsked | undefined

  /**
   * The subtitles of the stretch that plays, where they come one at a time: a provider's film, from what the server
   * has read of it so far (it never asks the provider for them), or a big file of one's own. Asked again every few
   * seconds and after a skip, unless the last answer said that it goes further than that; a line that comes again
   * is put on the track once.
   */
  async feedSubs () {
    const s = get()
    const sub = s.subtitles[s.subtitle]
    if (!sub?.kept || !s.item) return
    const track = this.player.video.querySelectorAll('track')[s.subtitle]?.track
    const place = this.player.currentSeconds()
    if (!track || place === undefined) return
    // (the lines that are due here are others when they were moved)
    const delay = subDelayOf(itemId(s.item))
    const at = Math.max(0, place - delay)
    // (from a little before: a line that began just now is on the screen still)
    // (to the tenth of a second, as it is asked for: the same line then has the same times whenever it comes)
    const from = Math.round(Math.max(0, at - SUBS_BEFORE) * 10) / 10
    const token = this.player.token
    const last = this.subAsked?.track === track ? this.subAsked : undefined
    if (last && at >= last.from) {
      // (what is on its way is for here as well. One that takes long would otherwise have the next on its heels.)
      if (last.asking && at < last.from + SUBS_ONE) return
      if (at < last.to - SUBS_SOON) return
    }
    // (paused, it stands still: there is nothing new after a few times, and the server may let go of the film)
    const times = last?.from === from ? last.times + 1 : 1
    if (times > 3) return
    this.subAsked?.asking?.abort()
    const asking = new AbortController()
    const mine: SubsAsked = { track, from, to: 0, times, asking }
    this.subAsked = mine
    let text = ''
    try {
      const r = await fetch(`${sub.url}?kept=1&t=${from}`, { signal: asking.signal })
      if (r.ok) {
        text = await r.text()
        mine.to = Number(r.headers.get('x-subs-to')) || 0
      }
    } catch { /* asked for elsewhere since, or the server is away: the next time */ }
    mine.asking = undefined
    if (token !== this.player.token || get().subtitle !== s.subtitle) return
    if (subDelayOf(itemId(s.item)) !== delay) return
    moveLines(track, delay)
    // (they come with the film's own times: the picture's clock begins at `subBase` of those)
    for (const c of parseVtt(text, -this.subBase)) {
      const key = `${s.subtitle}|${cueKey(c)}`
      if (this.subFed.has(key)) continue
      this.subFed.add(key)
      // (one the browser won't take is left out)
      try { track.addCue(new VTTCue(c.start + delay, c.end + delay, c.text)) } catch { /* as it says */ }
    }
  }
}
