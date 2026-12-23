// How everything that was played went, as the players tell it (web/src/player/diary.ts): until when a picture came, how
// often it stopped, why nothing came. Each is a line in the log, and kept for counting in logs/plays.jsonl: without
// titles, so that it can be handed on.

import { appendFileSync, existsSync, readFileSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { App } from '../app'

export interface PlayNote {
  t: number
  /** The same for everything told of one play */
  play: string
  what: 'started' | 'stuck' | 'ended'
  device?: string
  kind: string
  how?: string
  quality?: string
  size?: string
  /** Until its first picture, since it was asked for, with a moving picture (ms) */
  start?: number
  since: number
  played: number
  stops: number
  stopped: number
  longest: number
  /** Waited for a provider that said it was full (ms) */
  full: number
  error?: string
}

/** How things went on one device, of one kind */
export interface PlaySum {
  device?: string
  kind: string
  plays: number
  /** Asked for, and no picture came */
  nothing: number
  /** Until the first picture (ms): the one in the middle, and the slowest */
  usual?: number
  slowest?: number
  stops: number
  stopped: number
  hours: number
}

/** The file starts anew beyond this (bytes); one old one is kept */
const LONGEST = 2 * 1024 * 1024
/** Left sooner than this without a picture (ms), it was only passed */
const PASSED = 8000
const WHAT = ['started', 'stuck', 'ended'] as const

const secs = (ms: number) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`
const span = (ms: number) => ms < 100_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`

/** What a player sent, taken for nothing but numbers and short words */
export function readNote (b: Record<string, unknown>, text: (x: unknown, n: number) => string): PlayNote | null {
  const what = WHAT.find((w) => w === b.what)
  const num = (x: unknown) => Math.min(Math.max(0, Math.round(Number(x) || 0)), 7 * 86400_000)
  const kind = text(b.kind, 12)
  if (!what || !kind || !/^[\w-]{3,40}$/.test(String(b.play))) return null
  return {
    t: Date.now(), play: String(b.play), what, kind,
    how: text(b.how, 20) || undefined, quality: text(b.quality, 20) || undefined, size: text(b.size, 20) || undefined,
    start: b.start === undefined ? undefined : num(b.start),
    since: num(b.since), played: num(b.played), stops: num(b.stops), stopped: num(b.stopped),
    longest: num(b.longest), full: num(b.full), error: b.error ? text(b.error, 160) : undefined,
  }
}

/** In words, for the log; nothing for what was only passed on the way to another channel */
export function noteWords (n: PlayNote): string | undefined {
  const how = [n.kind, n.how, n.quality !== 'original' && n.quality, n.size].filter(Boolean).join(', ')
  const full = n.full >= 1000 ? `; ${secs(n.full)} of it the provider said it was full` : ''
  if (n.what === 'started') return `picture after ${secs(n.start ?? 0)} [${how}]${full}`
  if (n.what === 'stuck') return `no picture after ${secs(n.since)} [${how}]${full}`
  const why = n.error ? `: ${n.error}` : ''
  if (n.start === undefined) {
    return n.since < PASSED && !n.error ? undefined : `left without a picture after ${secs(n.since)} [${how}]${full}${why}`
  }
  const stops = n.stops
    ? `, stopped ${n.stops} time${n.stops > 1 ? 's' : ''} for ${secs(n.stopped)} (the longest ${secs(n.longest)})`
    : ''
  return `ended after ${span(n.played)} of picture${stops}${full}${why}`
}

/** Adds up what was told, by device and kind; what was only passed is left out */
export function sumUp (notes: PlayNote[]): PlaySum[] {
  const plays = new Map<string, PlayNote>()
  for (const n of notes) plays.set(`${n.device} ${n.play}`, { ...plays.get(`${n.device} ${n.play}`), ...n })
  const sums = new Map<string, PlaySum & { starts: number[] }>()
  for (const p of plays.values()) {
    if (p.start === undefined && p.since < PASSED && !p.error) continue
    const key = `${p.device} ${p.kind}`
    let s = sums.get(key)
    if (!s) {
      s = { device: p.device, kind: p.kind, plays: 0, nothing: 0, stops: 0, stopped: 0, hours: 0, starts: [] }
      sums.set(key, s)
    }
    s.plays++
    if (p.start === undefined) s.nothing++
    else s.starts.push(p.start)
    s.stops += p.stops
    s.stopped += p.stopped
    s.hours += p.played / 3600_000
  }
  return [...sums.values()].map(({ starts, ...s }) => {
    starts.sort((a, b) => a - b)
    return { ...s, usual: starts[starts.length >> 1], slowest: starts[starts.length - 1] }
  }).sort((a, b) => b.plays - a.plays)
}

export class PlayLog {
  private file: string
  constructor (app: App) { this.file = join(app.paths.data, 'logs', 'plays.jsonl') }

  add (n: PlayNote) {
    try {
      if (existsSync(this.file) && statSync(this.file).size > LONGEST) renameSync(this.file, this.file + '.1')
      appendFileSync(this.file, JSON.stringify(n) + '\n')
    } catch { /* a log must never stop anything */ }
  }

  /** What was told in the last so many days, the oldest first */
  last (days: number): PlayNote[] {
    const from = Date.now() - days * 86400_000
    const out: PlayNote[] = []
    for (const file of [this.file + '.1', this.file]) {
      let all = ''
      try { all = readFileSync(file, 'utf8') } catch { continue }
      for (const line of all.split('\n')) {
        // (a line cut short by a computer that was switched off costs that line)
        try { const n = JSON.parse(line) as PlayNote; if (n.t >= from) out.push(n) } catch { /* not whole */ }
      }
    }
    return out
  }
}
