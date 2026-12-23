// Watching together (app/together.ts): the two things every device needs before it can say which frame it shows
// when. What time it is by the server's clock, which all of them ask; and which frame is on the screen at a
// moment, read from the video as it is drawn where the browser tells (requestVideoFrameCallback).

import { clockOffset, type ClockSample } from '@broadcastr/core/together'
import { get } from '../backend/http'
import { player } from '../player/controller'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ---------------------------------------------------------------- The server's clock

const local = (at = performance.now()) => performance.timeOrigin + at
let samples: ClockSample[] = []
let offset = 0
let known = false
let asking: Promise<void> | null = null
let again: ReturnType<typeof setInterval> | undefined

/**
 * Asks the server the time a few times over; the quickest answers of the last minute or so count. It is back
 * with the first answer, which at home is right to a few milliseconds: nobody waits for the rest, which only
 * make it surer.
 */
export function askClock (): Promise<void> {
  asking ??= new Promise<void>((first) => {
    void (async () => {
      for (let i = 0; i < 5; i++) {
        const sent = local()
        try {
          const { now } = await get<{ now: number }>('/api/remotes/clock')
          // (not for ever: this device's clock and the server's drift apart by milliseconds a minute)
          samples = [...samples, { sent, back: local(), server: now }].slice(-10)
          const c = clockOffset(samples)
          if (c) { offset = c.offset; known = true }
        } catch { /* the next round asks again */ }
        first()
        await sleep(50)
      }
      asking = null
    })()
  })
  return asking
}
export const serverNow = (at = performance.now()) => local(at) + offset
/** Has the server said what time it is yet? */
export const clockKnown = () => known

/** While anything here needs the clock, it is asked again every half minute */
export function keepClock (on: boolean) {
  if (on === !!again) return
  if (on) again = setInterval(() => void askClock(), 30_000)
  else { clearInterval(again); again = undefined }
}

// ---------------------------------------------------------------- Which frame is on screen

interface Drawn { mediaTime: number, expectedDisplayTime: number }
type Frames = HTMLVideoElement & { requestVideoFrameCallback?: (fn: (now: number, drawn: Drawn) => void) => number }
let frame: { media: number, at: number } | null = null
let frames = false

function onFrame (_now: number, drawn: Drawn) {
  frame = { media: drawn.mediaTime, at: drawn.expectedDisplayTime }
  if (frames) (player.video as Frames).requestVideoFrameCallback?.(onFrame)
}
export function watchFrames (on: boolean) {
  if (on === frames) return
  frames = on
  frame = null
  if (on) (player.video as Frames).requestVideoFrameCallback?.(onFrame)
}

/** The video's own time (s) at `at` (performance.now()): from the last frame drawn, else as the video says */
export function videoTime (at: number) {
  const v = player.video
  const since = frame ? at - frame.at : Infinity
  if (frame && !v.paused && since < 250 && since > -100 && Math.abs(v.currentTime - frame.media) < 0.3) {
    return frame.media + (since / 1000) * v.playbackRate
  }
  return v.currentTime
}
