// Remote access: the server reachable from outside the home over https, with nothing to set up by hand. It asks
// the router for a port (remote/portMap.ts), finds out what the home is called out there (a domain of the
// admin's own, or the bare address), gets a certificate for that (remote/acme.ts), and answers on a second
// listener with it. It looks again every few minutes: a home's address changes, a router forgets a port, a
// certificate runs out.

import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { X509Certificate } from 'node:crypto'
import type { App } from '../app'
import { countedAs } from '../http/whoAsks'
import { isPrivateIp } from '../net/fetch'
import { getCertificate, AcmeError } from './acme'
import { openPort, renewPort, closePort, publicAddress, NoMapping, type Mapping, type MapOpts } from './portMap'

export type RemoteMode = 'off' | 'domain' | 'ip'

export interface RemoteState {
  mode: RemoteMode
  /** What it is busy with, in words (blank: nothing) */
  doing: string
  /** The address to use away from home, once it works */
  url?: string
  publicIp?: string
  /** `asked`: the router was asked to open it. `ok` false with `why`: it has to be forwarded by hand. */
  port: { asked: boolean, ok: boolean, how?: string, external: number, local: number, why?: string }
  /** Where port 80 has to arrive for a certificate, when the router wasn't asked or refused (0: nowhere) */
  proofPort: number
  cert?: { name: string, until: number }
  /** It answers at the home's outside address, asked from inside (undefined: that can't be found out from here) */
  reachable?: true
  /** The router's own address out there, when that is another router's network and not the internet */
  behind?: string
  /** What stops it, in words */
  problem?: string
}

interface Kept { name: string, cert: string, key: string, until: number, from: number }
/** How asking for a certificate went that didn't come, for one name (`key`), and when it is asked for again */
interface Tries { key: string, fails: number, next: number, limited: boolean, problem: string, byHand: boolean }

/** What went wrong is tried again after so long */
const SOON_AGAIN = 15 * 60_000
/**
 * A certificate that didn't come is asked for again after so long, the last of these over and over. Let's Encrypt
 * forgives one failed proof every twelve minutes and refuses after five in an hour, also what would work by then.
 */
const CERT_AGAIN = [SOON_AGAIN, 30 * 60_000, 3600_000, 2 * 3600_000, 6 * 3600_000]
/** Connections from outside at once: far more than a home needs, and fewer than a computer has room for */
const MOST_CONNECTIONS = 500
/** ...and from one address: a house full of devices needs a fraction of it */
const MOST_FROM_ONE = 100
/**
 * A request from outside has so long to arrive (an upload is over by then or broken off), or half-sent ones would
 * stay open for ever. How long the answer takes doesn't count: a film or a channel goes on for hours.
 */
const REQUEST_MS = 5 * 60_000

const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const CARRIER_NAT = 'Your internet provider shares one address between several homes (carrier NAT), so nothing can '
  + 'reach this server from outside. Some providers give a home an address of its own if asked; a VPN works too.'

/** (a setting from a copy that had other ways is off) */
const modeOf = (m: string): RemoteMode => (m === 'domain' || m === 'ip' ? m : 'off')

const behindRouter = (at: string) => `Another router is in front of yours (yours has the address ${at} there, which is `
  + "none of the internet's)."

/** Carrier NAT's own addresses: 100.64.0.0 to 100.127.255.255 */
const isCarrierNat = (ip: string) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)

/** To renew: a third of its time is left (six days for an address, ninety for a name). Or there is none. */
const isDue = (kept: Kept | undefined) => !kept || kept.until - Date.now() < (kept.until - kept.from) / 3

/** The port on the internet's side: whatever an admin typed that is a port, else the usual one. Not 80, which is
 *  where the certificate is proven. */
const portOf = (p: unknown) => {
  const n = Math.floor(Number(p))
  return n >= 1 && n <= 65535 && n !== 80 ? n : 443
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export class Remote {
  state: RemoteState
  private tls?: https.Server
  private proofs?: http.Server
  /** What a certificate authority is shown on port 80 */
  private tokens = new Map<string, string>()
  private mapping?: Mapping
  /** The port it was asked for with (the router may have given another) */
  private mappedFor = 0
  /** When the router was last asked to open it */
  private askedAt = 0
  /** The router's address out there, whatever it is */
  private lineIp?: string
  private settledAt = 0
  private queue: Promise<void> = Promise.resolve()
  /** What it is doing right now can be given up */
  private going?: AbortController
  /** Counts the wishes: only the last one is seen to */
  private wish = 0
  /** The problem that was logged last: the same one isn't written down every quarter of an hour */
  private logged = ''
  private timer?: ReturnType<typeof setInterval>
  private stopped = false
  /** Pretend routers (the tests) */
  private router: MapOpts | undefined
  private readonly tlsPort: number
  private readonly proofPort: number
  /** Port 80 was not opened by the router for the last proof */
  private no80 = false

  constructor (
    private app: App,
    private o: { mainPort: number, onRequest: (req: http.IncomingMessage, res: http.ServerResponse) => void }
  ) {
    this.tlsPort = o.mainPort + 1
    this.proofPort = o.mainPort + 2
    try { this.router = JSON.parse(process.env.BROADCASTR_TEST_ROUTER ?? 'null') ?? undefined } catch { /* none */ }
    this.state = this.blank()
  }

  private blank (): RemoteState {
    const st = this.app.settings
    return {
      mode: modeOf(st.remote), doing: '', proofPort: 0,
      port: { asked: false, ok: false, external: portOf(st.remotePort), local: this.tlsPort },
    }
  }

  start () {
    this.app.onSettings((s, before) => {
      const keys = ['remote', 'remoteDomain', 'remotePort', 'remoteOpenPort', 'acmeApi'] as const
      if (!keys.some((k) => s[k] !== before[k])) return
      this.forgive()
      void this.soon()
    })
    if (modeOf(this.app.settings.remote) !== 'off') void this.soon()
    this.timer = setInterval(() => { void this.look() }, 5 * 60_000)
    this.timer.unref?.()
    return this
  }

  /** Sets it up (again): one at a time. A newer wish gives up what is being done for the last one. */
  soon () {
    const mine = ++this.wish
    this.going?.abort()
    // (turned off, nobody gets in from this moment on; the router is told in its turn)
    if (modeOf(this.app.settings.remote) === 'off') this.shut()
    return this.inTurn(async (signal) => { if (mine === this.wish) await this.settle(signal) })
  }

  /** An admin asks for it: what went wrong before is forgotten, unless the authority itself said to wait */
  again () {
    if (this.state.doing) return this.queue
    this.forgive()
    return this.soon()
  }

  private forgive () {
    const t = this.app.db.kvGet<Tries>('remote.tries')
    if (t && !(t.limited && t.next > Date.now())) this.app.db.kvSet('remote.tries', null)
  }

  private inTurn (work: (signal: AbortSignal) => Promise<void>) {
    this.queue = this.queue.then(async () => {
      if (this.stopped) return
      const mine = this.going = new AbortController()
      try {
        await work(mine.signal)
      } catch (e) {
        if (mine.signal.aborted) return
        this.app.log('error', `remote access: ${e instanceof Error ? e.stack ?? e.message : e}`)
        this.tell({ doing: '', problem: 'Something went wrong setting it up. It will be tried again in a few minutes.' })
      }
    })
    return this.queue
  }

  async stop () {
    this.stopped = true
    clearInterval(this.timer)
    this.going?.abort()
    this.shut()
    // (what it was in the middle of may have opened a port by now: that is taken away as well)
    await Promise.race([this.queue.then(() => this.down()), sleep(3000)])
  }

  private tell (patch: Partial<RemoteState>) {
    this.state = { ...this.state, ...patch }
    this.app.changed(['remote'])
  }

  private note (problem = '') {
    if (problem && problem !== this.logged) this.app.log('warn', `remote access: ${problem}`)
    this.logged = problem
  }

  /** It doesn't work, so there is no address to show */
  private fail (problem: string) {
    this.note(problem)
    this.tell({ doing: '', problem, url: undefined, reachable: undefined })
  }

  /** Nobody gets in any more */
  private shut () {
    for (const s of [this.tls, this.proofs]) { s?.close(); s?.closeAllConnections() }
    this.tls = this.proofs = undefined
  }

  private async down () {
    this.shut()
    await this.unmap()
  }

  private async unmap () {
    const m = this.mapping
    this.mapping = undefined
    if (m) await closePort(m)
  }

  private listen (server: net.Server, port: number) {
    return new Promise<boolean>((resolve) => {
      server.on('error', () => resolve(false))
      server.listen(port, () => resolve(true))
    })
  }

  // ---------------------------------------------------------------- the whole of it, in order

  private async settle (signal: AbortSignal) {
    const st = this.app.settings
    const mode = modeOf(st.remote)
    this.settledAt = Date.now()
    if (mode === 'off') {
      await this.down()
      this.logged = ''
      this.state = this.blank()
      this.app.changed(['remote'])
      return
    }
    const wanted = portOf(st.remotePort)
    this.state = { ...this.blank(), doing: 'Starting…', cert: this.state.cert, url: this.state.url }
    this.app.changed(['remote'])

    // The listener that answers from outside. Without a certificate yet it only refuses, which is fine.
    if (!this.tls) {
      const server = https.createServer({ minVersion: 'TLSv1.2', handshakeTimeout: 10_000 }, this.o.onRequest)
      server.keepAliveTimeout = 65_000
      server.requestTimeout = REQUEST_MS
      server.maxConnections = MOST_CONNECTIONS
      server.on('tlsClientError', () => undefined)
      const from = new Map<string, number>()
      server.on('connection', (c: net.Socket) => {
        const ip = countedAs(c.remoteAddress ?? '')
        const n = (from.get(ip) ?? 0) + 1
        if (n > MOST_FROM_ONE) { c.destroy(); return }
        from.set(ip, n)
        c.once('close', () => { if (from.get(ip) === 1) from.delete(ip); else from.set(ip, from.get(ip)! - 1) })
      })
      if (!await this.listen(server, this.tlsPort)) {
        return this.fail(`Port ${this.tlsPort} on this computer is taken by another program; remote access needs it.`)
      }
      this.tls = server
      signal.throwIfAborted()
    }
    const listener = this.tls

    // The router
    const port = await this.openMain(wanted, !!st.remoteOpenPort, signal)
    const raw = this.mapping?.publicIp ?? await publicAddress({ ...this.router, signal }).catch(() => undefined)
    signal.throwIfAborted()
    // (a router without a line says 0.0.0.0, such as just after a power cut)
    const noLine = raw === '0.0.0.0'
    this.lineIp = noLine ? undefined : raw
    const behind = raw && !noLine && isPrivateIp(raw) ? raw : undefined
    const publicIp = behind ? undefined : this.lineIp
    this.tell({ port, publicIp, behind })
    if (behind && isCarrierNat(behind)) return this.fail(CARRIER_NAT)

    // What the home is called out there
    let name: string
    if (mode === 'ip') {
      if (noLine) return this.fail('Your router has no connection to the internet right now. It is looked at again soon.')
      if (behind) {
        return this.fail(`${behindRouter(behind)} So your home's address isn't known here: use a domain instead.`)
      }
      if (!publicIp) {
        return this.fail("The router didn't say which address your home has on the internet. Use a domain instead.")
      }
      name = publicIp
    } else {
      name = st.remoteDomain.trim().toLowerCase()
      if (!HOST.test(name)) return this.fail('Type the name your domain gives this server, such as tv.example.org.')
    }

    let kept = this.app.db.kvGet<Kept>('remote.cert')
    if (kept?.name !== name) kept = undefined
    let problem: string | undefined
    if (isDue(kept)) {
      const got = await this.certificate(name, behind, signal)
      if ('problem' in got) problem = got.problem; else kept = got
      // (one that is still good goes on being used, and it is tried again)
      if (kept && kept.until < Date.now()) kept = undefined
    }
    if (!kept) return this.fail(problem ?? 'There is no certificate.')
    listener.setSecureContext({ cert: kept.cert, key: kept.key, minVersion: 'TLSv1.2' })

    const host = net.isIPv6(name) ? `[${name}]` : name
    const url = `https://${host}${port.external === 443 ? '' : ':' + port.external}`
    this.tell({ doing: 'Looking whether it can be reached…', cert: { name, until: kept.until } })
    const reachable = await this.reachable(name, publicIp, port.external, kept.cert)
    signal.throwIfAborted()
    const was = this.app.db.kvGet<string>('remote.url')
    if (was !== url) {
      this.app.db.kvSet('remote.url', url)
      this.app.log('info', 'remote access: the address for outside the home is set')
      // (one that changed is one every device away from home has to be told. Not the address itself: this goes
      // over a public service)
      if (was) {
        this.app.phone?.tell({
          kind: 'server', title: 'The address for away from home has changed',
          text: 'The new one is in Settings → Remote access.',
        })
      }
    }
    this.note(problem)
    this.tell({ doing: '', url, reachable, problem })
  }

  /** The router's port for the listener: kept if there is one, else opened. Says how it went, for the page. */
  private async openMain (wanted: number, ask: boolean, signal: AbortSignal): Promise<RemoteState['port']> {
    const port = { asked: ask, ok: false, external: wanted, local: this.tlsPort }
    if (this.mapping && (!ask || this.mappedFor !== wanted)) await this.unmap()
    if (!ask) return port
    this.tell({ doing: 'Asking your router to open a port…' })
    this.askedAt = Date.now()
    try {
      // (noted down before anything else is done: given up at this moment, it still has to be taken away)
      this.mapping = this.mapping && await renewPort(this.mapping)
      this.mapping ??= await openPort(this.tlsPort, wanted, { ...this.router, signal })
      this.mappedFor = wanted
      signal.throwIfAborted()
      return { ...port, ok: true, how: this.mapping.how, external: this.mapping.external || wanted }
    } catch (e) {
      signal.throwIfAborted()
      return { ...port, why: e instanceof NoMapping ? e.message : 'the router could not be asked' }
    }
  }

  /** A new certificate, or what stops it. One that didn't come isn't asked for again before its time. */
  private async certificate (
    name: string, behind: string | undefined, signal: AbortSignal
  ): Promise<Kept | { problem: string }> {
    const { db, settings } = this.app
    const key = `${name}|${settings.acmeApi}`
    let tries = db.kvGet<Tries>('remote.tries') ?? undefined
    if (tries?.key !== key) tries = undefined
    if (tries && Date.now() < tries.next) {
      this.tell({ proofPort: tries.byHand ? this.proofPort : 0 })
      return { problem: tries.problem }
    }
    this.tell({ doing: 'Getting a certificate…' })
    this.no80 = false
    try {
      const got = await getCertificate([name], {
        directory: settings.acmeApi || undefined,
        accountKey: db.kvGet<string>('remote.account'),
        onAccount: (k) => db.kvSet('remote.account', k),
        prove: (_n, token, value) => this.onPort80(token, value, signal),
        log: (line) => this.app.log('info', `remote access: ${line}`),
        signal,
      })
      signal.throwIfAborted()
      if (got.until <= Date.now()) {
        throw new AcmeError("By this computer's clock the new certificate is over already. Is the clock right?")
      }
      const kept = { name, cert: got.cert, key: got.key, until: got.until, from: got.from }
      db.kvSet('remote.cert', kept)
      db.kvSet('remote.tries', null)
      this.app.log('info', `remote access: a new certificate, good until ${new Date(got.until).toISOString().slice(0, 10)}`)
      this.tell({ proofPort: 0 })
      return kept
    } catch (e) {
      signal.throwIfAborted()
      const said = e instanceof AcmeError ? e : undefined
      let problem = said?.message ?? `No certificate could be had: ${(e as Error).message}`
      // (it was looked for on port 80 and not found: what to do about that comes before what the authority said)
      const unseen = said?.type === 'connection' || said?.type === 'unauthorized'
      const byHand = unseen && this.no80
      if (byHand) problem = `${this.port80ByHand()} ${problem}`
      if (unseen && behind) problem = `${behindRouter(behind)} Port 80 has to be forwarded there too. ${problem}`
      const fails = (tries?.fails ?? 0) + 1
      const next = Math.max(
        Date.now() + CERT_AGAIN[Math.min(fails, CERT_AGAIN.length) - 1], said?.again ?? 0
      )
      db.kvSet('remote.tries', { key, fails, next, limited: said?.type === 'rateLimited', problem, byHand })
      this.tell({ proofPort: byHand ? this.proofPort : 0 })
      return { problem }
    }
  }

  // ---------------------------------------------------------------- proofs for the certificate authority

  /** The authority reads this on port 80: a listener that serves nothing else, and the router is asked for 80 */
  private port80ByHand () {
    const asked = this.app.settings.remoteOpenPort
    return `A certificate for ${this.app.settings.remote === 'ip' ? 'an address' : 'a domain of your own'} is ` +
      `checked on port 80${asked ? ', which your router would not open by itself' : ''}: forward port 80 (TCP) ` +
      `on your router to this computer's port ${this.proofPort}, then try again.`
  }

  private async onPort80 (token: string, value: string, signal: AbortSignal) {
    this.tokens.set(token, value)
    if (!this.proofs) {
      const server = http.createServer((req, res) => {
        const proof = this.tokens.get(/^\/\.well-known\/acme-challenge\/([\w-]+)$/.exec(req.url ?? '')?.[1] ?? '')
        res.writeHead(proof ? 200 : 404, { 'content-type': 'text/plain' })
        res.end(proof ?? '')
      })
      if (!await this.listen(server, this.proofPort)) {
        this.tokens.delete(token)
        throw new AcmeError(`Port ${this.proofPort} on this computer is taken by another program; the certificate `
          + 'is proven there.')
      }
      this.proofs = server
    }
    let mapped: Mapping | undefined
    if (this.app.settings.remoteOpenPort) {
      // (port 80 and no other: the authority asks nowhere else)
      mapped = await openPort(this.proofPort, 80, { ...this.router, lifetime: 600, exact: true, signal })
        .catch(() => undefined)
    }
    this.no80 = !mapped
    this.tell({ proofPort: mapped ? 0 : this.proofPort })
    return async () => {
      this.tokens.delete(token)
      if (mapped) await closePort(mapped)
    }
  }

  // ---------------------------------------------------------------- can it be reached?

  private async reachable (
    name: string, publicIp: string | undefined, port: number, cert: string
  ): Promise<true | undefined> {
    // From inside: by the home's own address, which many routers send back in, and many don't. So a yes says that the
    // router lets it in, and no answer says nothing.
    if (!publicIp) return undefined
    const mine = new X509Certificate(cert).fingerprint256
    return new Promise((resolve) => {
      const s = tls.connect({
        host: publicIp, port, servername: net.isIP(name) ? undefined : name, rejectUnauthorized: false, timeout: 4000,
      })
      const done = (v?: true) => { s.destroy(); resolve(v) }
      s.on('secureConnect', () => done(s.getPeerX509Certificate()?.fingerprint256 === mine || undefined))
      s.on('timeout', () => done())
      s.on('error', () => done())
    })
  }

  // ---------------------------------------------------------------- keeping it

  private look () {
    if (modeOf(this.app.settings.remote) === 'off' || this.stopped || this.state.doing) return this.queue
    return this.inTurn((signal) => this.keep(signal))
  }

  /** Is all as it was? The port is asked for again each time, as a router that was restarted has forgotten it. */
  private async keep (signal: AbortSignal) {
    const st = this.app.settings
    if (modeOf(st.remote) === 'off') return
    const now = Date.now()
    let ip: string | undefined
    if (st.remoteOpenPort && this.mapping) {
      const was = this.mapping
      const still = await renewPort(was)
      if (still) this.mapping = still
      signal.throwIfAborted()
      if (still?.external !== was.external) { void this.soon(); return }
      ip = still.publicIp
    } else if (st.remoteOpenPort && now - this.askedAt > SOON_AGAIN) {
      this.askedAt = now
      const wanted = portOf(st.remotePort)
      this.mapping = await openPort(this.tlsPort, wanted, { ...this.router, signal }).catch(() => undefined)
      this.mappedFor = wanted
      signal.throwIfAborted()
      if (this.mapping) { void this.soon(); return }
    }
    ip ??= await publicAddress({ ...this.router, signal }).catch(() => undefined)
    signal.throwIfAborted()
    const moved = !!ip && ip !== '0.0.0.0' && ip !== this.lineIp
    // (once a day anyway, and what went wrong is tried again sooner)
    const since = now - this.settledAt
    const due = since > SOON_AGAIN && (!!this.state.problem || isDue(this.app.db.kvGet<Kept>('remote.cert')))
    if (moved || due || since > 24 * 3600_000) void this.soon()
  }
}
