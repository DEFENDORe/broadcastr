// Cuts text that arrives in pieces into lines.
// Author: Dan Ferguson (2024)

import { EventEmitter } from '../lib/emitter'
import { Decoder } from './decode'

/** No line of a playlist is anywhere near this long: one that is, is no text, and joining it up would never end */
const LONGEST = 1024 * 1024

type CallbackFunction<T> = (value: T) => void
type AsyncCallbackFunction<T> = (value: T) => Promise<void>

interface LineParserEvents {
  'error': CallbackFunction<Error> | AsyncCallbackFunction<Error>
  'done': CallbackFunction<void> | AsyncCallbackFunction<void>
  'lines': CallbackFunction<string[]> | AsyncCallbackFunction<string[]>
}

export declare interface LineParser {
  on: <U extends keyof LineParserEvents>(
    event: U, listener: LineParserEvents[U]
  ) => this

  emit: <U extends keyof LineParserEvents>(
    event: U, ...args: Parameters<LineParserEvents[U]>
  ) => boolean
}

/**
 * Splits a byte stream into lines (handles \n and \r\n).
 * Counts raw bytes read so progress matches Content-Length / File.size.
 * The final line is emitted even without a trailing newline.
 */
export class LineParser extends EventEmitter {
  private reader: ReadableStreamDefaultReader<Uint8Array>
  private decoder = new Decoder()
  private remainder = ''
  private cancelled = false
  public bytesRead = 0
  /** Optional back-pressure: awaited after each chunk so a slow consumer (DB writes) can pause reading. */
  public throttle: (() => Promise<void> | void) | null = null

  constructor (input: ReadableStream<Uint8Array>) {
    super()
    this.reader = input.getReader()
  }

  private emitLines (text: string, flush: boolean) {
    const parts = (this.remainder + text).split('\n')
    // The last part is an incomplete line, unless the stream has ended
    this.remainder = flush ? '' : parts.pop() ?? ''
    if (this.remainder.length > LONGEST) throw new Error('Not a valid M3U file: a line in it never ends.')
    if (flush && parts.length && parts[parts.length - 1] === '') parts.pop()
    for (let i = 0; i < parts.length; i++) {
      const line = parts[i]
      if (line.charCodeAt(line.length - 1) === 13) parts[i] = line.slice(0, -1) // strip \r
    }
    if (parts.length) this.emit('lines', parts)
  }

  async parse () {
    try {
      while (!this.cancelled) {
        const { done, value } = await this.reader.read()
        if (this.cancelled) return
        if (done) {
          this.emitLines(this.decoder.text(), true)
          this.emit('done')
          return
        }
        this.bytesRead += value.byteLength
        this.emitLines(this.decoder.text(value), false)
        if (this.throttle) await this.throttle()
      }
    } catch (err) {
      if (this.cancelled) return
      // (what is still on its way is no use to anybody)
      void this.cancel()
      this.emit('error', err instanceof Error ? err : new Error(String(err)))
    }
  }

  async cancel () {
    this.cancelled = true
    return this.reader.cancel().catch(() => undefined)
  }
}

export default LineParser
