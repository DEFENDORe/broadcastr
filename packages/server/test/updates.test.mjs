// Finding out about a newer version (src/data/updates.ts, core/src/lib/version.ts). GitHub here is made up.
//   npm test   (npm run build first)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { cleanUp } from './cleanUp.mjs'

const FAKE = 9953
const SERVER = 7755
const base = `http://127.0.0.1:${SERVER}`
const path = (p) => fileURLToPath(new URL(p, import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const built = await esbuild.build({
  entryPoints: [path('../../core/src/lib/version.ts')],
  bundle: true,
  format: 'esm',
  write: false,
})
const { newer } = await import('data:text/javascript,' + encodeURIComponent(built.outputFiles[0].text))

let fake, server, dir, cookie = '', release = null, asked = []
async function api (method, url, body) {
  const r = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body ? JSON.stringify(body) : undefined,
  })
  cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie
  assert.ok(r.ok, `${method} ${url}: ${r.status}`)
  return r.json()
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bcr-updates-'))
  fake = createServer((req, res) => {
    asked.push(req.headers)
    res.writeHead(release ? 200 : 404, { 'content-type': 'application/json' })
    res.end(JSON.stringify(release ?? { message: 'Not Found' }))
  }).listen(FAKE, '127.0.0.1')
  await start()
  await api('POST', '/api/setup', { name: 'Admin', password: 'pw' })
})
async function start () {
  server = spawn(
    process.execPath,
    [path('../dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', join(dir, 'data')],
    { stdio: 'ignore', env: { ...process.env, BROADCASTR_RELEASES: `http://127.0.0.1:${FAKE}/latest` } }
  )
  for (let i = 0; i < 100; i++) {
    if (await fetch(base + '/api/status').then((r) => r.ok, () => false)) break
    await sleep(200)
  }
}
after(async () => {
  fake?.close()
  await cleanUp(server, dir)
})

test('which of two versions is newer', () => {
  for (const [a, b] of [
    ['0.2.0', '0.1.0'],
    ['v0.10.0', '0.9.2'],
    ['1.0', '0.9.9'],
    ['1.0.0', '1.0.0-beta.2'],
    ['1.0.0-beta.10', '1.0.0-beta.9'],
  ]) {
    assert.ok(newer(a, b), `${a} > ${b}`)
    assert.ok(!newer(b, a), `${b} < ${a}`)
  }
  for (const odd of ['', 'latest', '1.2.3.4', '<b>2</b>', '0.1.0']) assert.ok(!newer(odd, '0.1.0'), odd)
})

test('the version is the same everywhere it is written', () => {
  const inCode = /VERSION = '([^']+)'/.exec(readFileSync(path('../src/app.ts'), 'utf8'))[1]
  for (const p of [
    '../package.json', '../../core/package.json', '../../web/package.json', '../../desktop/package.json',
    '../../../package.json',
  ]) {
    assert.equal(JSON.parse(readFileSync(path(p), 'utf8')).version, inCode, p)
  }
  const android = /versionName = "([^"]+)"/.exec(readFileSync(
    path('../../../clients/android/app/build.gradle.kts'),
    'utf8'
  ))?.[1]
  assert.equal(android, inCode, 'the Android TV app (clients/android/app/build.gradle.kts)')
})

test('nothing published yet is no trouble', async () => {
  const u = await api('POST', '/api/admin/update/check')
  assert.deepEqual([u.isNew, u.latest, u.error], [false, undefined, undefined])
  assert.ok(u.checked > 0)
  assert.equal(asked[0]['user-agent'], 'broadcastr')
  assert.equal(asked[0].cookie, undefined)
})

test('a newer one is found, and only ever linked to its own page', async () => {
  release = {
    tag_name: 'v9.1.0',
    body: 'Faster\r\nand better',
    html_url: 'https://example.com/trap',
    published_at: '2026-01-02T03:04:05Z',
  }
  let u = await api('POST', '/api/admin/update/check')
  assert.deepEqual([u.isNew, u.latest.version, u.latest.notes], [true, '9.1.0', 'Faster\nand better'])
  assert.equal(u.latest.url, 'https://github.com/DEFENDORe/broadcastr/releases')
  release = { ...release, html_url: 'https://github.com/DEFENDORe/broadcastr/releases/tag/v9.1.0' }
  u = await api('POST', '/api/admin/update/check')
  assert.equal(u.latest.url, release.html_url)
  release = { tag_name: 'nightly', body: 'x' }
  assert.equal((await api('POST', '/api/admin/update/check')).isNew, false)
})

test('a page is told which build is served', async () => {
  const r = await fetch(base + '/api/events', { headers: { cookie } })
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  let text = ''
  while (!text.includes('"hello"') || !text.endsWith('\n\n')) text += (await reader.read()).value
  await reader.cancel()
  const hello = JSON.parse(/data: (.*"hello".*)/.exec(text)[1])
  assert.match(hello.web, /^\w+$/)
  assert.ok((await (await fetch(base + '/')).text()).includes('app.js?v=' + hello.web))
})

test('that it could not look is still known after a start, and gone once it could', async () => {
  release = null
  const working = fake.listeners('request')[0]
  fake.removeAllListeners('request')
  fake.on('request', (_q, res) => { res.writeHead(500).end() })
  assert.match((await api('POST', '/api/admin/update/check')).error, /500/)
  const gone = new Promise((r) => server.once('exit', r))
  server.kill()
  await gone
  await start()
  assert.match((await api('GET', '/api/admin/update')).error, /500/)
  fake.removeAllListeners('request')
  fake.on('request', working)
  assert.equal((await api('POST', '/api/admin/update/check')).error, undefined)
})
