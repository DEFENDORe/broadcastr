// A long answer to another app, written as it is made: a guide of millions of programmes, a list of a hundred
// thousand films. It is never whole in memory, goes out compressed to an app that takes it so, and between two pieces
// everything else has its turn, as the channels that are on come by the same thread.

import { createGzip } from 'node:zlib'
import type { Ctx } from '../http/router'

/** So many entries of a list at once */
const AT_ONCE = 1000

export const breathe = () => new Promise<void>((r) => setImmediate(r))

interface LongAnswer {
  /** Nobody is there to read it any more */
  readonly gone: boolean
  /** The next piece. Waits until there is room for more, or the app has left. */
  write: (text: string) => Promise<void>
  end: () => void
}

const headersOf = (type: string, more: Record<string, string>) =>
  ({ 'content-type': type, 'cache-control': 'no-store', vary: 'accept-encoding', ...more })

/** Only asked what is here (HEAD): said at once, and nothing is made. How long it would be isn't known, nor said. */
export function onlyHead ({ req, res }: Ctx, type: string, more: Record<string, string> = {}): boolean {
  if (req.method !== 'HEAD') return false
  res.writeHead(200, headersOf(type, more))
  res.end()
  return true
}

export function longAnswer ({ req, res }: Ctx, type: string, more: Record<string, string> = {}): LongAnswer {
  const zip = /\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) ? createGzip({ level: 4 }) : undefined
  res.writeHead(200, headersOf(type, { ...more, ...(zip ? { 'content-encoding': 'gzip' } : {}) }))
  if (zip) {
    zip.on('error', () => res.destroy())
    // (an app that leaves in the middle takes the compressor with it)
    res.on('close', () => zip.destroy())
    zip.pipe(res)
  }
  const to = zip ?? res
  const gone = () => res.destroyed || to.destroyed
  return {
    get gone () { return gone() },
    async write (text) {
      if (!text || gone() || to.write(text) || gone()) return
      await new Promise<void>((resolve) => {
        const done = () => {
          to.off('drain', done)
          res.off('close', done)
          resolve()
        }
        to.on('drain', done)
        res.on('close', done)
      })
    },
    end () { if (!gone()) to.end() },
  }
}

/** A list as JSON, some entries at a time. `make` gets those, and how many came before them. */
export async function longList<T> (ctx: Ctx, list: T[], make: (part: T[], from: number) => unknown[]) {
  const answer = longAnswer(ctx, 'application/json; charset=utf-8')
  await answer.write('[')
  for (let i = 0; i < list.length && !answer.gone; i += AT_ONCE) {
    const text = JSON.stringify(make(list.slice(i, i + AT_ONCE), i)).slice(1, -1)
    await answer.write((i ? ',' : '') + text)
    await breathe()
  }
  await answer.write(']')
  answer.end()
}
