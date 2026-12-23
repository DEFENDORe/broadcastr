// Sending video to a player: a file with ranges, a provider's answer passed on, MPEG-TS with its sound repaired.

import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import type { ServerResponse } from 'node:http'
import { HttpError, parseRange, pipeFile, drained, type Ctx } from '../http/router'
import { findSync, parsePmt, isAudioCodec, needsAudioFix, TS } from './ts'
import { spawnFfmpeg, kill } from './ffmpeg'
import { audioAacArgs, CHANNEL_IN } from './encode'

export async function sendFile (ctx: Ctx, path: string, mime: string, counted?: (bytes: number) => void) {
  // (a drive that has to spin up first, or one on the network that is gone, mustn't hold up everybody else)
  const about = await stat(path).catch(() => undefined)
  if (ctx.res.destroyed) return
  if (!about?.isFile()) throw new HttpError(404, 'The file is missing from disk.')
  const { size } = about
  const range = parseRange(ctx.req.headers.range as string | undefined, size)
  if (range === 'invalid') {
    ctx.res.writeHead(416, { 'content-range': `bytes */${size}` })
    ctx.res.end()
    return
  }
  const headers: Record<string, string | number> = {
    'content-type': mime,
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  }
  if (range) {
    headers['content-range'] = `bytes ${range.start}-${range.end}/${size}`
    headers['content-length'] = range.end - range.start + 1
    ctx.res.writeHead(206, headers)
  } else {
    headers['content-length'] = size
    ctx.res.writeHead(200, headers)
  }
  if (ctx.req.method === 'HEAD') { ctx.res.end(); return }
  const rs = createReadStream(path, range ? { start: range.start, end: range.end } : undefined)
  if (counted) rs.on('data', (c) => counted(c.length))
  pipeFile(rs, ctx.res)
}

/**
 * Pipes a web stream into a Node response with back-pressure. `whole`: the player was told how much there is. When
 * less comes the connection is broken off, so that it asks for the rest: ended properly, it would take what it has
 * for all there is, and stop in the middle of a film as if that were its end.
 */
export async function pipeWeb (
  body: ReadableStream<Uint8Array>,
  res: ServerResponse,
  onBytes: (n: number) => void,
  signal?: AbortSignal,
  whole = false
) {
  const reader = body.getReader()
  let all = false
  try {
    while (!signal?.aborted) {
      const { done, value } = await reader.read()
      if (done) { all = true; break }
      onBytes(value.length)
      if (!res.write(value)) await drained(res)
      if (res.destroyed) break
    }
  } catch { /* client or upstream went away */ } finally {
    reader.cancel().catch(() => undefined)
    if (whole && !all) res.destroy()
    else if (!res.writableEnded) res.end()
  }
}

/** MPEG-TS passthrough that converts Dolby/DTS/MP2 audio to AAC when the stream has it. */
export async function pipeTsFixed (
  body: ReadableStream<Uint8Array>,
  res: ServerResponse,
  mode: 'auto' | 'always' | 'off',
  signal: AbortSignal,
  label: string
) {
  const reader = body.getReader()
  const head: Uint8Array[] = []
  let size = 0
  let pmt = null as ReturnType<typeof parsePmt>
  const t0 = Date.now()
  while (mode === 'auto' && !pmt && size < 4 * 1024 * 1024 && Date.now() - t0 < 4000) {
    const { done, value } = await reader.read()
    if (done) break
    head.push(value); size += value.length
    const joined = Buffer.concat(head)
    if (findSync(joined) >= 0) pmt = parsePmt(joined)
  }
  const audio = (pmt ?? []).filter((s) => isAudioCodec(s.codec))
  const fix = mode === 'always'
    || (mode === 'auto'
      && audio.length > 0
      && !audio.some((a) => a.codec === 'aac')
      && audio.some((a) => needsAudioFix(a.codec)))
  const rest = new ReadableStream<Uint8Array>({
    start (c) { for (const h of head) c.enqueue(h) },
    async pull (c) { const { done, value } = await reader.read(); if (done) c.close(); else c.enqueue(value) },
    cancel () { reader.cancel().catch(() => undefined) },
  })
  if (!fix) return pipeWeb(rest, res, () => undefined, signal)
  const p = spawnFfmpeg(
    [
      ...CHANNEL_IN,
      '-map',
      '0:v?',
      '-map',
      '0:a:0?',
      '-c:v',
      'copy',
      ...audioAacArgs(),
      '-f',
      'mpegts',
      'pipe:1',
    ],
    { label: label + ' (audio → AAC)', kind: 'audio' },
    true
  )
  p.stdin!.on('error', () => undefined)
  res.on('close', () => kill(p))
  p.stdout.pipe(res)
  const nodeIn = Readable.fromWeb(rest as any)
  nodeIn.on('error', () => kill(p))
  // When the viewer leaves, ffmpeg is killed: stop reading from the provider too
  p.on('exit', () => { nodeIn.destroy(); reader.cancel().catch(() => undefined) })
  res.on('close', () => { nodeIn.destroy(); reader.cancel().catch(() => undefined) })
  nodeIn.pipe(p.stdin!)
  void TS
}
