// Event channels: providers keep hundreds of them (ESPN+, pay-per-view, league packages) whose name
// is the only guide there is. "US (Paramount 003) | Bologna vs. Palermo (2026-12-15 15:50:00)"
// says what is on and when. This reads that, so such a channel gets a programme like any other.
//
// Only names that give a day AND a time count. "7PM Washington at Stanford" may be left over from
// last week, and a wrong guide is worse than none.

import { HOUR } from './util'
import { plainMarks } from './marks'

export interface ChannelEvent { title: string, start: number, stop: number }

/** How long an event is taken to last: names hardly ever say */
const LENGTH = 3 * HOUR
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*'
const CLOCK =
  String.raw`(\d{1,2}):(\d\d)(?::\d\d)?\s*([ap]m)?(?:\s*\(?\b(ET|EST|EDT|CT|CST|CDT|MT|MST|MDT|PT|PST|PDT|GMT|UTC|BST|CET|CEST|UK)\b\)?)?(?:\s*\(US\))?`

const ZONES: Record<string, string> = {
  ET: 'America/New_York', EST: 'America/New_York', EDT: 'America/New_York',
  CT: 'America/Chicago', CST: 'America/Chicago', CDT: 'America/Chicago',
  MT: 'America/Denver', MST: 'America/Denver', MDT: 'America/Denver',
  PT: 'America/Los_Angeles', PST: 'America/Los_Angeles', PDT: 'America/Los_Angeles',
  GMT: 'UTC', UTC: 'UTC', BST: 'Europe/London', UK: 'Europe/London', CET: 'Europe/Paris', CEST: 'Europe/Paris',
}
/** The clock a country's channels go by when a name doesn't say. North America: the east coast. */
const COUNTRY_ZONES: Record<string, string> = {
  US: 'America/New_York',
  CA: 'America/New_York',
  GB: 'Europe/London',
  IE: 'Europe/London',
  AU: 'Australia/Sydney',
  NZ: 'Pacific/Auckland',
  FR: 'Europe/Paris',
  DE: 'Europe/Paris',
  ES: 'Europe/Paris',
  IT: 'Europe/Paris',
  NL: 'Europe/Paris',
  BE: 'Europe/Paris',
  CH: 'Europe/Paris',
  AT: 'Europe/Paris',
  PL: 'Europe/Paris',
  SE: 'Europe/Paris',
  NO: 'Europe/Paris',
  DK: 'Europe/Paris',
}

const formats = new Map<string, Intl.DateTimeFormat>()
/** The moment a clock in `zone` shows this day and time */
function at (zone: string, y: number, mo: number, d: number, h: number, mi: number): number {
  const utc = Date.UTC(y, mo, d, h, mi)
  let f = formats.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    })
    formats.set(zone, f)
  }
  /** How far that clock is from UTC at a moment */
  const ahead = (t: number) => {
    const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, Number(x.value)]))
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - t
  }
  // (twice: the first guess may fall on the other side of a clock change)
  return utc - ahead(utc - ahead(utc))
}

interface When {
  index: number
  end: number
  year?: number
  month: number
  day: number
  hour: number
  minute: number
  zone?: string
}

/** The day and time in a name, in the ways providers write them */
function findWhen (name: string): When | undefined {
  const clock = (h: string, m: string, half?: string) => {
    let hour = Number(h)
    // ("13:30 PM" happens: then the 24-hour clock is what was meant)
    if (half && hour <= 12) hour = hour % 12 + (/p/i.test(half) ? 12 : 0)
    return { hour, minute: Number(m) }
  }
  const tries: [RegExp, (m: RegExpMatchArray) => Omit<When, 'index' | 'end'>][] = [
    // 2026-12-15 15:50:00
    [
      new RegExp(String.raw`(\d{4})-(\d\d)-(\d\d)[ T]+${CLOCK}`, 'i'),
      (m) => ({ year: +m[1], month: +m[2] - 1, day: +m[3], ...clock(m[4], m[5], m[6]), zone: m[7] }),
    ],
    // 15-12-2026 | 08:45 (GMT)
    [
      new RegExp(String.raw`(\d\d)-(\d\d)-(\d{4})[ |]+${CLOCK}`, 'i'),
      (m) => ({ year: +m[3], month: +m[2] - 1, day: +m[1], ...clock(m[4], m[5], m[6]), zone: m[7] }),
    ],
    // 2026/12/15 20:00
    [
      new RegExp(String.raw`(\d{4})[/.](\d\d)[/.](\d\d)[ T,|@-]+${CLOCK}`, 'i'),
      (m) => ({ year: +m[1], month: +m[2] - 1, day: +m[3], ...clock(m[4], m[5], m[6]), zone: m[7] }),
    ],
    // 15.12.2026 20:45, 15.12. 20:45: with dots it is always the day first
    [
      new RegExp(String.raw`(?:^|[^\d.])(\d{1,2})\.(\d{1,2})\.(\d{4})?[ ,|@-]+${CLOCK}`, 'i'),
      (m) => ({ year: m[3] ? +m[3] : undefined, month: +m[2] - 1, day: +m[1], ...clock(m[4], m[5], m[6]), zone: m[7] }),
    ],
    // 25/12/2026 20:45, 12/25/2026 8:45 PM. Which is the month has to be plain: am and pm are American
    [
      new RegExp(String.raw`(?:^|[^\d/])(\d{1,2})/(\d{1,2})/(\d{4})[ ,|@-]+${CLOCK}`, 'i'),
      (m) => {
        const american = +m[2] > 12 || (+m[1] <= 12 && !!m[6])
        const sure = american || +m[1] > 12 || m[1] === m[2]
        const [month, day] = american ? [+m[1], +m[2]] : [+m[2], +m[1]]
        return { year: +m[3], month: sure ? month - 1 : -1, day, ...clock(m[4], m[5], m[6]), zone: m[7] }
      },
    ],
    // Dec 15, 2026 8:00 PM
    [
      new RegExp(String.raw`\b${MONTH}\.? (\d{1,2})(?:st|nd|rd|th)?,? +(\d{4}),?[ @|-]+${CLOCK}`, 'i'),
      (m) => ({
        year: +m[3], month: MONTHS.indexOf(m[1].toLowerCase()), day: +m[2], ...clock(m[4], m[5], m[6]), zone: m[7],
      }),
    ],
    // 15 Dec 2026 20:00, 15th December 2026 | 20:00
    [
      new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)? ${MONTH}\.?,? +(\d{4}),?[ @|-]+${CLOCK}`, 'i'),
      (m) => ({
        year: +m[3], month: MONTHS.indexOf(m[2].toLowerCase()), day: +m[1], ...clock(m[4], m[5], m[6]), zone: m[7],
      }),
    ],
    // Dec 15 2:30 PM, May 8th 7:00PM
    [
      new RegExp(String.raw`\b${MONTH}\.? (\d{1,2})(?:st|nd|rd|th)?,? +${CLOCK}`, 'i'),
      (m) => ({ month: MONTHS.indexOf(m[1].toLowerCase()), day: +m[2], ...clock(m[3], m[4], m[5]), zone: m[6] }),
    ],
    // Tue 15 Dec 03:25 EST (US)
    [
      new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)? ${MONTH}\.?,?[ @|-]+${CLOCK}`, 'i'),
      (m) => ({ month: MONTHS.indexOf(m[2].toLowerCase()), day: +m[1], ...clock(m[3], m[4], m[5]), zone: m[6] }),
    ],
    // 12/02 12:50pm: month first, as only Americans write am and pm after it
    [
      /\b(\d{1,2})\/(\d\d) (\d{1,2}):(\d\d) ?([ap]m)/i,
      (m) => ({ month: +m[1] - 1, day: +m[2], ...clock(m[3], m[4], m[5]) }),
    ],
  ]
  for (const [re, read] of tries) {
    const m = name.match(re)
    if (!m) continue
    const w = { index: m.index!, end: m.index! + m[0].length, ...read(m) }
    if (w.month < 0 || w.month > 11 || w.day < 1 || w.day > 31 || w.hour > 23 || w.minute > 59) return undefined
    return w
  }
  return undefined
}

/** Does this name give a day and time? (Such a channel has a guide of its own until its event is over.) */
export const isDated = (name: string) => findWhen(plainMarks(name)) !== undefined

// What a channel calls itself, beside the event: "US (ESPN+ 001)", ":NBA  01", "BTN+ 1 HD (D)", "8K EXCLUSIVE"
const SELF = [
  /^\s*(?:[a-z]{2} )?(?:\([^()]{1,20}\) ?)+(?:\d+ ?)?$/i,
  /^\s*[a-z0-9+/ ]{2,24}? \d{1,4}(?: (?:hd|fhd|sd|uhd))?(?: \(d\))?\s*$/i,
  /^\s*(?:8k|4k) exclusive\s*$/i,
  /^\s*(?:ended|end|live|next|upcoming|now|all|b1g\+)\s*$/i,
  /^\s*[a-z]{2,3}: .{2,30} \d+\s*$/i,
]
const DAY = /(?:^|[\s|@-])(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\s*$/i

function titleOf (name: string, w: When): string {
  // The part before the time, else (for "TC+ 1: 12/02 12:50pm,Van De Zandschulp - Tsitsipas") after it
  const before = name.slice(0, w.index).replace(/\bstart:\s*$/i, '').replace(/[\s(@|-]+$/, '').replace(DAY, '')
  const clean = (s: string) =>
    s.split('|').map((p) => p.trim()).filter((p) => p && !SELF.some((re) => re.test(p))).join(' · ')
  let t = clean(before)
  if (!t || /^[^:]{1,12}:$/.test(t)) {
    t = clean(name.slice(w.end).replace(/^[\s,)|:-]+/, '').replace(/\s:[^:|]*\d+\s*$/, ''))
  }
  t = t.replace(/^[a-z0-9+]{2,12} \d{1,4} ?: ?/i, '')
  // The same time a second time, in words: "Adelaide vs. Brisbane Dec 15 3:25AM ET"
  t = t.replace(new RegExp(String.raw`\s*[@(]?\s*\b${MONTH} \d{1,2} ${CLOCK}\s*$`, 'i'), '')
  // The name of it again in brackets: "FloLive: India vs South Africa (India vs South Africa)"
  const again = t.match(/^(.*\S)\s*\(([^()]+)\)$/)
  if (again && again[1].includes(again[2].trim())) t = again[1]
  return t.replace(/\s+/g, ' ').replace(/^[\s·:,|-]+|[\s·:,|(@-]+$/g, '')
}

/**
 * The event a channel's name announces, if it names one with its day and time. `country`: whose
 * channel it is, for a time without a time zone.
 */
export function eventOf (name: string, country: string | undefined, now = Date.now()): ChannelEvent | undefined {
  const w = findWhen(name)
  if (!w) return undefined
  // "AU (STAN 01) | …" in an American group: the name itself knows better
  const own = name.match(/^([A-Z]{2}) \(/)?.[1]
  const zone = (w.zone && ZONES[w.zone.toUpperCase()])
    || COUNTRY_ZONES[own ?? '']
    || COUNTRY_ZONES[country ?? '']
    || 'America/New_York'
  // No year: the one that puts it nearest
  const year = new Date(now).getUTCFullYear()
  const start = w.year
    ? at(zone, w.year, w.month, w.day, w.hour, w.minute)
    : [year - 1, year, year + 1].map((y) =>
      at(zone, y, w.month, w.day, w.hour, w.minute)).sort((a, b) => Math.abs(a - now) - Math.abs(b - now))[0]
  // Unused channels carry a date decades away
  if (Math.abs(start - now) > 60 * 24 * HOUR) return undefined
  const title = titleOf(name, w)
  if (title.length < 3 || !/[a-z]{2}/i.test(title)) return undefined
  return { title, start, stop: start + LENGTH }
}
