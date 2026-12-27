// The web client's own files (src/http/static.ts): how long a browser keeps each, how they are made small, and what
// is no file of the client's.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { brotliCompressSync } from 'node:zlib'
import { build } from 'esbuild'

const dir = mkdtempSync(join(tmpdir(), 'bcr-web-'))
const web = join(dir, 'web')
let server
/** (http and not fetch, which unpacks what it gets and tidies the address) */
const get = (path, headers = {}, method = 'GET') => new Promise((done, failed) => {
  const { port } = server.address()
  http.request({ port, path, headers, method }, (res) => {
    const parts = []
    res.on('data', (d) => parts.push(d))
    res.on('end', () => done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }))
  }).on('error', failed).end()
})

before(async () => {
  mkdirSync(join(web, 'assets', 'chunks'), { recursive: true })
  mkdirSync(join(dir, 'web-other'))
  writeFileSync(join(dir, 'web-other', 'secret.txt'), 'not yours')
  writeFileSync(join(web, 'index.html'), '<h1>one</h1>')
  writeFileSync(join(web, 'icon.png'), 'png')
  writeFileSync(join(web, 'assets', 'app.js'), 'let app = 1')
  writeFileSync(join(web, 'assets', 'app.js.br'), brotliCompressSync('let app = 1'))
  writeFileSync(join(web, 'assets', 'chunks', 'a-ABC.js'), 'let a = 1')
  const outfile = join(dir, 'static.mjs')
  await build({
    entryPoints: [fileURLToPath(new URL('../src/http/static.ts', import.meta.url))],
    outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'error',
  })
  const { staticFiles } = await import(pathToFileURL(outfile).href)
  const serve = staticFiles(web)
  server = http.createServer((req, res) => void serve(req, res, new URL(req.url, 'http://x')))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
})
after(() => { server?.close(); rmSync(dir, { recursive: true, force: true }) })

test('what has its version in its address is kept for a year, and nothing else is', async () => {
  for (const p of ['/assets/app.js?v=1', '/assets/chunks/a-ABC.js']) {
    assert.match((await get(p)).headers['cache-control'], /max-age=31536000, immutable/, p)
  }
  for (const p of ['/', '/assets/app.js', '/icon.png']) assert.equal((await get(p)).headers['cache-control'], 'no-cache', p)
})

test('asked for again it is a few bytes, until there is something else in it', async () => {
  const first = await get('/')
  const same = await get('/', { 'if-none-match': first.headers.etag })
  assert.equal(same.status, 304)
  assert.equal(same.body.length, 0)
  // (as long as before, and from the same second)
  const when = new Date(0)
  writeFileSync(join(web, 'index.html'), '<h1>two</h1>')
  utimesSync(join(web, 'index.html'), when, when)
  const now = await get('/', { 'if-none-match': first.headers.etag })
  assert.equal(now.status, 200)
  assert.equal(String(now.body), '<h1>two</h1>')
})

test('as small as the browser can take it, and never one kind under the other\'s tag', async () => {
  const br = await get('/assets/app.js', { 'accept-encoding': 'gzip, deflate, br' })
  const zip = await get('/assets/app.js', { 'accept-encoding': 'gzip' })
  const plain = await get('/assets/app.js')
  assert.deepEqual([br, zip, plain].map((r) => r.headers['content-encoding']), ['br', 'gzip', undefined])
  assert.equal(new Set([br, zip, plain].map((r) => r.headers.etag)).size, 3)
  assert.equal(br.headers.vary, 'accept-encoding')
  // (made without its small copy, as while developing: still served)
  assert.equal((await get('/', { 'accept-encoding': 'br, gzip' })).headers['content-encoding'], 'gzip')
  const head = await get('/assets/app.js', {}, 'HEAD')
  assert.equal(head.body.length, 0)
  assert.equal(head.headers['content-length'], '11')
})

test('a part of an older build is not found; any other address is the app', async () => {
  assert.equal((await get('/assets/chunks/gone-XYZ.js')).status, 404)
  const page = await get('/somewhere')
  assert.equal(page.status, 200)
  assert.match(page.headers['content-type'], /text\/html/)
})

test('nothing outside the client\'s own folder', async () => {
  for (const p of ['/..%2fweb-other%2fsecret.txt', '/%2e%2e%2f%2e%2e%2fetc%2fpasswd']) {
    const r = await get(p)
    assert.equal(r.status, 403, p)
    assert.doesNotMatch(String(r.body), /not yours|root:/)
  }
})
