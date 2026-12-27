// Reads catch-up for mpegts.js, no faster than it is watched. An archive sends a whole programme as fast as it can.
// Left to itself the library takes all of it, until the browser has no more room after a few minutes: then it hangs
// up, and asks for the rest from the byte it had got to. That is no use here: where the sound is converted on the
// way, the provider's bytes are others, so the picture jumped back or stood still. So this one stops reading while
// there is plenty in hand, on the same connection, and the rest comes when there is room for it.

import type MpegtsLib from 'mpegts.js'
import { isLight } from '../lib/light'
import { inHand } from './TsPlayback'

/** This much (s) is kept in hand: enough for a network that hesitates, and little enough to fit */
const AHEAD = 45
/** …and on a device with little memory */
const AHEAD_LIGHT = 25

export function archiveLoader (mpegts: typeof MpegtsLib, video: HTMLVideoElement) {
  const { LoaderStatus, LoaderErrors, BaseLoader } = mpegts as any
  return class ArchiveLoader extends BaseLoader {
    private ctrl = new AbortController()
    constructor () {
      super('broadcastr-archive-loader')
      this._needStash = false
    }
    static isSupported () { return true }

    async open (source: { url: string }, range: { from: number }) {
      const { signal } = this.ctrl
      this._status = LoaderStatus.kConnecting
      let received = 0
      try {
        // The browser was full after all. What it has plays to its end, and the player goes on from there by the
        // clock (archiveEnded in controller.ts).
        if (range?.from > 0) { await sleep(0); this.over(received); return }
        const res = await fetch(source.url, { signal, credentials: 'same-origin', cache: 'no-store' })
        if (!res.ok || !res.body) {
          this.failed(LoaderErrors.HTTP_STATUS_CODE_INVALID, res.status, res.statusText)
          return
        }
        this._status = LoaderStatus.kBuffering
        const reader = res.body.getReader()
        for (;;) {
          while (!signal.aborted && inHand(video) > (isLight() ? AHEAD_LIGHT : AHEAD)) await sleep(250)
          if (signal.aborted) return
          const { done, value } = await reader.read()
          if (signal.aborted) return
          if (done) break
          const part = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
          this._onDataArrival?.(part, received, received + part.byteLength)
          received += part.byteLength
        }
      } catch (e) {
        if (signal.aborted) return
        // Broken off on the way: what did come is still good, and the rest is asked for once that has been seen
        if (!received) { this.failed(LoaderErrors.EXCEPTION, -1, (e as Error).message); return }
      }
      this.over(received)
    }

    private over (received: number) {
      if (this.ctrl.signal.aborted) return
      this._status = LoaderStatus.kComplete
      this._onComplete?.(0, received - 1)
    }

    private failed (type: string, code: number, msg: string) {
      this._status = LoaderStatus.kError
      this._onError?.(type, { code, msg })
    }

    abort () {
      this.ctrl.abort()
      this._status = LoaderStatus.kComplete
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
