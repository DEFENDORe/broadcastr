// A picture this device can't keep up with is asked for in 720p instead, unless somebody chose its quality.
// (Whether it keeps up is worked out in keepsUp.ts.)

import { settingsStore, toast } from '../app/state'
import { KeepsUp, tooMuch } from './keepsUp'
import { modest } from '../lib/light'
import { nativeHlsOnly } from './engines'
import { playerStore, itemId } from './state'
import type { PlayerController } from './controller'

const get = playerStore.get

/** What a picture that is too much for this device is converted to */
export const EASED = '720p'

export class Easing {
  constructor (private readonly player: PlayerController) {}

  /** How many pictures are lost (keepsUp.ts) */
  keeps = new KeepsUp()
  /** 720p was asked for because this device couldn't keep up, and hasn't played for long yet: it may be refused */
  eased = false
  /** Somebody chose a quality for what plays: it stays that */
  chosen = false
  /** The server couldn't make a smaller picture: not asked again until the page starts again */
  cantEase = 0
  mayEase () {
    return modest() && Date.now() > this.cantEase && !nativeHlsOnly() && !this.player.led && !this.player.leads
      && /^(original|1080p)$/.test(settingsStore.get().streamQuality)
  }

  easeIfNeeded (now: number) {
    const s = get()
    const v = this.player.video
    const q = v.getVideoPlaybackQuality?.()
    const steady = s.status === 'playing' && !v.paused && !v.seeking && v.playbackRate === 1
      && document.visibilityState === 'visible'
    // (asked all the same while it may not help, or the count would begin in the middle of something)
    const behind = !!q && this.keeps.look({ now, total: q.totalVideoFrames, lost: q.droppedVideoFrames, steady })
    if (!behind || !s.item || this.chosen || s.quality === EASED || s.height <= 720 || !this.mayEase()) return
    // (a programme from the archive and a recording come as they are: asked for in 720p, they only began again)
    if (!/^(live|movie|episode)$/.test(s.item.kind)) return
    this.keeps.reset()
    this.player.recovery.report('too much for this device', `${s.width} × ${s.height}: ${q.droppedVideoFrames} of ${q.totalVideoFrames} pictures not shown`)
    tooMuch.add(itemId(s.item))
    this.eased = true
    toast("This device can't keep up with the picture, so it plays in 720p here. You can change that under Quality.")
    const at = s.item.kind === 'live' ? undefined : this.player.currentSeconds()
    void this.player.play(s.item, { quality: EASED, auto: true, at, here: true })
  }
}
