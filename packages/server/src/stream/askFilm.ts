// Asking a provider for a film from some place on. It doesn't always give what it was asked for: it still counts the
// connection before this one, or it sends a page, or nothing at all. It is asked again then, a few times, further
// and further apart, and whoever wanted the film notices nothing.

import { setTimeout as sleep } from 'node:timers/promises'
import { isOwnSource } from '@broadcastr/core/lib/util'
import { isLimitStatus, type Slot } from '../net/limiter'
import { PROVIDER, upstream, UpstreamError } from '../net/fetch'

/** The provider may count the connection that was just closed a while longer: when to ask again (ms) */
export const AGAIN = [400, 600, 1000, 1500, 2000, 3000]
/**
 * It says that all its streams are in use, with none of ours open. Asked soon and often, some go on saying so for
 * minutes: so seldom, and further apart.
 */
const FULL_AGAIN = [1500, 2500, 4000]
/** So many of AGAIN where it says anything else than that all its streams are in use: then it is hardly that */
const NOT_FULL = 4
/** With nothing closed just before: long enough for a slip, and what isn't there is soon told */
const AT_FIRST = [150, 200, 250, 300, 600]
/**
 * A media server of your own counts no connections and means what it says: it is asked once, and given this long
 * (ms) to begin its answer. One that is switched off kept somebody waiting the best part of a minute otherwise.
 */
const OWN_TIMEOUT = 5000
/**
 * It says that it sends the film, and nothing follows for this long (ms): that counts as no answer. Node by itself
 * waits five minutes.
 */
export const SILENT = 10_000
/** Nothing came back, or not all of it. Anything else that goes wrong is between Node and this server. */
const NO_ANSWER = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
])
export const noAnswer = (e: unknown) =>
  e instanceof UpstreamError && (e.status === 504 || (!!e.code && NO_ANSWER.has(e.code)))

/**
 * There is nobody there: the server is switched off, or the internet is gone. Not one that hangs up, as some do so to
 * a connection too many and give the film a moment later.
 */
const NOBODY = new Set([
  'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT',
])
export const nobodyThere = (e: unknown) =>
  e instanceof UpstreamError && (e.status === 504 || (!!e.code && NOBODY.has(e.code)))

/** The provider answered, time and again, but not with the film. 404: it has none, whatever it lists. */
export class NotTheFilm extends Error {
  constructor (readonly status: number) { super(`The provider answered ${status}`) }
}

export interface Answer {
  got: Response
  body: AsyncIterator<Uint8Array>
  first: Uint8Array
}

/**
 * Asks until the film comes or the provider has been asked often enough. Given up (`signal`) while the provider was
 * answering, that counts as hanging up: whoever asks next waits a little first (`slot.rest`).
 */
export async function askFilm (slot: Slot, film: string, q: {
  range: string
  /** Where that begins (NaN: can't be told) */
  at: number
  signal: AbortSignal
  /** Something closed there moments ago, which it may still count */
  soon: boolean
  /** To go on for longer (ms, after the usual) while the provider says that all its streams are in use */
  patience: number[]
}): Promise<Answer> {
  const { signal } = q
  // (the player tries other ways of playing a film that didn't come. They won't do better, and some providers stay
  // full for as long as they are asked.)
  let status = slot.full()
  if (status) throw new NotTheFilm(status)
  const address = slot.url(film)
  const headers: Record<string, string> = { 'accept-encoding': 'identity', range: q.range }
  const own = isOwnSource(slot.sourceId)
  let lost: unknown
  let busy = false
  let first = 0
  const givenUp = () => { if (busy) slot.hungUp() }
  signal.addEventListener('abort', givenUp, { once: true })
  try {
    for (let n = 0; ; n++) {
      for (let ms: number; (ms = slot.rest()) > 0;) await sleep(ms, undefined, { signal })
      signal.throwIfAborted()
      const began = Date.now()
      first ||= began
      busy = true
      // (some don't answer an extra connection at all, they drop it)
      const who = own ? 'the media server' : PROVIDER
      // (one that says nothing has to be hung up on, and only that one)
      const mute = new AbortController()
      const one = AbortSignal.any([signal, mute.signal])
      const how = { signal: one, headers, who, publicOnly: slot.publicOnly, ...(own && { timeout: OWN_TIMEOUT }) }
      const got = await upstream(address, how).catch((e) => {
        lost = e
        if (signal.aborted || !noAnswer(e)) throw e
      })
      const silent = setTimeout(() => mute.abort(), SILENT)
      const answer = got && await theFilm(got, q.at)
      clearTimeout(silent)
      signal.throwIfAborted()
      if (answer) {
        if (n) slot.refused(n, status, first, began)
        slot.came()
        slot.away = false
        return answer
      }
      busy = false
      // (that connection was open: the provider needs its moment to notice that it is over)
      if (mute.signal.aborted) slot.hungUp()
      got?.body?.cancel().catch(() => undefined)
      status = got?.status
      const waits = own ? []
        : !isLimitStatus(status) ? (q.soon ? AGAIN.slice(0, NOT_FULL) : AT_FIRST)
          : slot.wasFull() ? [] : [...FULL_AGAIN, ...q.patience]
      const wait = waits[n]
      // (beyond the end of the film there is nothing, however often it is asked for)
      if (wait === undefined || status === 416) {
        slot.refused(n + 1, status, first)
        if (!status) { slot.away = nobodyThere(lost); throw lost }
        throw new NotTheFilm(status < 400 ? 404 : status)
      }
      await sleep(wait, undefined, { signal })
    }
  } finally { signal.removeEventListener('abort', givenUp) }
}

/** The answer, if it is the film from `at` on. A refusal may look like one: "200 OK", and a page, or nothing at all */
async function theFilm (got: Response, at: number): Promise<Answer | undefined> {
  const from = /^bytes (\d+)-/.exec(got.headers.get('content-range') ?? '')?.[1]
  if (!got.body || (got.status !== 200 && got.status !== 206)) return undefined
  if (got.status === 206 && from && !Number.isNaN(at) && Number(from) !== at) return undefined
  if (/^text\/html|json/i.test(got.headers.get('content-type') ?? '')) return undefined
  const body = (got.body as unknown as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]()
  const first = await body.next().catch(() => undefined)
  return first && !first.done ? { got, body, first: first.value } : undefined
}
