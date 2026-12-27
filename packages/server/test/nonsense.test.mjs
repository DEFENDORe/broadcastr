// Every endpoint is sent nonsense: things missing, of another kind, far too long, or no JSON at all. It is refused,
// or makes no difference, and is never a fault of the server's (src/http/shape.ts). The list of endpoints is read
// from the source, so a new one is in it by itself.
//   npm test   (npm run build first)
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanUp } from './cleanUp.mjs'

const SERVER = 7797
const base = `http://127.0.0.1:${SERVER}`
const path = (p) => fileURLToPath(new URL(p, import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'bcr-nonsense-'))
/** Not sent anything: they ask other computers, or end the server or the sign-in this goes on with */
const LEFT_OUT = /restore|\/remote|update|logout|notify\/test|servers|teams|\/sports|ffmpeg$|\/events$|setup|\/fs$/
const FIELDS = [
  'id', 'ids', 'name', 'title', 'kind', 'type', 'channelId', 'itemId', 'items', 'key', 'keys', 'list', 'group',
  'paths', 'url', 'server', 'username', 'start', 'stop', 'from', 'to', 'position', 'duration', 'minutes', 'epgKey',
  'on', 'record', 'lane', 'seen', 'watched', 'topic', 'pin', 'what', 'caps', 'quality', 'days', 'logo', 'enabled',
  'userId', 'role', 'filter', 'logins', 'tmdbId', 'season', 'sourceId', 'dir', 'offset', 'hidden', 'turn', 'via',
  'replaces', 'at', 'channels', 'play', 'sub', 'keep', 'padBefore', 'order', 'color', 'maxRating', 'kids', 'burn',
]
const VALUES = [null, 0, -1, 'x', '', '\ud800', 'a'.repeat(3000), {}, [], [null], [{}], { a: { b: 1 } }, true]
let server, cookie = '', endpoints = []

before(async () => {
  for (const file of readdirSync(path('../src/api/routes'))) {
    const text = readFileSync(path('../src/api/routes/' + file), 'utf8')
    for (const [, how, at] of text.matchAll(/\br\.(get|post|patch|del)\(\s*'(\/api\/[^']+)'/g)) {
      if (!LEFT_OUT.test(at)) endpoints.push([how === 'del' ? 'DELETE' : how.toUpperCase(), at])
    }
  }
  server = spawn(
    process.execPath,
    [path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', dir],
    { stdio: 'ignore' }
  )
  for (let i = 0; !await fetch(base + '/api/status').then((r) => r.ok, () => false); i++) {
    assert.ok(i < 100, 'the server is up')
    await new Promise((r) => setTimeout(r, 100))
  }
  const r = await fetch(base + '/api/setup', { method: 'POST', body: '{"name":"Admin","password":"pw"}' })
  cookie = r.headers.getSetCookie().map((x) => x.split(';')[0]).join('; ')
  const quiet = { updateCheck: false, tmdbEnabled: false }
  await fetch(base + '/api/admin/settings', { method: 'PATCH', headers: { cookie }, body: JSON.stringify(quiet) })
})
after(() => cleanUp(server, dir))

test('nonsense is refused, and is nobody\'s fault', async () => {
  assert.ok(endpoints.length > 100, `${endpoints.length} of them were found`)
  const all = (v) => JSON.stringify(Object.fromEntries(FIELDS.map((k) => [k, v])))
  // (all of one kind, and mixed: what comes first must not keep the rest from being looked at)
  const mixed = (n) => JSON.stringify(Object.fromEntries(FIELDS.map((k, i) => [k, VALUES[(i * 7 + n * 5) % VALUES.length]])))
  const bodies = ['', '{}', '[]', 'null', '{', ...VALUES.map(all), ...VALUES.map((_, n) => mixed(n))]
  const asked = ['', '?' + FIELDS.map((k) => k + '=x').join('&'), '?' + FIELDS.map((k) => k + '=-1').join('&') + '&t=1e999&q=%00']
  const faults = []
  for (const [method, at] of endpoints) {
    for (const id of ['nonsense', '%00%ff']) {
      const url = base + at.replace(/:\w+/g, id)
      const tries = method === 'GET' ? asked.map((q) => [url + q]) : method === 'DELETE' ? [[url]] : bodies.map((b) => [url, b])
      await Promise.all(tries.map(async ([to, body]) => {
        const r = await fetch(to, { method, body, headers: { cookie } })
        const said = await r.text()
        if (r.status >= 500) faults.push(`${r.status} ${method} ${at} ${(body ?? to).slice(0, 60)}: ${said.slice(0, 100)}`)
      }))
    }
  }
  assert.deepEqual(faults, [])
  const me = await fetch(base + '/api/me', { headers: { cookie } })
  assert.equal(me.status, 200, 'and everything goes on')
})
