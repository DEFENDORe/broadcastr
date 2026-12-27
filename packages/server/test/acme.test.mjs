// Getting a certificate (remote/acme.ts, remote/csr.ts) from a pretend authority that checks what a real one does.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import tls from 'node:tls'
import { X509Certificate, createPrivateKey } from 'node:crypto'
import { buildSync } from 'esbuild'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeAcme } from './fakeAcme.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-acme-')), 'acme.mjs')
buildSync({
  entryPoints: [join(root, 'packages/server/src/remote/acme.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { getCertificate, AcmeError } = await import(pathToFileURL(out).href)

const closing = []
after(() => { for (const c of closing) c() })

/** Where the proofs are put: a server that answers as port 80 would */
const proofs = async () => {
  const files = new Map()
  const taken = []
  const server = http.createServer((req, res) => {
    const token = /^\/\.well-known\/acme-challenge\/(.+)$/.exec(req.url)?.[1]
    res.writeHead(files.has(token) ? 200 : 404)
    res.end(files.get(token) ?? '')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  closing.push(() => server.close())
  return {
    port: server.address().port,
    taken,
    prove: async (name, token, value) => {
      files.set(token, value)
      return () => { taken.push(name); files.delete(token) }
    },
  }
}

test('a name proven over http: the certificate is for it, fits its key, and the proof is taken away', async () => {
  const at = await proofs()
  const ca = await fakeAcme({ httpPort: at.port })
  closing.push(ca.close)
  let accountKey
  const got = await getCertificate(['tv.example.org'], {
    directory: ca.directory, prove: at.prove, onAccount: (k) => { accountKey = k },
  })
  const cert = new X509Certificate(got.cert)
  assert.equal(cert.subjectAltName, 'DNS:tv.example.org')
  assert.equal(cert.checkPrivateKey(createPrivateKey(got.key)), true)
  assert.equal(cert.verify(new X509Certificate(readFileSync(ca.ca)).publicKey), true)
  assert.ok(got.until > Date.now() + 80 * 86400_000)
  assert.match(got.cert.split('-----END CERTIFICATE-----')[1], /BEGIN CERTIFICATE/, 'with the one above it')
  assert.deepEqual(ca.seen.proofs, [{ name: 'tv.example.org', how: 'http' }])
  assert.deepEqual(at.taken, ['tv.example.org'])
  // …and a server can be started with it
  tls.createSecureContext({ cert: got.cert, key: got.key })
  // The account is kept: asked again with its key, no second one is made
  await getCertificate(['tv.example.org'], {
    directory: ca.directory, prove: at.prove, accountKey,
  })
  assert.equal(ca.seen.accounts, 1)
})

test('a bare address: asked for with the profile that lasts six days', async () => {
  const at = await proofs()
  const ca = await fakeAcme({ httpPort: at.port })
  closing.push(ca.close)
  const got = await getCertificate(['203.0.113.7'], { directory: ca.directory, prove: at.prove })
  assert.equal(new X509Certificate(got.cert).subjectAltName, 'IP Address:203.0.113.7')
  assert.deepEqual(ca.seen.orders, [{ identifiers: [{ type: 'ip', value: '203.0.113.7' }], profile: 'shortlived' }])
  assert.ok(got.until < Date.now() + 7 * 86400_000)
})

test('what the authority refuses is said in words, and the proof is taken away all the same', async () => {
  const at = await proofs()
  const ca = await fakeAcme({ httpPort: at.port })
  closing.push(ca.close)
  // Nothing is put where it looks
  await assert.rejects(
    getCertificate(['tv.example.org'], {
      directory: ca.directory, prove: async (name) => () => { at.taken.push(name) },
    }),
    (e) => e instanceof AcmeError && /couldn't reach this server as tv\.example\.org/.test(e.message)
  )
  assert.deepEqual(at.taken, ['tv.example.org'])
  ca.refuse({ type: 'rateLimited', detail: 'too many certificates already issued' })
  await assert.rejects(
    getCertificate(['tv.example.org'], { directory: ca.directory, prove: at.prove }),
    (e) => e instanceof AcmeError && /too many certificates/.test(e.message) && /try again later/.test(e.message)
  )
})

test('refused or not, the account is kept, and when it may be asked again is passed on', async () => {
  const at = await proofs()
  const ca = await fakeAcme({ httpPort: at.port, refuse: { type: 'rateLimited', detail: 'too many', after: 3600 } })
  closing.push(ca.close)
  let accountKey
  const ask = () => getCertificate(['tv.example.org'], {
    directory: ca.directory, prove: at.prove, accountKey, onAccount: (k) => { accountKey = k },
  })
  const soon = Date.now() + 3600_000
  await assert.rejects(ask(), (e) => e.type === 'rateLimited' && Math.abs(e.again - soon) < 10_000)
  await assert.rejects(ask())
  assert.equal(ca.seen.accounts, 1)
})

test('given up, it ends at once and takes the proof away', async () => {
  const at = await proofs()
  const ca = await fakeAcme({ httpPort: at.port })
  closing.push(ca.close)
  const wanted = new AbortController()
  await assert.rejects(getCertificate(['tv.example.org'], {
    directory: ca.directory,
    signal: wanted.signal,
    prove: async (...a) => { const undo = await at.prove(...a); wanted.abort(); return undo },
  }))
  assert.deepEqual(at.taken, ['tv.example.org'])
})
