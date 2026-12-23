// A provider's film from some place on, for ffmpeg (oneConnection.ts) or a browser (vod.ts): first what is
// remembered of it (filmPieces.ts) or was read of it before and kept on the disk (filmKept.ts), then what a reader
// brings (filmReader.ts), which has the one connection to the provider. This is the answer to one request; a
// player that reads a film in two places at once makes two.

import type { ServerResponse } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { drained } from '../http/router'
import { NotTheFilm, type Answer } from './askFilm'
import { keepRead, readKept } from './filmKept'
import { AnotherFilm, type FilmReader } from './filmReader'

export interface FilmRequest {
  reader: FilmReader
  /** The Range header it was asked for with; none: all of it */
  range?: string
  signal: AbortSignal
  /** The same reader was at another place of the film just now */
  jumped?: boolean
  /** For a device that keeps in step with the one whose reader this is: that one comes first */
  guest?: boolean
  /**
   * Given all that is remembered from some place on, whoever reads often goes elsewhere. Only if they stay this
   * long (ms) do they want more, and the provider is asked.
   */
  stays: number
  /** What kind of file to say it is, going by what the provider says */
  type?: (said: string) => string
  /** It turned out to be a playlist: somebody else's business */
  playlist?: () => void
  onBytes?: (n: number) => void
  /** Some of it was sent, and the rest can't be had */
  broken?: () => void
}

/** Throws when nothing was sent yet; after that the answer is broken off, so nobody takes it for the whole film */
export async function sendFilm (res: ServerResponse, q: FilmRequest) {
  const { reader, signal } = q
  const asked = /^bytes=(\d+)-(\d*)$/.exec(q.range ?? 'bytes=0-')
  const start = asked ? Number(asked[1]) : NaN
  if (!asked || !reader.known()) {
    // (asked for that way, it would end what the other device reads)
    if (q.guest && reader.busy) throw new NotTheFilm(503)
    const answer = await reader.first(q.range ?? 'bytes=0-', start, signal)
    if (answer) {
      try { await asItCame(res, answer, q) } finally { reader.done(answer) }
      return
    }
  }
  const { size, type } = reader.known()!
  /** Where it ends: the first byte that isn't wanted any more */
  const end = Math.min(asked?.[2] ? Number(asked[2]) + 1 : Infinity, size)
  // (the reader is only told that somebody reads here once it is needed: what is on the disk needs no provider)
  let here: ReturnType<FilmReader['enter']> | undefined
  let at = start
  const gone = () => { if (here) reader.leave(here) }
  signal.addEventListener('abort', gone, { once: true })
  try {
    // (said as soon as there is something to send: until then it may still turn out that nothing comes)
    const begin = () => {
      if (res.headersSent) return
      res.writeHead(q.range ? 206 : 200, {
        'content-type': q.type?.(type) ?? type,
        'content-length': end - start,
        ...(q.range ? { 'content-range': `bytes ${start}-${end - 1}/${size}` } : {}),
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
      })
    }
    if (start >= size) {
      res.writeHead(416, { 'content-range': `bytes */${size}` }).end()
      return
    }
    if (res.req.method === 'HEAD') { begin(); res.end(); return }
    let remembered = false
    while (at < end) {
      const data = here && reader.have(here)
      if (!data) {
        // What somebody read of it before, this evening, is on the disk: from there, and the provider isn't asked
        const kept = await readKept(reader.film, size, at, Math.min(end - at, PART))
        signal.throwIfAborted()
        if (kept) {
          if (here) { reader.leave(here); here = undefined }
          remembered = true
          begin()
          q.onBytes?.(kept.length)
          at += kept.length
          if (!res.write(kept)) await drained(res)
          signal.throwIfAborted()
          continue
        }
        if (!here) { here = reader.enter(at, q.guest); continue }
        if (remembered && !reader.feeds(here)) await sleep(q.stays, undefined, { signal })
        remembered = false
        signal.throwIfAborted()
        await reader.more(here)
        continue
      }
      remembered = true
      begin()
      const part = data.subarray(0, Math.min(end - at, PART))
      q.onBytes?.(part.length)
      // (kept as it is handed out, and no faster: nothing is fetched for the sake of having it)
      keepRead(reader.film, size, at, part)
      const room = res.write(part)
      reader.took(here!, part.length)
      at += part.length
      if (!room) await drained(res)
      signal.throwIfAborted()
    }
    res.end()
  } catch (e) {
    if (res.headersSent || (e instanceof AnotherFilm && q.jumped)) {
      if (!signal.aborted) q.broken?.()
      res.destroy()
      return
    }
    if (!(e instanceof AnotherFilm) || signal.aborted) throw e
  } finally {
    signal.removeEventListener('abort', gone)
    gone()
  }
  // (nothing sent yet: from the beginning, then, with what is there now)
  if (!res.headersSent && !res.destroyed) await sendFilm(res, { ...q, jumped: true })
}

/** So much at once (bytes): how far somebody has read is only known from one to the next */
const PART = 256 * 1024

/** Not a film to be read from any place (a playlist, or a provider that only ever sends all of it): passed on */
async function asItCame (res: ServerResponse, { got, body, first }: Answer, q: FilmRequest) {
  const type = got.headers.get('content-type') ?? ''
  if (q.playlist && /mpegurl/i.test(type)) { q.playlist(); return }
  const said = q.type?.(type) ?? type
  const head: Record<string, string> = { 'cache-control': 'no-store', ...(said ? { 'content-type': said } : {}) }
  for (const h of ['content-length', 'content-range', 'accept-ranges']) {
    const v = got.headers.get(h)
    if (v) head[h] = v
  }
  res.writeHead(got.status, head)
  if (res.req.method === 'HEAD') { res.end(); return }
  try {
    for (let d: Uint8Array | undefined = first; d;) {
      q.onBytes?.(d.length)
      if (!res.write(d)) await drained(res)
      if (res.destroyed) return
      const next: IteratorResult<Uint8Array> = await body.next()
      d = next.done ? undefined : next.value
    }
    res.end()
  } catch { res.destroy() /* lost on the way: nobody must take this for all of it */ }
}
