// A fixed-size file on disk holding the newest N bytes of a live stream. Offsets are absolute from
// the start of the session (so readers keep their place while old data is overwritten), and always
// 188-byte aligned because only whole TS packets are appended.

import { closeSync, openSync, readSync, rmSync, writeSync, ftruncateSync } from 'node:fs'

/** The least (bytes) that is of any use: some ten seconds */
const ENOUGH = 188 * 60_000

export class RingBuffer {
  private fd: number
  total = 0
  private closed = false

  capacity: number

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
