// Stands where mpegts.js has its own "transmuxer" (build.mjs puts it there): the player's side of taking MPEG-TS
// apart. The library can do that on a background thread, but not with a loader of ours, as a class can't be sent to
// one. So here the loader stays on the page, where it waits for the network, and hands its bytes to the thread
// (tsWorker.ts). Without a thread, all of it happens on the page, as it did.

import TransmuxingController from 'mpegts.js/src/core/transmuxing-controller.js'
import MediaInfo from 'mpegts.js/src/core/media-info.js'
import { dropThread, thread } from './tsThread'
import { TS_EVENTS, type FromWorker, type ToWorker } from './tsWords'

type Heard = (...args: any[]) => void
let ids = 0

export default class Transmuxer {
  private readonly id = ++ids
  private readonly heard = new Map<string, Heard[]>()
  private readonly worker = thread()
  /** Without a thread: the library's own */
  private controller: any = null
  /** With one: what reads for it just now, and the thread's number for it */
  private loader: { n: number, it: any } | null = null
  private base: number | undefined

  constructor (private readonly source: object, private readonly config: any) {
    if (this.worker && config.customLoader) {
      // (a class can't be sent, and the thread has one of its own)
      const { customLoader: _, ...rest } = config
      this.worker.addEventListener('message', this.hear)
      this.worker.addEventListener('error', this.broke)
      this.say({ id: this.id, begin: source, config: rest })
      return
    }
    this.controller = new TransmuxingController(source, config)
    for (const name of TS_EVENTS) {
      this.controller.on(name, (...args: any[]) => { void Promise.resolve().then(() => this.tell(name, args)) })
    }
  }

  /** The stream's own time (ms) that the video's time 0 stands for (TsPlayback.timestampBaseOf) */
  timestampBase (): number | undefined {
    return this.controller ? this.controller._remuxer?.getTimestampBase?.() : this.base
  }

  on (name: string, fn: Heard) { this.heard.set(name, [...this.heard.get(name) ?? [], fn]) }
  off (name: string, fn: Heard) { this.heard.set(name, (this.heard.get(name) ?? []).filter((f) => f !== fn)) }
  hasWorker () { return !this.controller }
  open () { this.ask('start') }
  close () { this.ask('stop') }
  pause () { this.ask('pause') }
  resume () { this.ask('resume') }
  seek (ms: number) {
    if (this.controller) this.controller.seek(ms)
    else this.say({ id: this.id, ask: 'seek', ms })
  }
  destroy () {
    this.ask('destroy')
    this.worker?.removeEventListener('message', this.hear)
    this.worker?.removeEventListener('error', this.broke)
    this.dropLoader()
    this.heard.clear()
  }

  private ask (what: 'start' | 'stop' | 'pause' | 'resume' | 'destroy') {
    if (this.controller) this.controller[what]()
    else this.say({ id: this.id, ask: what })
  }
  private say (word: ToWorker, give: Transferable[] = []) { this.worker!.postMessage(word, give) }
  private tell (name: string, args: any[]) { for (const fn of this.heard.get(name) ?? []) fn(...args) }

  private readonly hear = ({ data: word }: MessageEvent<FromWorker>) => {
    if (!('id' in word) || word.id !== this.id) return
    if ('open' in word) this.read(word.open, word.range)
    else if ('abort' in word) { if (this.loader?.n === word.abort) this.dropLoader() } else {
      if (word.base !== undefined) this.base = word.base
      if (word.event === 'media_info') Object.setPrototypeOf(word.args[0], MediaInfo.prototype)
      this.tell(word.event, word.args)
    }
  }

  /** The thread itself is no more: whoever plays starts again, and from then on without one */
  private readonly broke = () => {
    dropThread()
    this.dropLoader()
    this.tell('demux_error', ['FormatError', 'The background thread stopped.'])
  }

  private dropLoader () {
    const it = this.loader?.it
    this.loader = null
    if (!it) return
    if (it.isWorking()) it.abort()
    it.destroy()
  }

  private read (n: number, range: { from: number, to: number }) {
    this.dropLoader()
    const { id } = this
    const it = new this.config.customLoader(null, this.config)
    this.loader = { n, it }
    it.onDataArrival = (bytes: ArrayBuffer, at: number, received: number) => {
      this.say({ id, loader: n, bytes, at, received }, [bytes])
    }
    it.onComplete = (from: number, to: number) => this.say({ id, loader: n, over: [from, to] })
    it.onError = (broke: string, info: unknown) => this.say({ id, loader: n, broke, info })
    void it.open(this.source, range)
  }
}
