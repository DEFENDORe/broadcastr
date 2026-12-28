// Reads M3U playlists as they arrive, item by item.
// Author: Dan Ferguson (2024)

import { EventEmitter } from '../lib/emitter'
import LineParser from './LineParser'
import { headerNamed, headersBehind, withHeaders } from '../lib/streamHeaders'

export interface M3uItem {
  /** With what it has to be asked for with, if the list says so (lib/streamHeaders.ts) */
  url: string
  title: string
  groupTitle: string
  tvgId: string
  tvgName: string
  tvgLogo: string
  /** The channel's number, where the list gives it one */
  number?: number
  /** "movie", "series", "live": what the list says it is (few do) */
  type?: string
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
  headers: Record<string, string>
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
  // (a quote somebody forgot to close: the name is what comes after the last comma, or the last quote)
  if (split === -1 && inQuote) split = Math.max(line.lastIndexOf(','), line.lastIndexOf('"'))
  let head = split === -1 ? line.slice(8) : line.slice(8, split)
  let title = split === -1 ? '' : line.slice(split + 1).trim()
  // (some put the comma before what they say of the channel: #EXTINF:-1,tvg-id="…" group-title="…",Name)
  if (/^[\w-]+="/.test(title)) {
    const more = parseExtinf('#EXTINF:' + title)
    head += ' ' + title.slice(0, title.length - more.title.length)
    title = more.title
  }

  const attrs: Record<string, string> = {}
  ATTR_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = ATTR_RE.exec(head)) !== null) {
    attrs[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? '').trim()
  }
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(attrs)) if (headerNamed(k)) headers[k] = v
  return { title, attrs, headers }
}

/** The first of these that says something: lists have several words for one thing */
const said = (attrs: Record<string, string>, ...names: string[]) => names.map((n) => attrs[n]).find(Boolean) ?? ''

/** #EXTVLCOPT:http-user-agent=…, #KODIPROP:inputstream.adaptive.stream_headers=User-Agent=…&…, #EXTHTTP:{…} */
function headersOf (line: string): Record<string, string> | undefined {
  const vlc = /^#EXTVLCOPT:\s*([\w-]+)\s*=\s*(.*)$/i.exec(line)
  if (vlc) return headerNamed(vlc[1]) ? { [vlc[1]]: vlc[2].replace(/^"(.*)"$/, '$1') } : {}
  const kodi = /^#KODIPROP:\s*inputstream\.[\w.]*headers\s*=\s*(.*)$/i.exec(line)
  if (kodi) return headersBehind('x://x|' + kodi[1]).headers
  if (!/^#EXTHTTP:/i.test(line)) return undefined
  try {
    const all = JSON.parse(line.slice(9)) as Record<string, unknown>
    return Object.fromEntries(Object.entries(all).filter(([k, v]) => headerNamed(k) && typeof v === 'string')) as
      Record<string, string>
  } catch { return {} }
}

/** "News;Public": a channel in several groups is listed in the first */
const firstOf = (groups: string | undefined) => groups?.split(';').map((g) => g.trim()).find(Boolean) ?? ''

/** What the first line says for every channel that says nothing of it itself */
const FOR_ALL = ['catchup', 'catchup-type', 'catchup-source', 'catchup-days']

/**
 * What an entry says of its archive. Some say only for how many days there is one (0: there is none), and the time is
 * then added to the channel's own address.
 */
function archiveIn (attrs: Record<string, string>): M3uItem['catchup'] {
  let kind = attrs['catchup'] || attrs['catchup-type']
  if (/^(none|no|false|off|disabled|0)$/i.test(kind ?? '')) return undefined
  const source = attrs['catchup-source'] || undefined
  const said = attrs['catchup-days'] || attrs['tvg-rec'] || attrs['timeshift']
  if ((!kind && !attrs['tvg-rec'] && !attrs['timeshift']) || Number(said) === 0) return undefined
  // (some only say that there is one)
  if (/^(1|true|yes)$/i.test(kind ?? '')) kind = ''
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
    /** Said before the channel it is for: some lists have the group, or what to ask with, a line earlier */
    let ahead: { group?: string, headers: Record<string, string> } = { headers: {} }
    let forAll: Record<string, string> = {}
    let headersForAll: Record<string, string> = {}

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
          // (many leave the first line out, or have a remark there: a page of a website begins with neither)
          const first = line.replace(/^\uFEFF/, '')
          if (first[0] !== '#') {
            abort = true
            lineParser.cancel()
            this.emit('error', new Error('Not a valid M3U file (missing #EXTM3U header).'))
            return
          }
          isOnFirstLine = false
          if (!/^#EXTM3U/i.test(first)) {
            if (/^#EXTINF/i.test(first)) item = parseExtinf(first)
            continue
          }
          // Header may name the guide: #EXTM3U url-tvg="..." / x-tvg-url="..."
          const header = parseExtinf('#EXTINF:' + first.slice(7).trim() + ',').attrs
          const epg = header['url-tvg'] || header['x-tvg-url'] || header['tvg-url'] || header['epg-url']
          forAll = Object.fromEntries(FOR_ALL.filter((k) => header[k]).map((k) => [k, header[k]]))
          headersForAll = Object.fromEntries(Object.entries(header).filter(([k]) => headerNamed(k)))
          if (epg) this.emit('header', { epgUrl: epg.split(',')[0].trim() })
          continue
        }
        if (line[0] === '#') {
          if (/^#EXTINF/i.test(line)) {
            item = parseExtinf(line)
            item.group = ahead.group
            item.headers = { ...headersForAll, ...ahead.headers, ...item.headers }
            ahead = { headers: {} }
          } else if (/^#EXTGRP:/i.test(line)) {
            (item ?? ahead).group = line.slice(8).trim()
          } else {
            Object.assign((item ?? ahead).headers, headersOf(line))
          }
          continue
        }
        if (item !== null) {
          const { attrs } = item
          const at = headersBehind(line)
          // (what a channel says of its archive counts by itself: "none" too)
          const own = FOR_ALL.concat('tvg-rec', 'timeshift').some((k) => attrs[k] !== undefined)
          const number = Number(said(attrs, 'tvg-chno', 'channel-number', 'tvg-channel-number', 'ch-number'))
          const newItem: M3uItem = {
            url: withHeaders(at.url, { ...item.headers, ...at.headers }),
            title: item.title || item.attrs['tvg-name'] || '',
            groupTitle: firstOf(said(attrs, 'group-title', 'tvg-group', 'group') || item.group),
            tvgId: said(attrs, 'tvg-id', 'channel-id'),
            tvgName: item.attrs['tvg-name'] || '',
            tvgLogo: said(attrs, 'tvg-logo', 'logo', 'tvg-logo-small'),
            number: Number.isInteger(number) && number > 0 && number < 1e6 ? number : undefined,
            type: said(attrs, 'tvg-type', 'type').toLowerCase() || undefined,
            // (its own number of days goes before the list's, by whichever word it says it)
            catchup: archiveIn(!own ? forAll : {
              ...(attrs.catchup ? forAll : {}),
              ...(attrs['tvg-rec'] && { 'catchup-days': attrs['tvg-rec'] }),
              ...attrs,
            }),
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
