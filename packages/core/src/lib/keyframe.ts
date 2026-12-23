// Where in a piece of MPEG-TS a player can begin: on a keyframe, with the tables that say what is inside before it.
// The server looks in a channel's buffer, the web client in what it has fetched.

const TS = 188
const SYNC = 0x47
/** How far back (packets) the tables may be: they come ten times a second, or right before each keyframe */
const TABLES_WITHIN = 4000

/**
 * Scans packets in `buf` (aligned at 0) backwards from `fromPacket` for the start of a video PES that
 * is a random access point (adaptation field random_access_indicator: set on keyframes by encoders).
 * Returns the packet's number or -1.
 */
export function findRandomAccess (buf: Uint8Array, fromPacket: number): number {
  for (let i = Math.min(fromPacket, Math.floor(buf.length / TS) - 1); i >= 0; i--) {
    const o = i * TS
    if (buf[o] !== SYNC) continue
    const afc = (buf[o + 3] >> 4) & 0x3
    if (!(afc & 0x2) || buf[o + 4] === 0 || !(buf[o + 5] & 0x40) || !(buf[o + 1] & 0x40)) continue
    // Must be the start of a VIDEO PES (stream_id 0xE0–0xEF); encoders flag audio packets too
    const p = o + 5 + buf[o + 4]
    if (p + 4 <= o + TS && buf[p] === 0 && buf[p + 1] === 0 && buf[p + 2] === 1 && (buf[p + 3] & 0xf0) === 0xe0) {
      return i
    }
  }
  return -1
}

/**
 * The packet to begin with, to see the keyframe before `fromPacket`: the last table of contents before it. Begun on
 * the keyframe itself, a player doesn't know yet what it is looking at: it waits for the next table, and shows
 * nothing until the next keyframe after that, seconds later. Returns -1 when there is no keyframe.
 */
export function placeToStart (buf: Uint8Array, fromPacket: number): number {
  const key = findRandomAccess(buf, fromPacket)
  for (let i = key - 1; i >= 0 && key - i <= TABLES_WITHIN; i--) {
    const o = i * TS
    // (packets numbered 0 are the table that leads to the others)
    if (buf[o] === SYNC && (buf[o + 1] & 0x1f) === 0 && buf[o + 2] === 0 && (buf[o + 1] & 0x40)) return i
  }
  return key
}
