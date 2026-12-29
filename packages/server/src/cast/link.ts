// The connection to one Chromecast: opens it, keeps it alive, starts the player every one of them has (the "default
// media receiver"), tells that player what to do, and passes on what it says.

import tls from 'node:tls'
import { MessageReader, writeMessage } from './wire'

const CONNECTION = 'urn:x-cast:com.google.cast.tp.connection'
const HEARTBEAT = 'urn:x-cast:com.google.cast.tp.heartbeat'
const RECEIVER = 'urn:x-cast:com.google.cast.receiver'
const MEDIA = 'urn:x-cast:com.google.cast.media'
/** Google's own player, on every one of them */
const PLAYER_APP = 'CC1AD845'
const ME = 'sender-broadcastr'
const DEVICE = 'receiver-0'

const CONNECT_MS = 8000
/** A TV that is asleep takes its time to start the player (ms) */
const LAUNCH_MS = 25_000
const ANSWER_MS = 20_000
const PING_MS = 5000
/** Nothing heard for this long (ms): it has gone */
const SILENT_MS = 20_000

interface Said { type?: string, requestId?: number, [k: string]: any }

/** What its player says it is doing */
export interface MediaStatus {
  mediaSessionId: number
  playerState?: 'IDLE' | 'PLAYING' | 'PAUSED' | 'BUFFERING' | 'LOADING'
  idleReason?: 'FINISHED' | 'ERROR' | 'CANCELLED' | 'INTERRUPTED'
  currentTime?: number
  media?: { contentId?: string, duration?: number }
}
export interface Volume { level?: number, muted?: boolean }

export class CastLink {
  onVolume: (v: Volume) => void = () => undefined
  onMedia: (m: MediaStatus) => void = () => undefined
  /** The player was closed over there, or something else was started on it */
  onTaken: () => void = () => undefined
  onClose: () => void = () => undefined

  private socket?: tls.TLSSocket
  private asked = new Map<number, { yes: (m: Said) => void, no: (e: Error) => void, timer: NodeJS.Timeout }>()
  private requests = 0
  private heard = 0
  private beat?: NodeJS.Timeout
  /** The player, once it runs: where to send to, and what to call it when it is to stop */
  private app?: { transport: string, session: string }
  private media?: number
  closed = false

  constructor (private host: string, private port: number) {}

  /** This computer's address as the device reaches it */
  get here () { return (this.socket?.localAddress ?? '').replace(/^::ffff:/, '') }

  async open () {
    const reader = new MessageReader()
    await new Promise<void>((yes, no) => {
      // (each has a certificate it made itself, so there is nothing to check it against. What it is told is an
      // address on this server that plays this one thing, and no sign-in)
      const socket = this.socket = tls.connect({ host: this.host, port: this.port, rejectUnauthorized: false })
      const late = setTimeout(() => socket.destroy(new Error('no answer')), CONNECT_MS)
      socket.setNoDelay(true)
      socket.on('secureConnect', () => { clearTimeout(late); yes() })
      socket.on('error', (e) => { clearTimeout(late); no(e) })
      socket.on('close', () => { clearTimeout(late); no(new Error('closed')); this.gone() })
      socket.on('data', (piece: Buffer) => {
        this.heard = performance.now()
        try {
          for (const m of reader.read(piece)) this.hear(m.namespace, m.from, JSON.parse(m.text || '{}') as Said)
        } catch { socket.destroy() }
      })
    })
    this.heard = performance.now()
    this.tell(CONNECTION, DEVICE, { type: 'CONNECT' })
    this.beat = setInterval(() => {
      if (performance.now() - this.heard > SILENT_MS) this.socket?.destroy()
      else this.tell(HEARTBEAT, DEVICE, { type: 'PING' })
    }, PING_MS)
    await this.ask(RECEIVER, DEVICE, { type: 'GET_STATUS' })
  }

  /** (what was said last still goes out) */
  close () {
    this.socket?.end()
    setTimeout(() => this.socket?.destroy(), 1000).unref()
    this.gone()
  }

  private gone () {
    if (this.closed) return
    this.closed = true
    clearInterval(this.beat)
    for (const a of this.asked.values()) { clearTimeout(a.timer); a.no(new Error('closed')) }
    this.asked.clear()
    this.onClose()
  }

  private hear (namespace: string, from: string, m: Said) {
    if (namespace === HEARTBEAT) { if (m.type === 'PING') this.tell(HEARTBEAT, from, { type: 'PONG' }); return }
    if (namespace === CONNECTION) {
      if (m.type === 'CLOSE' && from === this.app?.transport) this.lost()
      return
    }
    if (m.type === 'RECEIVER_STATUS') {
      if (m.status?.volume) this.onVolume(m.status.volume)
      const apps: any[] = m.status?.applications ?? []
      if (this.app && !apps.some((a) => a.sessionId === this.app!.session)) this.lost()
    }
    const waits = m.requestId ? this.asked.get(m.requestId) : undefined
    if (waits) {
      this.asked.delete(m.requestId!)
      clearTimeout(waits.timer)
      if (/ERROR|FAILED|CANCELLED|INVALID/.test(m.type ?? '')) waits.no(new Error(m.type))
      else waits.yes(m)
    }
    if (m.type === 'MEDIA_STATUS' && from === this.app?.transport) {
      for (const s of (m.status ?? []) as MediaStatus[]) {
        this.media = s.mediaSessionId
        this.onMedia(s)
      }
    }
  }

  private lost () {
    if (!this.app) return
    this.app = undefined
    this.media = undefined
    this.onTaken()
  }

  private tell (namespace: string, to: string, what: Said) {
    if (this.closed || !this.socket) return
    this.socket.write(writeMessage({ from: ME, to, namespace, text: JSON.stringify(what) }))
  }

  private ask (namespace: string, to: string, what: Said, wait = ANSWER_MS): Promise<Said> {
    if (this.closed) return Promise.reject(new Error('closed'))
    const requestId = ++this.requests
    return new Promise((yes, no) => {
      const timer = setTimeout(() => { this.asked.delete(requestId); no(new Error('no answer')) }, wait)
      this.asked.set(requestId, { yes, no, timer })
      this.tell(namespace, to, { ...what, requestId })
    })
  }

  /** Starts the player there, unless it runs */
  async launch () {
    if (this.app) return
    const m = await this.ask(RECEIVER, DEVICE, { type: 'LAUNCH', appId: PLAYER_APP }, LAUNCH_MS)
    const app = (m.status?.applications ?? []).find((a: any) => a.appId === PLAYER_APP)
    if (!app?.transportId) throw new Error('its player did not start')
    this.app = { transport: String(app.transportId), session: String(app.sessionId) }
    this.tell(CONNECTION, this.app.transport, { type: 'CONNECT' })
  }

  /** Throws when the device can't play it. What its player said then: */
  async load (what: object): Promise<MediaStatus | undefined> {
    if (!this.app) throw new Error('closed')
    const m = await this.ask(MEDIA, this.app.transport, { type: 'LOAD', autoplay: true, ...what }, 40_000)
    return m.status?.[0]
  }

  /** PLAY, PAUSE, or SEEK with a `currentTime`: of what is loaded */
  async control (type: 'PLAY' | 'PAUSE' | 'SEEK', more: object = {}) {
    if (!this.app || this.media === undefined) return
    await this.ask(MEDIA, this.app.transport, { type, mediaSessionId: this.media, ...more })
  }

  async volume (v: Volume) { await this.ask(RECEIVER, DEVICE, { type: 'SET_VOLUME', volume: v }) }

  /** Closes the player there: the TV goes back to what it shows by itself */
  stop () {
    if (!this.app) return
    this.tell(RECEIVER, DEVICE, { type: 'STOP', sessionId: this.app.session, requestId: ++this.requests })
    this.app = undefined
    this.media = undefined
  }
}
