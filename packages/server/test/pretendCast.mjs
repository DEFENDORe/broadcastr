// A pretend Chromecast on this computer, for the tests: answers as a real one does, and fetches what it is told to play.
// No test ever looks for, or talks to, a real one: the server is told where this is (BROADCASTR_PRETEND_CAST).

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import tls from 'node:tls'
import * as esbuild from 'esbuild'
import { root } from './ownServer.mjs'

const built = await esbuild.build({
  entryPoints: [join(root, 'packages/server/src/cast/wire.ts')], bundle: true, format: 'esm', write: false, platform: 'node',
})
export const wire = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))

const MEDIA = 'urn:x-cast:com.google.cast.media'
const RECEIVER = 'urn:x-cast:com.google.cast.receiver'

/** `refuse(load)`: true when it can't play that */
export async function pretendCast (port, { refuse = () => false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bcr-cast-'))
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=cast',
    '-keyout', join(dir, 'key'), '-out', join(dir, 'cert')])
  if (made.status !== 0) throw new Error('openssl: ' + made.stderr)
  const options = { key: readFileSync(join(dir, 'key')), cert: readFileSync(join(dir, 'cert')) }
  rmSync(dir, { recursive: true, force: true })
  const tv = {
    loads: [], heard: [], fetched: [], volume: { level: 0.4, muted: false }, running: false, media: null, refuse,
    /** Says what its player does, as when somebody uses its own remote */
    say (more) {
      Object.assign(tv.media, more)
      tv.send(MEDIA, 'app-1', { type: 'MEDIA_STATUS', status: [tv.media] })
    },
    send: () => {},
    status () {
      return { volume: tv.volume, applications: tv.running ? [{ appId: 'CC1AD845', sessionId: 's1', transportId: 'app-1' }] : [] }
    },
    close: () => { for (const s of open) s.destroy(); server.close() },
  }
  const open = new Set()
  const server = tls.createServer(options, (socket) => {
    open.add(socket)
    socket.on('error', () => {}); socket.on('close', () => open.delete(socket))
    const reader = new wire.MessageReader()
    const send = tv.send = (namespace, from, what) =>
      socket.write(wire.writeMessage({ from, to: '*', namespace, text: JSON.stringify(what) }))
    socket.on('data', async (d) => {
      for (const m of reader.read(d)) {
        const said = JSON.parse(m.text)
        if (said.type === 'PING') { send(m.namespace, m.to, { type: 'PONG' }); continue }
        tv.heard.push(said)
        const { requestId } = said
        const state = () => send(RECEIVER, 'receiver-0', { type: 'RECEIVER_STATUS', requestId, status: tv.status() })
        if (said.type === 'GET_STATUS') state()
        if (said.type === 'SET_VOLUME') { Object.assign(tv.volume, said.volume); state() }
        if (said.type === 'LAUNCH') { tv.running = true; state() }
        if (said.type === 'STOP') { tv.running = false; state() }
        if (said.type === 'LOAD') {
          tv.loads.push(said)
          const got = tv.refuse(said) ? [] : await fetchAll(said.media, tv)
          if (!got.length) { send(MEDIA, 'app-1', { type: 'LOAD_FAILED', requestId }); continue }
          tv.media = {
            mediaSessionId: tv.loads.length, playerState: 'PLAYING', currentTime: said.currentTime ?? 0, media: said.media,
          }
          send(MEDIA, 'app-1', { type: 'MEDIA_STATUS', requestId, status: [tv.media] })
        }
        if (['PLAY', 'PAUSE', 'SEEK'].includes(said.type)) {
          Object.assign(tv.media, { playerState: said.type === 'PAUSE' ? 'PAUSED' : 'PLAYING' },
            said.type === 'SEEK' ? { currentTime: said.currentTime } : {})
          send(MEDIA, 'app-1', { type: 'MEDIA_STATUS', requestId, status: [tv.media] })
        }
      }
    })
  })
  await new Promise((r) => server.listen(port, '127.0.0.1', r))
  return tv
}

/** What its player would fetch: the playlist and its first segment, or the beginning of a file; and the subtitles */
async function fetchAll (media, tv) {
  const get = async (url, headers = {}) => {
    const r = await fetch(url, { headers: { origin: 'https://www.gstatic.com', ...headers } })
    const body = Buffer.from(await r.arrayBuffer())
    tv.fetched.push({ url, status: r.status, type: r.headers.get('content-type'), cors: r.headers.get('access-control-allow-origin'), body })
    return r.ok ? body : Buffer.alloc(0)
  }
  for (const t of media.tracks ?? []) await get(t.trackContentId)
  for (const p of media.metadata?.images ?? []) await get(p.url)
  if (!media.contentType.includes('mpegurl')) return get(media.contentUrl, { range: 'bytes=0-999' })
  const list = (await get(media.contentUrl)).toString()
  const first = list.split('\n').find((l) => l && !l.startsWith('#'))
  return first ? get(new URL(first, media.contentUrl).href) : Buffer.alloc(0)
}
