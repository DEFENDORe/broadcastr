// Answers that are large and seldom another: a whole catalogue as a list. Turning ten megabytes into text and
// compressing them took a fifth of a second of the server's one thread for every device that asked, and a page
// that starts again asked for all of it again. So the bytes that were sent are kept, with a tag that says what
// was in them: the next device gets them as they are, and a page that still has them is told so, in a few bytes.
//
// What an answer is kept under has to name everything it depends on (the list's own key does). The tag is made
// from the answer itself, so two that are the same have the same one, whoever asks and whenever.

import { createHash } from 'node:crypto'
import { gzip } from 'node:zlib'
import { promisify } from 'node:util'
import type { Ctx } from './router'

const gz = promisify(gzip)
/** How much is kept ready to send (bytes, compressed), and of how many answers the tag is remembered */
const MOST_BYTES = 24 * 1024 * 1024
const MOST_TAGS = 400

interface Kept { tag: string, bytes: Buffer | null }

export class KeptAnswers {
  private kept = new Map<string, Kept>()
  private making = new Map<string, Promise<{ tag: string, bytes: Buffer }>>()
  private size = 0

  /** The answer under `key`, made when it isn't kept: sent, or "as you have it" to whoever has it */
  async send (ctx: Ctx, key: string, make: () => Promise<unknown> | unknown): Promise<void> {
    // (somebody who can't take it compressed gets it the plain way: there are next to none)
    if (!/\bgzip\b/.test(String(ctx.req.headers['accept-encoding'] ?? ''))) return ctx.json(await make())
    const has = String(ctx.req.headers['if-none-match'] ?? '')
    const same = (tag: string) => {
      ctx.res.writeHead(304, { etag: tag, 'cache-control': 'private, no-cache', vary: 'accept-encoding' })
      ctx.res.end()
    }
    const known = this.kept.get(key)
    // (asked for again: the last to go when there is too much)
    if (known) { this.kept.delete(key); this.kept.set(key, known) }
    // Its tag is enough for a page that has that very answer; anybody else needs the bytes
    if (known && has === known.tag) return same(known.tag)
    const { tag, bytes } = known?.bytes ? { tag: known.tag, bytes: known.bytes } : await this.make(key, make)
    if (has === tag) return same(tag)
    ctx.res.writeHead(200, {
      etag: tag,
      'cache-control': 'private, no-cache',
      vary: 'accept-encoding',
      'content-type': 'application/json; charset=utf-8',
      'content-encoding': 'gzip',
      'content-length': bytes.length,
    })
    ctx.res.end(ctx.req.method === 'HEAD' ? undefined : bytes)
  }

  /** Once for all who ask at the same moment */
  private make (key: string, make: () => Promise<unknown> | unknown): Promise<{ tag: string, bytes: Buffer }> {
    let coming = this.making.get(key)
    if (!coming) {
      coming = (async () => {
        const text = JSON.stringify((await make()) ?? null)
        const tag = '"' + createHash('sha1').update(text).digest('hex').slice(0, 20) + '"'
        const bytes = await gz(text, { level: 4 })
        // (one too large to keep is still sent to whoever asked for it, and its tag remembered)
        this.keep(key, { tag, bytes: bytes.length <= MOST_BYTES / 2 ? bytes : null })
        return { tag, bytes }
      })().finally(() => this.making.delete(key))
      this.making.set(key, coming)
    }
    return coming
  }

  private keep (key: string, k: Kept) {
    const was = this.kept.get(key)
    if (was?.bytes) this.size -= was.bytes.length
    this.kept.delete(key)
    this.kept.set(key, k)
    this.size += k.bytes?.length ?? 0
    // The oldest give up their bytes first, then their tags
    for (const old of this.kept.values()) {
      if (this.size <= MOST_BYTES) break
      if (old !== k && old.bytes) { this.size -= old.bytes.length; old.bytes = null }
    }
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= MOST_TAGS) break
      const old = this.kept.get(oldest)!
      if (old.bytes) this.size -= old.bytes.length
      this.kept.delete(oldest)
    }
  }
}
