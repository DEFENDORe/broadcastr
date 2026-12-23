// Reads M3U playlists as they arrive, item by item.
// Author: Dan Ferguson (2024)

import { EventEmitter } from '../lib/emitter'
import LineParser from './LineParser'

export interface M3uItem {
  url: string
  title: string
  groupTitle: string
  tvgId: string
  tvgName: string
  tvgLogo: string
  /** Catch-up (archive) attributes: catchup="xc|default|append|shift|flussonic", catchup-days, catchup-source */
  catchup?: { type: string, days: number, source?: string }
}

export interface M3uProgress {
  bytesRead: number
  parsed: number
  percent: number
  fileSize: number
}

type CallbackFunction<T> = (value: T) => void
type AsyncCallbackFunction<T> = (value: T) => Promise<void>

interface M3uParserEvents {
  'progress': CallbackFunction<M3uProgress> | AsyncCallbackFunction<M3uProgress>
  'error': CallbackFunction<Error> | AsyncCallbackFunction<Error>
  'done': CallbackFunction<void> | AsyncCallbackFunction<void>
  'item': CallbackFunction<M3uItem> | AsyncCallbackFunction<M3uItem>
  'items': CallbackFunction<M3uItem[]> | AsyncCallbackFunction<M3uItem[]>
  'header': CallbackFunction<{ epgUrl?: string }>
}

export declare interface M3uParser {
  on: <U extends keyof M3uParserEvents>(
    event: U, listener: M3uParserEvents[U]
  ) => this

  emit: <U extends keyof M3uParserEvents>(
    event: U, ...args: Parameters<M3uParserEvents[U]>
  ) => boolean
}

interface PendingItem {
  title: string
  attrs: Record<string, string>
  group?: string // from #EXTGRP
}

// key="value" or key=value (unquoted, no spaces)
const ATTR_RE = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,"]+))/g

/**
 * Parses an #EXTINF line, e.g.
 *   #EXTINF:-1 tvg-id="cbc.ca" tvg-logo="http://x/a,b.png" group-title="CA: News, Local",CBC News, Toronto
 * Title is everything after the first comma that is outside quotes, so commas in
 * attribute values or in the title itself are handled correctly.
 */
function parseExtinf (line: string): PendingItem {
  let inQuote = false
  let split = -1
  for (let i = 8; i < line.length; i++) { // skip "#EXTINF:"
    const c = line[i]
    if (c === '"') inQuote = !inQuote
    else if (c === ',' && !inQuote) { split = i; break }
  }
  const head = split === -1 ? line.slice(8) : line.slice(8, split)
  const title = split === -1 ? '' : line.slice(split + 1).trim()

  const attrs: Record<string, string> = {}
  ATTR_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = ATTR_RE.exec(head)) !== null) {
    attrs[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? '').trim()
  }
  return { title, attrs }
}

/**
 * What an entry says of its archive. Some say only for how many days there is one (0: there is none), and the time is
 * then added to the channel's own address.
 */
function archiveIn (attrs: Record<string, string>): M3uItem['catchup'] {
  const kind = attrs['catchup'] || attrs['catchup-type']
  const source = attrs['catchup-source'] || undefined
  const said = attrs['catchup-days'] || attrs['tvg-rec'] || attrs['timeshift']
  if ((!kind && !attrs['tvg-rec'] && !attrs['timeshift']) || Number(said) === 0) return undefined
  return { type: (kind || (source ? 'default' : 'shift')).toLowerCase(), days: Number(said) || 3, source }
}

export class M3uParser extends EventEmitter {
  private lineParser: LineParser

  constructor (input: ReadableStream<Uint8Array>, size: number = 0) {
    super()
    let lastProgress = 0
    let parsed = 0

    let isOnFirstLine = true
    let abort = false
    let item: PendingItem | null = null

    const lineParser = this.lineParser = new LineParser(input)

    const progress = (final = false) => ({
      bytesRead: lineParser.bytesRead,
      parsed,
      percent: final ? 100 : size ? Math.min(100, (lineParser.bytesRead / size) * 100) : Infinity,
      fileSize: size
    })

    lineParser.on('lines', (lines) => {
      if (abort) return
      const items: M3uItem[] = []

      for (let raw of lines) {
        const line = raw.trim()
        if (line === '') continue
        if (isOnFirstLine) {
          // Strip a UTF-8 BOM if present
          if (!line.replace(/^﻿/, '').startsWith('#EXTM3U')) {
            abort = true
            lineParser.cancel()
            this.emit('error', new Error('Not a valid M3U file (missing #EXTM3U header).'))
            return
          }
          isOnFirstLine = false
          // Header may name the guide: #EXTM3U url-tvg="..." / x-tvg-url="..."
          const header = parseExtinf('#EXTINF:' + line.replace(/^\uFEFF?#EXTM3U/, '') + ',').attrs
          const epg = header['url-tvg'] || header['x-tvg-url'] || header['tvg-url']
          if (epg) this.emit('header', { epgUrl: epg.split(',')[0].trim() })
          continue
        }
        if (line[0] === '#') {
          if (line.startsWith('#EXTINF')) {
            item = parseExtinf(line)
          } else if (item !== null && line.startsWith('#EXTGRP:')) {
            item.group = line.slice(8).trim()
          }
          continue
        }
        if (item !== null) {
          const newItem: M3uItem = {
            url: line,
            title: item.title || item.attrs['tvg-name'] || '',
            groupTitle: item.attrs['group-title'] || item.group || '',
            tvgId: item.attrs['tvg-id'] || '',
            tvgName: item.attrs['tvg-name'] || '',
            tvgLogo: item.attrs['tvg-logo'] || '',
            catchup: archiveIn(item.attrs),
          }
          items.push(newItem)
          parsed++
          item = null
        }
      }
      if (items.length > 0) this.emit('items', items)
      if (lastProgress + 100 <= Date.now()) {
        this.emit('progress', progress())
        lastProgress = Date.now()
      }
    })

    lineParser.on('done', () => {
      if (abort) return
      if (isOnFirstLine) {
        this.emit('error', new Error('No M3U data to parse.'))
      } else {
        this.emit('progress', progress(true))
        this.emit('done')
      }
    })

    lineParser.on('error', (error) => {
      if (abort) return
      abort = true
      this.emit('error', error)
    })

    lineParser.parse()
  }

  cancel () {
    return this.lineParser.cancel()
  }

  /** Pause reading while `fn` resolves (back-pressure from the consumer). */
  set throttle (fn: (() => Promise<void> | void) | null) { this.lineParser.throttle = fn }
}

export default M3uParser
