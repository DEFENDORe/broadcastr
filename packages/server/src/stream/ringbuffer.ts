// A fixed-size file on disk holding the newest N bytes of a live stream. Offsets are absolute from
// the start of the session (so readers keep their place while old data is overwritten), and always
// 188-byte aligned because only whole TS packets are appended.

import { closeSync, openSync, readSync, rmSync, writeSync, ftruncateSync } from 'node:fs'
import { dirname } from 'node:path'
import { freeOn } from '../disk'

/** The least (bytes) that is of any use: some ten seconds */
const ENOUGH = 188 * 60_000
/**
 * Television that was seen already isn't worth the last of a disk: recordings, the database and its backups are on it
 * too. With less than this free (bytes) a buffer grows to a minute or two and no further, and writes over its oldest.
 */
const LEAVE = 1e9
const LITTLE = 188 * 340_000
/** How often the disk is asked how full it is (bytes written in between) */
const LOOK_EVERY = 16 * 1024 * 1024

export class RingBuffer {
  private fd: number
  total = 0
  private closed = false

  capacity: number
  /** What has been written since the disk was last asked */
  private sinceLook = 0

  constructor (readonly path: string, bytes: number) {
    // Whole packets: the oldest readable offset must be the start of one
    this.capacity = bytes - (bytes % 188)
    this.fd = openSync(path, 'w+')
    ftruncateSync(this.fd, 0)
  }

  /** Oldest readable offset */
  get start () { return Math.max(0, this.total - this.capacity) }

  append (buf: Uint8Array) {
    if (this.closed || !buf.length) return
    let data = buf
    // A chunk larger than the whole buffer: only its tail survives anyway
    if (data.length > this.capacity) {
      this.total += data.length - this.capacity
      data = data.subarray(data.length - this.capacity)
    }
    this.leaveRoom(data.length)
    let pos = this.total % this.capacity
    let off = 0
    while (off < data.length) {
      let n = Math.min(data.length - off, this.capacity - pos)
      try {
        n = writeSync(this.fd, data, off, n, pos)
      } catch (e) {
        // No room on the disk for all that it was to hold. If what it holds already is of use, that is its size from
        // now on, and it begins to write over the oldest.
        const growing = this.total < this.capacity
        if ((e as { code?: string }).code !== 'ENOSPC' || !growing || this.total < ENOUGH) throw e
        this.capacity = this.total
        off = pos = 0
        continue
      }
      off += n
      pos = (pos + n) % this.capacity
    }
    this.total += data.length
  }

  /** Still growing, and the disk is nearly full: what it holds is its size from now on */
  private leaveRoom (more: number) {
    this.sinceLook += more
    if (this.sinceLook < LOOK_EVERY || this.total >= this.capacity || this.total < LITTLE) return
    this.sinceLook = 0
    if (freeOn(dirname(this.path)) < LEAVE) this.capacity = this.total
  }

  /**
   * A recording needs the room: keeps the last seconds and gives the rest back to the disk. Returns how much that
   * was. (Offsets stay what they are: whoever was further back goes on from the oldest there is.)
   */
  shrink (): number {
    const had = Math.min(this.total, this.capacity)
    if (this.closed || had <= ENOUGH) return 0
    const from = this.total - ENOUGH
    const { data } = this.read(from, ENOUGH)
    if (!data || data.length < ENOUGH) return 0
    ftruncateSync(this.fd, 0)
    this.capacity = ENOUGH
    // (each byte where the smaller buffer looks for it)
    const at = from % ENOUGH
    this.put(data.subarray(0, ENOUGH - at), at)
    this.put(data.subarray(ENOUGH - at), 0)
    return had - ENOUGH
  }

  private put (data: Uint8Array, at: number) {
    for (let done = 0; done < data.length;) done += writeSync(this.fd, data, done, data.length - done, at + done)
  }

  /** Up to `max` bytes from `offset`. data is null when that offset was already overwritten. */
  read (offset: number, max: number): { data: Buffer | null, start: number } {
    const start = this.start
    if (this.closed) return { data: Buffer.alloc(0), start }
    if (offset < start) return { data: null, start }
    const len = Math.max(0, Math.min(max, this.total - offset))
    const out = Buffer.allocUnsafe(len)
    let pos = offset % this.capacity
    let got = 0
    while (got < len) {
      const n = Math.min(len - got, this.capacity - pos)
      readSync(this.fd, out, got, n, pos)
      got += n
      pos = (pos + n) % this.capacity
    }
    return { data: out, start }
  }

  close () {
    if (this.closed) return
    this.closed = true
    try { closeSync(this.fd) } catch { /* ignore */ }
    rmSync(this.path, { force: true })
  }
}
