// The web client's own files: found, made small once, and kept by the browser for as long as each may be. What has its
// version in its address never changes and is kept for a year; everything else is asked for each time, and answered in
// a few bytes while it is the same.

import { createHash } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

const gz = promisify(gzip)

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
}
const TEXT = ['.js', '.css', '.html', '.svg', '.json', '.webmanifest']
const YEAR = 'public, max-age=31536000, immutable'
/** So many files are kept in memory (the client has some 150, asked for in one or two ways) */
const MOST = 400

interface Packed { body: Buffer, tag: string }

const isFile = (path: string) => { try { return statSync(path).isFile() } catch { return false } }

export function staticFiles (webDir: string) {
  const kept = new Map<string, Promise<Packed>>()

  const make = async (file: string, how: 'br' | 'gzip' | ''): Promise<Packed> => {
    const plain = await readFile(file)
    // (by what is in it: two builds may have the same size, and in an image the same date too)
    const tag = `"${createHash('sha1').update(plain).digest('base64url')}${how && '-' + how}"`
    // (the smallest there is takes seconds to make: web/build.mjs has done it, and it lies beside the file)
    const body = how === 'br' ? await readFile(file + '.br') : how === 'gzip' ? await gz(plain, { level: 6 }) : plain
    return { body, tag }
  }
  const packed = (file: string, how: 'br' | 'gzip' | '') => {
    const st = statSync(file)
    const key = `${file}:${how}:${st.mtimeMs}:${st.size}`
    let p = kept.get(key)
    if (!p) {
      p = make(file, how)
      kept.set(key, p)
      p.catch(() => kept.delete(key))
      if (kept.size > MOST) kept.delete(kept.keys().next().value!)
    }
    return p
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    let path = url.pathname
    try { path = decodeURIComponent(path) } catch { /* served as index.html below */ }
    let file = normalize(join(webDir, path))
    if (file !== webDir && !file.startsWith(webDir + sep)) {
      res.writeHead(403)
      res.end()
      return
    }
    if (path.includes('\0') || !isFile(file)) {
      // (a part of an older build: the page takes "not found" for that, and would take a page for its program)
      if (path.startsWith('/assets/')) {
        res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' })
        res.end('Not found')
        return
      }
      file = join(webDir, 'index.html')
    }
    if (!existsSync(file)) {
      res.writeHead(503, { 'content-type': 'text/plain' })
      res.end('broadcastr server is running, but the web client has not been built.')
      return
    }
    const ext = extname(file)
    const named = /^\/assets\/(chunks|fonts)\//.test(path)
      || (path.startsWith('/assets/') && url.searchParams.has('v'))
    const accepts = String(req.headers['accept-encoding'] || '')
    const text = TEXT.includes(ext)
    const how = !text ? ''
      : /\bbr\b/.test(accepts) && isFile(file + '.br') ? 'br'
        : /\bgzip\b/.test(accepts) ? 'gzip' : ''
    const { body, tag } = await packed(file, how)
    const headers: Record<string, string | number> = {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': named ? YEAR : 'no-cache',
      etag: tag,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      // (no other site may show the app inside a page of its own, and have somebody click in it unawares)
      'x-frame-options': 'SAMEORIGIN',
      ...(text ? { vary: 'accept-encoding' } : {}),
    }
    if (String(req.headers['if-none-match'] ?? '').split(/\s*,\s*/).some((t) => t.replace(/^W\//, '') === tag)) {
      res.writeHead(304, headers)
      res.end()
      return
    }
    res.writeHead(200, { ...headers, ...(how ? { 'content-encoding': how } : {}), 'content-length': body.length })
    res.end(req.method === 'HEAD' ? undefined : body)
  }
}
