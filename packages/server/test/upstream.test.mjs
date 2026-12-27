// Asking the outside world for something (net/fetch.ts): addresses with a login in them, and the ones that may
// never lead into the home network.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import dns from 'node:dns'
import { gzipSync } from 'node:zlib'
import { buildSync } from 'esbuild'
import { mkdtempSync, readFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-upstream-')), 'fetch.mjs')
/** What a name leads to here, one answer after another (the last one stays) */
const names = new Map()
let lookups = 0
const real = dns.lookup
dns.lookup = (host, opts, done) => {
  const list = names.get(host)
  if (!list) return real(host, opts, done)
  lookups++
  done(null, [{ address: list.length > 1 ? list.shift() : list[0], family: 4 }])
}
syncBuiltinESMExports()
// (nothing here goes out: this computer itself stands in for a public address while `selfIsPublic` is set)
const source = join(root, 'packages/server/src/net/fetch.ts')
const text = readFileSync(source, 'utf8').replace('a === 127', '(a === 127 && !globalThis.selfIsPublic)')
buildSync({
  stdin: { contents: text, loader: 'ts', resolveDir: dirname(source) },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { upstream, getJson, shortText } = await import(pathToFileURL(out).href)

const asked = []
let onClosed
const server = http.createServer((req, res) => {
  asked.push({ url: req.url, login: req.headers.authorization, host: req.headers.host })
  if (req.url === '/moved') { res.writeHead(302, { location: '/list' }).end(); return }
  if (req.url === '/home') { res.writeHead(302, { location: 'http://192.168.0.1/' }).end(); return }
  if (req.url === '/silent') return
  // (/to?<address>: on to there, and /round: on to itself, for ever)
  if (req.url.startsWith('/to?')) {
    res.writeHead(302, { location: decodeURIComponent(req.url.slice(4)) }).end()
    return
  }
  if (req.url === '/round') { res.writeHead(302, { location: '/round' }).end(); return }
  if (req.url === '/endless') { res.write('on and on'); res.on('close', () => onClosed()); return }
  if (req.url === '/packed') { res.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync('unpacked')); return }
  if (req.url === '/json') { res.end('{"a":1}'); return }
  res.end('here')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
after(() => { server.close(); server.closeAllConnections() })
const BASIC = 'Basic ' + Buffer.from('bob:s3cret/').toString('base64')

test('a login in front of the host goes in a header, and what the answer lists is found with it', async () => {
  const res = await upstream(`http://bob:s3cret%2F@127.0.0.1:${port}/moved`)
  assert.equal(await res.text(), 'here')
  assert.deepEqual(asked.splice(0).map((a) => [a.url, a.login]), [['/moved', BASIC], ['/list', BASIC]])
  assert.equal(new URL('seg.ts', res.url).href, `http://bob:s3cret%2F@127.0.0.1:${port}/seg.ts`)
  assert.deepEqual(await getJson(`http://bob:x@127.0.0.1:${port}/json`), { a: 1 })
  // One the caller sends itself goes before it
  asked.length = 0
  await upstream(`http://bob:x@127.0.0.1:${port}/`, { headers: { Authorization: 'Bearer y' } })
  assert.equal(asked.splice(0)[0].login, 'Bearer y')
})

test('no message ever has the address or the login in it', async () => {
  for (const [url, who] of [
    ['http://bob:s3cret@host:99999/x', 'your provider'], ['http://bob:s3cret@host:99999/x'],
    ['http://bob:s3cret@127.0.0.1:1/x', 'your provider'], ['http://bob:s3cret@127.0.0.1:1/x'],
  ]) await assert.rejects(upstream(url, { who }), (e) => !/bob|s3cret|99999/.test(e.message))
})

test('an answer is read as far as it may be long', async () => {
  assert.equal(await shortText(await upstream(`http://127.0.0.1:${port}/`), 10), 'here')
  await assert.rejects(upstream(`http://127.0.0.1:${port}/`).then((r) => shortText(r, 2)), /far too long/)
  await assert.rejects(upstream(`http://127.0.0.1:${port}/moved`, { noRedirect: true }))
})

test('the home network is refused by the connection itself, whatever its name', async () => {
  asked.length = 0
  names.set('home.example', ['127.0.0.1'])
  for (const at of ['127.0.0.1', '[::1]', '[::ffff:127.0.0.1]', 'home.example']) {
    await assert.rejects(upstream(`http://${at}:${port}/`, { publicOnly: true }), (e) => e.status === 403)
  }
  assert.deepEqual(asked, [])
})

test('a public address: redirects, packed answers and logins as ever, and a name is looked up once', async () => {
  globalThis.selfIsPublic = true
  const at = `out.example:${port}`
  names.set('out.example', ['127.0.0.1', '192.168.0.1'])
  lookups = 0
  const get = (path, login = '') => upstream(`http://${login}${at}${path}`, { publicOnly: true })
  // (looked up beforehand as well, the connection would have gone to the second answer)
  assert.equal(await (await get('/')).text(), 'here')
  assert.equal(lookups, 1)
  names.set('out.example', ['127.0.0.1'])
  assert.equal(await (await get('/packed')).text(), 'unpacked')
  asked.length = 0
  assert.equal(await (await get('/moved', 'bob:s3cret%2F@')).text(), 'here')
  assert.deepEqual(asked.map((a) => [a.url, a.login]), [['/moved', BASIC], ['/list', BASIC]])
  await assert.rejects(get('/home'), (e) => e.status === 403)
  // One that never ends is let go of when it is given up
  const ctrl = new AbortController()
  const endless = await upstream(`http://${at}/endless`, { publicOnly: true, signal: ctrl.signal })
  const closed = new Promise((resolve) => { onClosed = resolve })
  ctrl.abort()
  await assert.rejects(endless.text())
  await closed
  await assert.rejects(upstream(`http://${at}/silent`, { publicOnly: true, timeout: 100 }), (e) => e.status === 504)
  globalThis.selfIsPublic = false
})

test('a public address that sends the request on: every step is looked at, and there is an end to them', async () => {
  globalThis.selfIsPublic = true
  names.set('one.example', ['127.0.0.1'])
  names.set('two.example', ['127.0.0.1'])
  names.set('home.example', ['192.168.0.1'])
  const at = (name, to) => `http://${name}.example:${port}${to ? '/to?' + encodeURIComponent(to) : '/last'}`
  const get = (url) => upstream(url, { publicOnly: true })
  const refused = (url, status) => assert.rejects(get(url), (e) => e.status === status, `${url} should give ${status}`)
  asked.length = 0
  // From one to the next is fine, and only the server a login is for gets it
  assert.equal(await (await get(at('one', at('two')).replace('//', '//bob:s3cret%2F@'))).text(), 'here')
  assert.deepEqual(asked.splice(0).map((x) => [x.host.split('.')[0], x.login]), [['one', BASIC], ['two', undefined]])
  // The home network, as a name and in numbers, at the first step and at the second
  for (const home of [`http://home.example:${port}/`, 'http://192.168.0.1/', 'http://[::1]/', 'http://169.254.169.254/']) {
    await refused(at('one', home), 403)
    await refused(at('one', at('two', home)), 403)
  }
  for (const other of ['file:///etc/passwd', 'ftp://two.example/x', 'data:text/plain,x']) await refused(at('one', other), 400)
  await refused(at('one', 'http://'), 502)
  asked.length = 0
  await refused(`http://one.example:${port}/round`, 502)
  assert.equal(asked.length, 6, 'the first and five more')
  globalThis.selfIsPublic = false
})
