// Byte sources for MPEG-TS playback: a live channel's buffer on the server, or a recording.
// Offsets are absolute and 188-byte aligned, so any multiple of 188 is a valid place to start reading.

import type { EventEmitter } from '@broadcastr/core/lib/emitter'
import { placeToStart } from '@broadcastr/core/lib/keyframe'

const TS = 188

/** How much is fetched at a time while looking for a keyframe: about 1 MB, a whole number of packets */
const SEARCH_STEP = TS * 5600

/**
 * Moves an offset back to the closest preceding keyframe (searching up to ~6 MB). It looks a step at
 * a time, nearest first: the keyframe is usually within a second or two, so one small request finds
 * it, where fetching the whole 6 MB made every seek on a slow connection wait for all of it.
 * Every read starts on a packet boundary (the scan relies on it).
 */
export async function keyframeBefore (src: ByteSource, offset: number, maxBack = 6 * 1024 * 1024): Promise<number> {
  offset -= offset % TS
  const floor = Math.max(src.start - (src.start % TS), offset - (maxBack - (maxBack % TS)))
  try {
    for (let end = offset; end > floor;) {
      const from = Math.max(floor, end - SEARCH_STEP)
      const want = end - from + TS
      const { data } = await src.read(from, want)
      // Not all of it came back (trimmed from the buffer, or the end of what's there): no use guessing
      if (!data || data.length < want - TS) break
      const idx = placeToStart(data, Math.floor((end - from) / TS))
      if (idx >= 0) return from + idx * TS
      end = from
    }
  } catch { /* play from where it was asked for */ }
  return offset
}

export interface ByteSource extends EventEmitter {
  readonly live: boolean
  /** A recording that is still being made: more comes at the end */
  readonly growing?: boolean
  /** False: a channel that has sent nothing yet, so `timeAt` only guesses */
  readonly timed?: boolean
  /** First readable offset (older data was trimmed) */
  readonly start: number
  /** Bytes available so far */
  readonly total: number
  read (offset: number, max: number): Promise<{ data: Uint8Array | null, start: number }>
  waitForData (offset: number, signal: AbortSignal): Promise<void>
  timeAt (offset: number): number
  offsetAt (time: number): number
}
