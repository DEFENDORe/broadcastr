// Getting a certificate from Let's Encrypt (or any authority that speaks ACME, RFC 8555), for a name or for a
// bare address. That the name is ours is proven by answering on port 80 (http-01). Putting the proof there is
// handed in by whoever calls: this file only talks to the authority.

import {
  createHash, createSign, generateKeyPairSync, createPrivateKey, createPublicKey, X509Certificate, type KeyObject,
} from 'node:crypto'
import net from 'node:net'
import { shortText, upstream, type FetchOpts } from '../net/fetch'
import { certificateRequest } from './csr'

const LETS_ENCRYPT = 'https://acme-v02.api.letsencrypt.org/directory'

/** One request, answer and all, may take this long (ms), and an answer be this big (bytes) */
const REQUEST_MS = 30_000
const MOST = 1024 * 1024

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url')

export interface AcmeOpts {
  /** The authority's directory (another one for the tests) */
  directory?: string
  /** The account's key, as it was kept (PEM); a new account is made without one */
  accountKey?: string
  /** The account is there: its key (PEM), to keep, whatever becomes of the certificate (few may be made in a day) */
  onAccount?: (key: string) => void
  /**
   * Puts the proof where the authority will look, and takes it away again (the function it returns):
   * `value` is served at /.well-known/acme-challenge/<token> on port 80.
   */
  prove: (name: string, token: string, value: string) => Promise<() => Promise<void> | void>
  log?: (line: string) => void
  signal?: AbortSignal
}

export interface Issued {
  /** The certificate with the ones above it (PEM) */
  cert: string
  /** Its private key (PEM) */
  key: string
  /** From when to when it is good */
  from: number
  until: number
}

export class AcmeError extends Error {
  /** `type`: what kind of refusal, as the authority has it ("connection"). `again`: when it may be asked again. */
  constructor (message: string, public type?: string, public again?: number) { super(message) }
}
const kind = (type?: string) => type?.split(':').pop()

/** "Retry-After", in seconds or as a date, as a time */
function againAt (res: Response): number | undefined {
  const v = res.headers.get('retry-after')
  const at = !v ? NaN : /^\d+$/.test(v.trim()) ? Date.now() + Number(v) * 1000 : Date.parse(v)
  return Number.isNaN(at) ? undefined : at
}

/** What the authority said went wrong, in words an admin can do something with */
function inWords (type: string | undefined, detail: string | undefined, name: string) {
  const what = kind(type)
  if (what === 'rateLimited') {
    return `Let's Encrypt was asked too often for ${name} lately. It will try again later. (${detail})`
  }
  if (what === 'connection' || what === 'unauthorized' || what === 'dns' || what === 'tls') {
    return `Let's Encrypt couldn't reach this server as ${name}: ${detail}`
  }
  if (what === 'rejectedIdentifier') return `Let's Encrypt gives no certificate for ${name}: ${detail}`
  return `Let's Encrypt refused: ${detail || what || 'no reason given'}`
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(new AcmeError('Stopped.')); return }
  const stop = () => { clearTimeout(t); reject(new AcmeError('Stopped.')) }
  const t = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve() }, ms)
  signal?.addEventListener('abort', stop, { once: true })
})

class Account {
  private nonce?: string
  private kid?: string
  private dir!: Record<string, any>
  readonly key: KeyObject
  private jwk: { crv: string, kty: string, x: string, y: string }

  constructor (private opts: AcmeOpts) {
    this.key = opts.accountKey
      ? createPrivateKey(opts.accountKey)
      : generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey
    const { crv, kty, x, y } = createPublicKey(this.key).export({ format: 'jwk' }) as Record<string, string>
    this.jwk = { crv, kty, x, y }
  }

  /** What an authority compares a proof with: the token, and the account it was given to */
  proof (token: string) {
    return `${token}.${b64(createHash('sha256').update(JSON.stringify(this.jwk)).digest())}`
  }

  /** One request and the whole of its answer, for as long as REQUEST_MS and no longer */
  private async ask (url: string, init: Pick<FetchOpts, 'method' | 'body' | 'headers'> = {}) {
    const late = AbortSignal.timeout(REQUEST_MS)
    const { signal } = this.opts
    try {
      const res = await upstream(url, {
        ...init, timeout: REQUEST_MS, signal: signal ? AbortSignal.any([signal, late]) : late,
      })
      return { res, text: await shortText(res, MOST) }
    } catch (e) {
      if (late.aborted) throw new AcmeError('Let\'s Encrypt took too long to answer.')
      throw e
    }
  }

  async open () {
    const { res, text } = await this.ask(this.opts.directory ?? LETS_ENCRYPT)
    if (!res.ok) throw new AcmeError(`Let's Encrypt isn't answering (${res.status}).`, undefined, againAt(res))
    this.dir = JSON.parse(text) as Record<string, any>
    const made = await this.post(this.dir.newAccount, { termsOfServiceAgreed: true })
    this.kid = made.res.headers.get('location') ?? undefined
    if (!this.kid) throw new AcmeError("Let's Encrypt gave no account.")
    this.opts.onAccount?.(this.key.export({ type: 'pkcs8', format: 'pem' }) as string)
  }

  get profiles (): string[] { return Object.keys(this.dir.meta?.profiles ?? {}) }
  get newOrder (): string { return this.dir.newOrder }

  private async fresh () {
    const { res } = await this.ask(this.dir.newNonce, { method: 'HEAD' })
    const n = res.headers.get('replay-nonce')
    if (!n) throw new AcmeError("Let's Encrypt isn't answering.")
    return n
  }

  /** One signed request. `payload` undefined is a signed "give me this" (POST-as-GET). */
  async post (url: string, payload?: unknown, again = true): Promise<{ res: Response, text: string }> {
    const nonce = this.nonce ?? await this.fresh()
    this.nonce = undefined
    const head = b64(JSON.stringify({
      alg: 'ES256', nonce, url, ...(this.kid ? { kid: this.kid } : { jwk: this.jwk }),
    }))
    const body = payload === undefined ? '' : b64(JSON.stringify(payload))
    const signature = b64(
      createSign('sha256').update(`${head}.${body}`).sign({ key: this.key, dsaEncoding: 'ieee-p1363' })
    )
    const { res, text } = await this.ask(url, {
      method: 'POST',
      headers: { 'content-type': 'application/jose+json' },
      body: JSON.stringify({ protected: head, payload: body, signature }),
    })
    this.nonce = res.headers.get('replay-nonce') ?? undefined
    if (res.ok) return { res, text }
    let problem: Problem = {}
    try { problem = JSON.parse(text) as Problem } catch { /* it gave no reason */ }
    // (a nonce that went stale meanwhile: the answer came with a new one)
    if (again && problem.type?.endsWith(':badNonce')) return this.post(url, payload, false)
    throw new AcmeError(inWords(problem.type, problem.detail, 'this server'), kind(problem.type), againAt(res))
  }

  async get<T> (url: string): Promise<T> { return JSON.parse((await this.post(url)).text) as T }
}

interface Order { status: string, authorizations: string[], finalize: string, certificate?: string, error?: Problem }
interface Problem { type?: string, detail?: string }
interface Authz {
  status: string
  identifier: { value: string }
  challenges: { type: string, url: string, token: string, status: string, error?: Problem }[]
}

/** From when to when a certificate (PEM) is good, by its own word: this computer's clock may have been wrong */
function goodFor (cert: string): { from: number, until: number } {
  try {
    const { validFrom, validTo } = new X509Certificate(cert)
    return { from: Date.parse(validFrom) || 0, until: Date.parse(validTo) || 0 }
  } catch {
    return { from: 0, until: 0 }
  }
}

/**
 * A certificate for `names`. Throws an AcmeError that says in words why there is none. An address gets one that
 * lasts six days (the authority's `shortlived` profile, the only one it gives addresses); a name, ninety.
 */
export async function getCertificate (names: string[], opts: AcmeOpts): Promise<Issued> {
  const log = opts.log ?? (() => undefined)
  const account = new Account(opts)
  await account.open()
  const anAddress = names.some((n) => net.isIP(n))
  const order = await account.post(account.newOrder, {
    identifiers: names.map((n) => ({ type: net.isIP(n) ? 'ip' : 'dns', value: n })),
    ...(anAddress && account.profiles.includes('shortlived') ? { profile: 'shortlived' } : {}),
  })
  const orderUrl = order.res.headers.get('location')!
  let state = JSON.parse(order.text) as Order
  const undo: (() => Promise<void> | void)[] = []
  try {
    for (const url of state.authorizations) {
      const authz = await account.get<Authz>(url)
      if (authz.status === 'valid') continue
      const name = authz.identifier.value
      const ch = authz.challenges.find((c) => c.type === 'http-01')
      if (!ch) throw new AcmeError(`Let's Encrypt offers no way to prove ${name} that this server can use.`)
      undo.push(await opts.prove(name, ch.token, account.proof(ch.token)))
      log(`asking Let's Encrypt to look at ${name}`)
      await account.post(ch.url, {})
      for (let i = 0; ; i++) {
        const now = await account.get<Authz>(url)
        if (now.status === 'valid') break
        const failed = now.challenges.find((c) => c.error)?.error
        if (now.status === 'invalid' || failed) {
          throw new AcmeError(inWords(failed?.type, failed?.detail, name), kind(failed?.type))
        }
        if (i > 40) throw new AcmeError(`Let's Encrypt took too long to look at ${name}.`)
        await sleep(Math.min(1000 + i * 500, 5000), opts.signal)
      }
    }
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const csr = b64(certificateRequest(privateKey, publicKey, names))
    state = JSON.parse((await account.post(state.finalize, { csr })).text) as Order
    for (let i = 0; state.status !== 'valid'; i++) {
      if (state.status === 'invalid') throw new AcmeError(inWords(state.error?.type, state.error?.detail, names[0]))
      if (i > 40) throw new AcmeError("Let's Encrypt took too long to make the certificate.")
      await sleep(Math.min(1000 + i * 500, 5000), opts.signal)
      state = await account.get<Order>(orderUrl)
    }
    const { text: cert } = await account.post(state.certificate!)
    if (!/-----BEGIN CERTIFICATE-----/.test(cert)) throw new AcmeError("Let's Encrypt sent no certificate.")
    return {
      cert,
      key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
      ...goodFor(cert),
    }
  } finally {
    for (const u of undo) { try { await u() } catch { /* it runs out by itself */ } }
  }
}
