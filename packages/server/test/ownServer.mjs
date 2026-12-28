// A server of their own for tests that need one with an admin (password hunter22), and requests to it.

import { spawn } from 'node:child_process'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const out = (n = 9) => ({ 'x-forwarded-for': `203.0.113.${n}` })
export const cookiesOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')

export async function start (port, { args = [], env = {}, node = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bcr-sec-'))
  const base = `http://127.0.0.1:${port}`
  const proc = spawn(process.execPath, [...node, join(root, 'packages/server/dist/server.mjs'), '--port', String(port),
    '--host', '127.0.0.1', '--data', join(dir, 'server'), ...args],
  { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } })
  let log = ''
  proc.stdout.on('data', (d) => { log += d }); proc.stderr.on('data', (d) => { log += d })
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(base + path, {
      method, redirect: 'manual', headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined || body === null ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
    const text = await r.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch { /* not JSON */ }
    return { status: r.status, body: json, text, headers: r.headers }
  }
  for (let i = 0; i < 80; i++) { if (await fetch(base + '/api/status').then((r) => r.ok).catch(() => false)) break; await sleep(250) }
  const made = await call('POST', '/api/setup', { name: 'Admin', password: 'hunter22' })
  const admin = { cookie: cookiesOf(made) }
  const away = async (n = 9) => ({ cookie: cookiesOf(await call('POST', '/api/login', { userId: made.body.user.id, password: 'hunter22' }, out(n))), ...out(n) })
  const stop = async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      const gone = new Promise((r) => proc.once('exit', r)); proc.kill()
      const late = setTimeout(() => proc.kill('SIGKILL'), 8000); await gone; clearTimeout(late)
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
  /** A playlist handed in by upload, read in */
  const playlist = async (text, who = admin, name = 'List') => {
    const src = (await call('POST', '/api/sources', { type: 'm3u', name, enabled: true }, who)).body
    const up = await call('POST', `/api/sources/${src.id}/upload`, text, { ...who, 'content-type': 'text/plain' })
    if (up.status !== 200) throw new Error('upload ' + up.status + up.text)
    for (let i = 0; i < 80; i++) {
      await sleep(100)
      const now = (await call('GET', '/api/sources', null, admin)).body.find((x) => x.id === src.id)
      if (now.lastSync) return now
    }
    throw new Error('not read in: ' + log)
  }
  return { base, proc, call, admin, away, stop, playlist, dir, log: () => log, user: made.body.user }
}

/** A pretend device in the home: says what it was asked */
export function device (answer, port = 0) {
  const asked = []
  const s = http.createServer((req, res) => { asked.push(req.url); answer(req, res) })
  return new Promise((r) => s.listen(port, '127.0.0.1', () => r({ asked, url: `http://127.0.0.1:${s.address().port}`, close: () => { s.closeAllConnections(); s.close() } })))
}
