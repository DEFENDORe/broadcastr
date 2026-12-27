// Image proxy with a disk cache: channel logos and posters load from the server (no mixed-content
// problems, no hotlink blocks, fast on the LAN, and the provider never sees viewers' IPs).

import {
  createReadStream, existsSync, statSync, writeFileSync, readFileSync, mkdirSync,
  copyFileSync,
} from 'node:fs'
import { readdir, rm, stat } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { createHash } from 'node:crypto'
import type { App } from '../app'
import { HttpError, pipeFile, type Ctx } from './router'
import { upstream } from '../net/fetch'
import { Shrinker, WIDTHS, pictureFile } from './shrink'

const MAX = 12 * 1024 * 1024
/** The whole image may take this long; a server that drips it out slower is given up on */
const DOWNLOAD_MS = 20_000

/**
 * Reads an image, stopping as soon as it is bigger than we keep (a server can say "image" and send anything,
 * for ever)
 */
async function readCapped (res: Response): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0)
  const reader = res.body.getReader()
  const parts: Uint8Array[] = []
  let size = Number(res.headers.get('content-length')) > MAX ? MAX + 1 : 0
  while (size <= MAX) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(parts)
    size += value.length
    parts.push(value)
  }
  reader.cancel().catch(() => undefined)
  throw new HttpError(413, 'Image too large')
}
const KEEP = 90 * 24 * 3600_000
const IMAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
const EXT_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
}

export class Images {
  private inflight = new Map<string, Promise<{ file: string, type: string }>>()
  private small: Shrinker
  constructor (private app: App) {
    this.small = new Shrinker(app.paths.images)
    // Trim the cache once a day (oldest first) to ~1 GB
    const tidy = () => void this.trim(1024 * 1024 * 1024)
    setInterval(tidy, 24 * 3600_000).unref?.()
    // (and soon after the start: a computer that is switched off every night never runs for a whole day)
    setTimeout(tidy, 5 * 60_000).unref?.()
  }

  private get pinnedDir () { return join(this.app.paths.images, '..', 'artwork') }

  /**
   * Keeps an image (artwork of your own movies and shows, like Plex's metadata folder): stored outside the
   * trimmed cache, so it's served locally until it is too old to keep (`forgetOld`), however much else there is.
   */
  async pin (url: string | undefined) {
    if (!url || !/^https?:\/\//i.test(url)) return
    const key = createHash('sha1').update(url).digest('hex')
    const dest = join(this.pinnedDir, key)
    if (existsSync(dest + '.type')) return
    try {
      const { file, type } = await this.fetch(url)
      mkdirSync(this.pinnedDir, { recursive: true })
      copyFileSync(file, dest)
      writeFileSync(dest + '.type', type)
    } catch { /* try again on the next pass */ }
  }

  /** Image hosts that are slow or failing right now: host → { strikes, until } */
  private hosts = new Map<string, { strikes: number, slowUntil: number, active: number, queue: (() => void)[] }>()
  /** Addresses that recently failed (missing, not an image…): not asked again for a while */
  private bad = new Map<string, number>()
  private host (url: string) {
    let h = ''
    try { h = new URL(url).host } catch { /* bad url */ }
    let e = this.hosts.get(h)
    if (!e) { e = { strikes: 0, slowUntil: 0, active: 0, queue: [] }; this.hosts.set(h, e) }
    return e
  }

  private cached (url: string) {
    const key = createHash('sha1').update(url).digest('hex')
    const pinned = join(this.pinnedDir, key)
    if (existsSync(pinned + '.type')) return { file: pinned, type: readFileSync(pinned + '.type', 'utf8') }
    const file = join(this.app.paths.images, key)
    if (existsSync(file + '.type')) return { file, type: readFileSync(file + '.type', 'utf8') }
    return null
  }

  /** `lanToo`: an address on the home network may be asked (never for somebody outside it) */
  private fetch (url: string, lanToo = true) {
    const hit = this.cached(url)
    if (hit) return Promise.resolve(hit)
    const key = createHash('sha1').update(url).digest('hex')
    const file = join(this.app.paths.images, key)
    const running = this.inflight.get(key)
    if (running) return running
    const badUntil = this.bad.get(key)
    if (badUntil && badUntil > Date.now()) return Promise.reject(new HttpError(404, 'Image not available'))
    const h = this.host(url)
    const p = (async () => {
      // A few at a time per host, so one slow image server can't pile up hundreds of requests
      if (h.active >= 4) await new Promise<void>((r) => h.queue.push(r))
      h.active++
      try {
        const res = await upstream(url, {
          timeout: 10_000,
          publicOnly: !this.app.settings.allowLan || !lanToo,
          headers: { accept: 'image/*,*/*;q=0.5' },
          signal: AbortSignal.timeout(DOWNLOAD_MS),
        })
        if (!res.ok) {
          res.body?.cancel().catch(() => undefined)
          throw new HttpError(res.status === 404 ? 404 : 502, `Image: HTTP ${res.status}`)
        }
        const type = (res.headers.get('content-type') || '').split(';')[0]
          || EXT_MIME[extname(new URL(url).pathname).toLowerCase()]
          || 'image/jpeg'
        if (!/^image\//.test(type)) {
          res.body?.cancel().catch(() => undefined)
          throw new HttpError(415, 'Not an image')
        }
        const buf = await readCapped(res)
        writeFileSync(file, buf)
        writeFileSync(file + '.type', type)
        h.strikes = 0
        return { file, type }
      } catch (e) {
        // Missing / not an image: don't ask again for an hour. Unreachable: ten minutes.
        this.bad.set(key, Date.now() + (e instanceof HttpError && e.status !== 502 ? 3600_000 : 600_000))
        if (this.bad.size > 20_000) this.bad.clear()
        if (!(e instanceof HttpError) || e.status === 502) this.strike(h)
        throw e
      } finally {
        h.active--
        h.queue.shift()?.()
      }
    })().finally(() => this.inflight.delete(key))
    this.inflight.set(key, p)
    p.catch(() => undefined)
    return p
  }

  private strike (h: { strikes: number, slowUntil: number }) {
    if (++h.strikes >= 3) h.slowUntil = Date.now() + 5 * 60_000
  }

  /**
   * Browsers only open six connections to a server. An image that takes long to fetch must not
   * hold one of them (and everything queued behind it), so the answer never waits more than a
   * moment: the fetch carries on in the background and the image is there next time.
   */
  async serve (ctx: Ctx) {
    const url = ctx.query.get('u') ?? ''
    if (!/^https?:\/\//i.test(url)) throw new HttpError(400, 'Bad image URL')
    const hit = this.cached(url)
    if (hit) return this.sendSized(ctx, createHash('sha1').update(url).digest('hex'), hit)
    const h = this.host(url)
    const slow = h.slowUntil > Date.now()
    const job = this.fetch(url, !ctx.outside)
    const WAIT = slow ? 0 : 2500
    const got = await Promise.race([
      job.catch((e) => e as Error),
      new Promise<'late'>((r) => setTimeout(() => r('late'), WAIT)),
    ])
    if (got === 'late') {
      if (!slow) this.strike(h)
      ctx.res.writeHead(504, { 'cache-control': 'no-store', 'retry-after': '6' }); ctx.res.end()
      return
    }
    if (got instanceof Error) throw got
    return this.sendSized(ctx, createHash('sha1').update(url).digest('hex'), got)
  }

  /** The width asked for (`w`), when it is one on offer */
  private width (ctx: Ctx) {
    const w = Number(ctx.query.get('w'))
    return WIDTHS.includes(w) ? w : 0
  }

  /** Sends a kept picture, no wider than asked for. `key` stands for exactly this picture. */
  private async sendSized (ctx: Ctx, key: string, whole: { file: string, type: string }, maxAge = 7 * 86400) {
    const width = this.width(ctx)
    const small = width ? await this.soon(this.small.shrink(key, width, pictureFile(whole.file))) : null
    if (ctx.res.destroyed) return
    if (small === 'late') this.send(ctx, whole.file, whole.type, 60)
    else this.send(ctx, small?.file ?? whole.file, small?.type ?? whole.type, maxAge)
  }

  /**
   * Waits a moment for a small copy. A server too busy to make it in time sends the whole picture; the copy is
   * there next time.
   */
  private soon<T> (job: Promise<T>): Promise<T | 'late'> {
    let timer: ReturnType<typeof setTimeout>
    return Promise.race([
      job,
      new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), 2000) }),
    ]).finally(() => clearTimeout(timer))
  }

  /**
   * A picture from a media server, which is asked again each time: only the small copies are kept, and those
   * for a week
   */
  async sendFrom (ctx: Ctx, id: string, open: () => Promise<Response>) {
    const width = this.width(ctx)
    const key = createHash('sha1').update(`${id}|${Math.floor(Date.now() / (7 * 86400_000))}`).digest('hex')
    const ready = width ? this.small.ready(key, width) : null
    if (ready) { this.send(ctx, ready.file, ready.type, 7 * 86400); return }
    const res = await open()
    const type = (res.headers.get('content-type') || 'image/jpeg').split(';')[0]
    const whole = await readCapped(res)
    const small = width ? await this.soon(this.small.shrink(key, width, () => Promise.resolve(whole))) : null
    if (ctx.res.destroyed) return
    if (small && small !== 'late') { this.send(ctx, small.file, small.type, 7 * 86400); return }
    ctx.res.writeHead(200, {
      'content-type': /^image\//.test(type) ? type : 'image/jpeg',
      'content-length': whole.length,
      'cache-control': 'private, max-age=604800',
      'x-content-type-options': 'nosniff',
      'content-security-policy': IMAGE_CSP,
    })
    ctx.res.end(whole)
  }

  send (ctx: Ctx, file: string, type: string, maxAge: number) {
    const size = statSync(file).size
    ctx.res.writeHead(200, {
      'content-type': type,
      'content-length': size,
      'cache-control': `private, max-age=${maxAge}`,
      'x-content-type-options': 'nosniff',
      // These images come from providers and guides, not from us. An SVG can carry script, and
      // opened in its own tab it would run as the signed-in user: the sandbox makes it inert.
      // (Inside <img> nothing changes.)
      'content-security-policy': IMAGE_CSP,
    })
    if (ctx.req.method === 'HEAD') { ctx.res.end(); return }
    pipeFile(createReadStream(file), ctx.res)
  }

  sendLocal (ctx: Ctx, path: string) {
    if (!existsSync(path)) throw new HttpError(404, 'Image missing')
    const { mtimeMs, size } = statSync(path)
    // (replaced by another picture of the same name, it is another picture)
    const key = createHash('sha1').update(`${path}|${mtimeMs}|${size}`).digest('hex')
    return this.sendSized(ctx, key, { file: path, type: EXT_MIME[extname(path).toLowerCase()] ?? 'image/jpeg' }, 3600)
  }

  /**
   * Pictures from TMDB may be kept for six months, and what is kept doesn't say where it came from: so none is
   * for longer than that. Three months for each of the two folders, as one gets its pictures from the other.
   */
  async forgetOld (now = Date.now()): Promise<number> {
    let gone = 0
    for (const dir of [this.pinnedDir, this.app.paths.images]) {
      const names = (await readdir(dir).catch(() => [])).filter((f) => !f.endsWith('.type'))
      for (let i = 0; i < names.length; i += 200) {
        await Promise.all(names.slice(i, i + 200).map(async (f) => {
          const file = join(dir, f)
          // (what kind it is was written when the picture came; a copy has the age of what it was copied from)
          const s = await stat(file + '.type').catch(() => stat(file)).catch(() => undefined)
          if (!s || now - s.mtimeMs < KEEP) return
          await rm(file + '.type', { force: true }).catch(() => undefined)
          await rm(file, { force: true }).catch(() => undefined)
          if (dir === this.pinnedDir) gone++
        }))
      }
    }
    return gone
  }

  /**
   * Removes the pictures looked at longest ago until what is left fits. There are tens of thousands of them: they
   * are looked at a few hundred at a time and never while everything else waits, as a channel that plays comes
   * through the same thread.
   */
  async trim (maxBytes: number) {
    try {
      const dir = this.app.paths.images
      const names = (await readdir(dir)).filter((f) => !f.endsWith('.type'))
      const files: { f: string, size: number, t: number }[] = []
      for (let i = 0; i < names.length; i += 200) {
        files.push(...await Promise.all(names.slice(i, i + 200).map(async (f) => {
          const s = await stat(join(dir, f)).catch(() => undefined)
          return { f, size: s?.size ?? 0, t: s?.atimeMs ?? 0 }
        })))
      }
      let total = files.reduce((n, x) => n + x.size, 0)
      for (const x of files.sort((a, b) => a.t - b.t)) {
        if (total <= maxBytes) break
        // (what kind of picture it is goes first: that is what says it is here)
        await rm(join(dir, x.f + '.type'), { force: true })
        await rm(join(dir, x.f), { force: true })
        total -= x.size
      }
    } catch { /* the next day */ }
  }
}
