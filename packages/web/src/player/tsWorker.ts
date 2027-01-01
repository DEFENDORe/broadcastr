// The background thread that takes MPEG-TS apart and puts it together again for the browser (mpegts.js's own
// parts), so a channel doesn't take time from what is being pressed. One for the whole page, for whatever plays:
// each thing that plays is a number. Who talks to it is tsTransmuxer.ts. Built on its own (build.mjs).

import TransmuxingController from 'mpegts.js/src/core/transmuxing-controller.js'
import { BaseLoader, LoaderStatus } from 'mpegts.js/src/io/loader.js'
import { TS_EVENTS, type FromWorker, type ToWorker } from './tsWords'

const page = self as unknown as {
  postMessage: (word: FromWorker, give?: Transferable[]) => void
  addEventListener: (type: 'message', fn: (e: { data: ToWorker }) => void) => void
}

/** What plays, by its number: the controller, and the loader that is reading for it */
const all = new Map<number, { controller: any, loader: PageLoader | null }>()
let loaders = 0

/** Gets its bytes from the page, whose loader does the reading */
class PageLoader extends BaseLoader {
  readonly n = ++loaders
  constructor (private readonly id: number) { super('page'); this._needStash = false }
  open (_source: unknown, range: { from: number, to: number }) {
    this._status = LoaderStatus.kBuffering
    const mine = all.get(this.id)
    if (mine) mine.loader = this
    page.postMessage({ id: this.id, open: this.n, range: { from: range.from, to: range.to } })
  }
  abort () {
    this._status = LoaderStatus.kComplete
    page.postMessage({ id: this.id, abort: this.n })
  }
  took (bytes: ArrayBuffer, at: number, received: number) { this._onDataArrival?.(bytes, at, received) }
  over (from: number, to: number) { this._status = LoaderStatus.kComplete; this._onComplete?.(from, to) }
  broke (type: string, info: unknown) { this._status = LoaderStatus.kError; this._onError?.(type, info) }
}

function begin (id: number, source: object, config: object) {
  class Mine extends PageLoader { constructor () { super(id) } }
  const controller = new TransmuxingController(source, { ...config, customLoader: Mine })
  all.set(id, { controller, loader: null })
  for (const name of TS_EVENTS) {
    controller.on(name, (...args: any[]) => {
      // (the pieces themselves are handed over, not copied)
      const bytes = args[1]?.data
      const base = controller._remuxer?.getTimestampBase?.()
      page.postMessage({ id, event: name, args, base }, bytes instanceof ArrayBuffer ? [bytes] : [])
    })
  }
}

page.addEventListener('message', ({ data: word }) => {
  const { id } = word
  const mine = all.get(id)
  try {
    if ('begin' in word) begin(id, word.begin, word.config)
    else if (!mine) return
    else if ('ask' in word) {
      if (word.ask === 'seek') mine.controller.seek(word.ms)
      else if (word.ask === 'destroy') { all.delete(id); mine.controller.destroy() } else mine.controller[word.ask]()
    } else if (mine.loader?.n !== word.loader || !mine.loader.isWorking()) return
    else if ('bytes' in word) mine.loader.took(word.bytes, word.at, word.received)
    else if ('over' in word) mine.loader.over(...word.over)
    else mine.loader.broke(word.broke, word.info)
  } catch (e) {
    // (one channel it can't make anything of is no reason for the next not to play)
    all.delete(id)
    page.postMessage({ id, event: 'demux_error', args: ['FormatError', String((e as Error)?.message ?? e)] })
  }
})
page.postMessage({ ready: true })
