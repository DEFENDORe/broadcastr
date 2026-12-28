// Catch-up (provider TV archive): builds URLs to play a past programme from the provider's servers.
//
// Xtream: {server}/timeshift/{user}/{pass}/{minutes}/{YYYY-MM-DD:HH-MM}/{streamId}.ts (time in the provider's
// time zone)
// M3U:     catchup="xc|default|append|shift|flussonic|flussonic-ts|flussonic-hls", with optional
//          catchup-source templates such as "?utc={utc}&lutc={lutc}" or "{Y}-{m}-{d}:{H}-{M}" (the conventions IPTV
//          apps share).

import type { Channel, Source } from '../types'
import { normalizeServer } from '../import/xtream'
import { headersIn, withHeaders } from './streamHeaders'

/** Days of archive the channel offers (0 = none). */
export function archiveDays (ch: Channel): number {
  return ch.archiveDays && ch.archiveDays > 0 ? ch.archiveDays : ch.catchup ? ch.catchup.days || 3 : 0
}

/** Can this programme be played from the archive? (it must have started and be within the archive window) */
export function canCatchup (ch: Channel, start: number, now = Date.now()): boolean {
  const days = archiveDays(ch)
  return days > 0 && start < now - 60_000 && start > now - days * 86_400_000
}

const MINUTE = 60_000

/**
 * Where to begin when the archive answers that it hasn't got something from `start` on. Some keep an hour less
 * than the days they promise ("1 day" is 23 hours), and answer "not found" to all of a programme whose
 * beginning has gone, though the rest is there. Undefined: it isn't that, the beginning should still be there.
 */
export function laterStart (ch: Channel, start: number, now = Date.now()): number | undefined {
  const days = archiveDays(ch)
  // (two minutes more, so it isn't gone by the time it is asked for; archives go by the minute)
  const kept = now - days * 86_400_000 + 60 * MINUTE
  return days > 0 && start < kept ? Math.ceil(kept / MINUTE + 2) * MINUTE : undefined
}

const pad = (n: number) => String(n).padStart(2, '0')

/** Date parts of `ms` in a time zone (falls back to the browser's zone). */
function partsIn (ms: number, timeZone?: string) {
  try {
    const f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
    const o: Record<string, string> = {}
    for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value
    return { Y: o.year, m: o.month, d: o.day, H: o.hour === '24' ? '00' : o.hour, M: o.minute, S: o.second }
  } catch {
    const d = new Date(ms)
    return {
      Y: String(d.getFullYear()),
      m: pad(d.getMonth() + 1),
      d: pad(d.getDate()),
      H: pad(d.getHours()),
      M: pad(d.getMinutes()),
      S: pad(d.getSeconds()),
    }
  }
}

/** A moment as a template wants it: "YmdHMS" → "20260105183000". In UTC, as Kodi has it */
function written (seconds: number, form: string) {
  const p: Record<string, string> = partsIn(seconds * 1000, 'UTC')
  return form.replace(/[YmdHMS]/g, (k) => p[k])
}

/**
 * Fill catch-up template placeholders ({utc}, ${start}, {Y}-{m}-{d}, {duration}, …). What stands after a colon is, as
 * in Kodi, how a moment is written ({utc:Y-m-d}) or what a length is divided by ({duration:60}: in minutes).
 */
function fillTemplate (tpl: string, start: number, stop: number, now = Date.now(), timeZone?: string) {
  const utc = Math.floor(start / 1000)
  const end = Math.floor(stop / 1000)
  const p = partsIn(start, timeZone)
  const map: Record<string, string> = {
    utc: String(utc),
    start: String(utc),
    timestamp: String(Math.floor(now / 1000)),
    lutc: String(Math.floor(now / 1000)),
    now: String(Math.floor(now / 1000)),
    utcend: String(end),
    end: String(end),
    duration: String(end - utc),
    offset: String(Math.floor(now / 1000) - utc),
    Y: p.Y,
    m: p.m,
    d: p.d,
    H: p.H,
    M: p.M,
    S: p.S,
  }
  // "${(b)yyyyMMddHHmmss}-${(e)yyyyMMddHHmmss}", as players in China have it: beginning and end, by the clock there
  const both = tpl.replace(/\$?\{\((b|e)\)([^}]*)\}/g, (_all, which: string, form: string) => {
    const at = partsIn(which === 'b' ? start : stop, timeZone)
    if (/^(?:unix|timestamp)$/i.test(form)) return which === 'b' ? map.utc : map.end
    return form.replace(/yyyy|MM|dd|HH|mm|ss/g, (k) =>
      ({ yyyy: at.Y, MM: at.m, dd: at.d, HH: at.H, mm: at.M, ss: at.S } as Record<string, string>)[k])
  })
  return both.replace(/\$?\{(\w+)(?::([^}]*))?\}/g, (whole, key: string, form?: string) => {
    if (!(key in map)) return whole
    if (!form || key.length === 1) return map[key]
    if (key !== 'duration' && key !== 'offset') return written(Number(map[key]), form)
    return Number(form) > 0 ? String(Math.floor(Number(map[key]) / Number(form))) : map[key]
  })
}

/** Xtream-style archive URL. `base` is the server root. */
function xtreamTimeshiftUrl (
  base: string,
  user: string,
  pass: string,
  streamId: number | string,
  start: number,
  stop: number,
  timeZone?: string
) {
  const p = partsIn(start, timeZone)
  const minutes = Math.max(1, Math.ceil((stop - start) / 60_000))
  return `${normalizeServer(base)}/timeshift/${encodeURIComponent(user)}/${encodeURIComponent(pass)}/${minutes}/${p.Y}-${p.m}-${p.d}:${p.H}-${p.M}/${streamId}.ts`
}

/** Archive URL for a channel and time range, or null if the channel has no archive. */
export function catchupUrl (ch: Channel, src: Source, start: number, stop: number, now = Date.now()): string | null {
  if (src.type === 'xtream' && ch.streamId !== undefined && archiveDays(ch) > 0) {
    return xtreamTimeshiftUrl(src.server!, src.username!, src.password!, ch.streamId, start, stop, src.timezone)
  }
  const c = ch.catchup
  if (!c || !ch.url) return null
  const { url, headers } = headersIn(ch.url)
  const there = archiveAt(url, c, src, start, stop, now)
  return there && withHeaders(there, headers)
}

function archiveAt (
  url: string, c: NonNullable<Channel['catchup']>, src: Source, start: number, stop: number, now: number
): string | null {
  switch (c.type) {
    case 'xc': {
      // http://host/[live/]user/pass/1234[.ts|.m3u8]
      const m = /^(https?:\/\/[^/]+)\/(?:live\/)?([^/]+)\/([^/]+)\/(\d+)(?:\.\w+)?$/.exec(url)
      return m
        ? xtreamTimeshiftUrl(m[1], decodeURIComponent(m[2]), decodeURIComponent(m[3]), m[4], start, stop, src.timezone)
        : null
    }
    case 'flussonic':
    case 'flussonic-hls':
    case 'flussonic-ts':
    case 'fs':
      return flussonicUrl(url, c.type, start, stop, now)
    case 'append':
      if (c.source) return url + fillTemplate(c.source, start, stop, now, src.timezone)
      break
    case 'shift':
    case 'timeshift':
      break
    default: // 'default': catchup-source is the full URL (templated)
      // (only the end of an address goes behind the channel's own, whatever kind it is said to be)
      if (c.source) return (/^[?&/]/.test(c.source) ? url : '') + fillTemplate(c.source, start, stop, now, src.timezone)
  }
  // Without a template of its own the moment is put behind the channel's address, which is what most servers take
  return url + (url.includes('?') ? '&' : '?') + `utc=${Math.floor(start / 1000)}&lutc=${Math.floor(now / 1000)}`
}

/** Flussonic names the archive in the last part of a channel's address (as in Kodi's IPTV client) */
function flussonicUrl (url: string, type: string, start: number, stop: number, now: number): string | null {
  const utc = Math.floor(start / 1000)
  const ago = Math.floor(now / 1000) - utc
  // http://host/channel/index.m3u8?token=…
  const m = /^(https?:\/\/[^/?#]+\/[^?#]+)\/([^/?#]*)([?#].*)?$/.exec(url)
  if (!m) return null
  const [, channel, last, query = ''] = m
  if (/^(index|video|mono)\.m3u8$/.test(last) && type !== 'flussonic-ts') {
    return `${channel}/${last.slice(0, -5)}-${utc}-${Math.floor((stop - start) / 1000)}.m3u8${query}`
  }
  const list = /^(.+)\.m3u8$/.exec(last)?.[1]
  if (list && type !== 'flussonic-ts') return `${channel}/${list}-timeshift_rel-${ago}.m3u8${query}`
  if (type === 'flussonic-hls') return `${channel}/timeshift_rel-${ago}.m3u8${query}`
  return `${channel}/timeshift_abs-${utc}.ts${query}`
}
