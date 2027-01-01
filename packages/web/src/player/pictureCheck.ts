// A few seconds into a file that plays as it is: is there a picture, and sound? If not, the server converts it.

import { toast } from '../app/state'
import { rememberConvertFirst } from './convertFirst'
import { playerStore, itemId } from './state'
import type { PlayerController } from './controller'

const get = playerStore.get

export class PictureCheck {
  constructor (private readonly player: PlayerController) {}

  /** Health check state for files played directly by the browser */
  health: { checked: boolean, startCt: number } = { checked: false, startCt: -1 }

  /**
   * Server, direct play: a few seconds in, is there a picture and sound? If not, the browser can't
   * decode something it said it could, so ask the server to convert it from where we are.
   */
  checkServerHealth () {
    const h = this.health
    const v = this.player.video as HTMLVideoElement & {
      webkitAudioDecodedByteCount?: number
      webkitVideoDecodedByteCount?: number
      mozHasAudio?: boolean
    }
    if (h.checked || v.paused || v.readyState < 2) return
    if (h.startCt < 0) { h.startCt = v.currentTime; return }
    if (v.currentTime - h.startCt < 3) return
    h.checked = true
    const item = get().item
    if (!item) return
    const audioBytes = v.webkitAudioDecodedByteCount
    // Unknown contents: assume there's a picture to show
    const direct = this.player.plan?.type === 'direct'
    const media = this.player.plan && 'media' in this.player.plan ? this.player.plan.media : undefined
    const hasVideo = media ? !!media.video : direct || this.player.plan?.type === 'ts'
    const noPicture = hasVideo && v.videoWidth === 0
    // (the TV app's own player says itself when it can't play the sound)
    const silent = direct && !this.player.film && (audioBytes !== undefined
      ? audioBytes === 0 && (v.webkitVideoDecodedByteCount ?? 1) > 0
      : v.mozHasAudio === false)
    if (noPicture) {
      toast("This device can't show this picture. Converting it on the server…")
      // (found out once is enough: it takes seconds each time)
      if (item.kind === 'movie' || item.kind === 'episode') rememberConvertFirst(itemId(item))
      this.player.recovery.tried.add('remux')
      this.player.recovery.instead(this.player.currentSeconds(), 'there was no picture')
    }
    else if (silent && (get().audioTracks.length || !media)) {
      toast('No sound from this file here. Converting the audio on the server…')
      this.player.recovery.forced = 'remux'
      void this.player.play(item, { force: 'remux', at: v.currentTime, auto: true })
    }
  }
}
