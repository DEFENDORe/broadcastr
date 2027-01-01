// A live channel, played by the Android TV app's own player (ownVideo.ts) from the server's buffer of it. It reads the
// same bytes from the same address as mpegts.js does in the page (TsPlayback.ts), and is told apart from that one by
// nobody: seeking is starting again at another byte there too.

import type { RemoteTunerSource } from './remoteSources'
import { TsEngine, type TsPlaybackEvents } from './tsEngine'
import { OwnVideo } from './ownVideo'

/** A stream that ended where it began is asked for again after this long (ms), one that had something at once */
const NOTHING = 1000

export class OwnTs extends TsEngine {
  private readonly own: OwnVideo
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor (video: HTMLVideoElement, source: RemoteTunerSource, startOffset: number, ev: TsPlaybackEvents) {
    super(video, source, startOffset)
    this.delivered = startOffset
    this.own = new OwnVideo(video, `/api/tuners/${source.id}/stream?v=${source.viewer}`, startOffset, {
      onRead: (at) => { this.delivered = at },
      // (the server ends it where what is inside changes, and when a channel is over: then the source says so)
      onEnded: (at) => {
        this.timer = setTimeout(() => ev.onRestart(at), at > startOffset ? 0 : NOTHING)
      },
      onError: (msg, format) => ev.onError(msg, format),
      onJump: (by) => ev.onRestart(source.offsetAt(this.playheadTime + by * 1000)),
    })
  }

  override destroy () {
    clearTimeout(this.timer)
    super.destroy()
    this.own.destroy()
  }
}
