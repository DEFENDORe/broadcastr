// A pretend certificate authority that speaks ACME as Let's Encrypt does, for the tests: it checks every
// request's signature and nonce, looks for the proof where a real one would (over HTTP, or in a DNS that is
// handed in), and signs the request it is given with a root of its own, made by openssl.
import http from 'node:http'
import { createVerify, createPublicKey, createHash, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const un64 = (s) => Buffer.from(s, 'base64url')
const ssl = (dir, ...args) => {
  const r = spawnSync('openssl', args, { cwd: dir, encoding: 'utf8' })
  if (r.status !== 0) throw new Error('openssl ' + args.join(' ') + ': ' + r.stderr)
  return r.stdout
}

/**
 * `httpPort`: where it looks for an http proof (a real one looks on 80).
 * `days`: how long its certificates last. `refuse`: a problem to answer every order with
 * (`after`: seconds until it may be asked again).
 */
export async function fakeAcme ({ httpPort, days = 90, refuse } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bcr-acme-'))
  ssl(dir, 'ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', 'ca.key')
  ssl(dir, 'req', '-x509', '-new', '-key', 'ca.key', '-subj', '/CN=Pretend Root', '-days', '2', '-out', 'ca.pem')
  const nonces = new Set()
  const accounts = new Map()
  const orders = []
  const seen = { orders: [], accounts: 0, proofs: [], refused: 0 }
  let base = ''
  const server = http.createServer(async (req, res) => {
    const send = (status, body, headers = {}) => {
      const nonce = randomBytes(8).toString('hex')
      nonces.add(nonce)
      const text = typeof body === 'string' ? body : JSON.stringify(body)
      res.writeHead(status, {
        'replay-nonce': nonce,
        'content-type': typeof body === 'string' ? 'application/pem-certificate-chain' : 'application/json',
        ...headers,
      })
      res.end(req.method === 'HEAD' ? undefined : text)
    }
    const problem = (status, type, detail, headers) =>
      send(status, { type: 'urn:ietf:params:acme:error:' + type, detail }, headers)
    if (req.url === '/directory') {
      return send(200, {
        newNonce: base + '/nonce', newAccount: base + '/account', newOrder: base + '/order',
        meta: { profiles: { classic: 'ninety days', shortlived: 'six days' } },
      })
    }
    if (req.url === '/nonce') return send(200, '')
    let raw = ''
    for await (const c of req) raw += c
    const jws = JSON.parse(raw)
    const head = JSON.parse(un64(jws.protected))
    if (!nonces.delete(head.nonce)) return problem(400, 'badNonce', 'that nonce was used or never given')
    if (head.url !== base + req.url) return problem(400, 'malformed', 'signed for another address')
    const jwk = head.jwk ?? accounts.get(head.kid)
    if (!jwk) return problem(400, 'accountDoesNotExist', 'no such account')
    const ok = createVerify('sha256').update(`${jws.protected}.${jws.payload}`)
      .verify({ key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, un64(jws.signature))
    if (!ok) return problem(400, 'malformed', 'the signature is wrong')
    const body = jws.payload ? JSON.parse(un64(jws.payload)) : undefined
    const thumb = createHash('sha256')
      .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })).digest('base64url')

    if (req.url === '/account') {
      const kid = `${base}/acct/${thumb}`
      if (!accounts.has(kid)) seen.accounts++
      accounts.set(kid, jwk)
      return send(201, { status: 'valid' }, { location: kid })
    }
    if (req.url === '/order') {
      if (refuse) {
        seen.refused++
        return problem(429, refuse.type, refuse.detail, refuse.after ? { 'retry-after': String(refuse.after) } : {})
      }
      const n = orders.length
      orders.push({
        names: body.identifiers, profile: body.profile, status: 'pending',
        authz: body.identifiers.map((id) => ({ id, status: 'pending', token: randomBytes(12).toString('hex') })),
      })
      seen.orders.push({ identifiers: body.identifiers, profile: body.profile })
      return send(201, orderOf(n), { location: `${base}/order/${n}` })
    }
    const m = /^\/(order|authz|chall|finalize|cert)\/(\d+)(?:\/(\d+))?$/.exec(req.url)
    if (!m) return problem(404, 'malformed', 'no such thing')
    const o = orders[Number(m[2])]
    const a = o.authz[Number(m[3] ?? 0)]
    if (m[1] === 'order') return send(200, orderOf(Number(m[2])))
    if (m[1] === 'authz') return send(200, authzOf(Number(m[2]), Number(m[3])))
    if (m[1] === 'chall') {
      const want = `${a.token}.${thumb}`
      // (looked at a moment later, as a real one does)
      setTimeout(async () => {
        try {
          const viaHttp = httpPort && await fetch(
            `http://127.0.0.1:${httpPort}/.well-known/acme-challenge/${a.token}`, { headers: { host: a.id.value } }
          ).then((r) => r.text()).then((t) => t.trim() === want, () => false)
          seen.proofs.push({ name: a.id.value, how: viaHttp ? 'http' : 'none' })
          if (viaHttp) a.status = 'valid'
          else { a.status = 'invalid'; a.error = { type: 'urn:ietf:params:acme:error:connection', detail: 'nothing there' } }
          if (o.authz.every((x) => x.status === 'valid')) o.status = 'ready'
        } catch (e) { a.status = 'invalid'; a.error = { detail: String(e) } }
      }, 60)
      return send(200, { status: 'processing' })
    }
    if (m[1] === 'finalize') {
      if (o.status !== 'ready') return problem(403, 'orderNotReady', 'not every name was proven')
      const n = m[2]
      writeFileSync(join(dir, `${n}.der`), un64(body.csr))
      const alt = o.names.map((id) => `${id.type === 'ip' ? 'IP' : 'DNS'}:${id.value}`).join(',')
      writeFileSync(join(dir, `${n}.ext`), `subjectAltName=${alt}\n`)
      ssl(dir, 'req', '-inform', 'der', '-in', `${n}.der`, '-noout', '-verify')
      ssl(dir, 'x509', '-req', '-inform', 'der', '-in', `${n}.der`, '-CA', 'ca.pem', '-CAkey', 'ca.key',
        '-CAcreateserial', '-days', String(o.profile === 'shortlived' ? 6 : days), '-extfile', `${n}.ext`,
        '-out', `${n}.pem`)
      o.status = 'valid'
      return send(200, orderOf(Number(n)))
    }
    return send(200, readFileSync(join(dir, `${m[2]}.pem`), 'utf8') + readFileSync(join(dir, 'ca.pem'), 'utf8'))
  })
  const orderOf = (n) => ({
    status: orders[n].status,
    authorizations: orders[n].authz.map((_, i) => `${base}/authz/${n}/${i}`),
    finalize: `${base}/finalize/${n}`,
    ...(orders[n].status === 'valid' ? { certificate: `${base}/cert/${n}` } : {}),
  })
  const authzOf = (n, i) => {
    const a = orders[n].authz[i]
    return {
      status: a.status,
      identifier: a.id,
      challenges: ['http-01'].map((type) => ({
        type, url: `${base}/chall/${n}/${i}`, token: a.token, status: a.status, ...(a.error ? { error: a.error } : {}),
      })),
    }
  }
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
  return {
    directory: base + '/directory', seen, ca: join(dir, 'ca.pem'),
    refuse: (p) => { refuse = p },
    close: () => server.close(),
  }
}
