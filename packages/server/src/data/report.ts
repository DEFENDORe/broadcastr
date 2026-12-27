// A report for finding a fault (Activity → Logs → Problem report): what this server is, what is open at this moment,
// how playing went lately, and the log, with names, addresses and titles taken out (mask.ts). It is made when an admin
// asks for it and handed to them: nothing here sends it anywhere.

import os from 'node:os'
import { readFileSync } from 'node:fs'
import { VERSION, type App } from '../app'
import type { ConnectionLimiter } from '../net/limiter'
import { ff, running } from '../stream/ffmpeg'
import type { Tuner } from '../stream/tuner'
import type { Devices } from './devices'
import { mask, titleKey, type Names } from './mask'
import { noteWords, sumUp, type PlayLog } from './playLog'

/** So much of the log's end goes with it (bytes) */
const LOG = 700_000
/** Settings that say something in words and nothing about anybody */
const PLAIN = new Set(['hwaccel', 'audioFix'])

const age = (from: number) => {
  const s = Math.round((Date.now() - from) / 1000)
  return s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`
}
const secs = (ms?: number) => ms === undefined ? '-' : `${(ms / 1000).toFixed(1)} s`

interface Named { id: string, name?: string, server?: string, url?: string, username?: string, password?: string }

/** Everything that has a name here */
function namesOf (app: App): Names {
  const { db } = app
  const exact: Names['exact'] = [[os.hostname(), '<computer>'], [os.hostname().replace(/\.local$/, ''), '<computer>']]
  try { exact.push([os.userInfo().username, '<user>']) } catch { /* nobody, in some containers */ }
  const all = (table: string, what: string) => {
    db.all<{ data: string }>(`SELECT data FROM ${table}`).forEach((r, i) => {
      const x = JSON.parse(r.data) as Named & { logins?: Named[] }
      if (x.name) exact.push([x.name, `<${what} ${i + 1}>`])
      for (const l of [x, ...(x.logins ?? [])]) {
        for (const secret of [l.username, l.password]) if (secret) exact.push([String(secret), '<sign-in>'])
        for (const address of [l.server, l.url]) {
          try { if (address) exact.push([new URL(address).hostname, '<address>']) } catch { /* no address */ }
        }
      }
    })
  }
  all('sources', 'provider')
  all('epg_sources', 'guide')
  all('libraries', 'library')
  all('media_servers', 'media server')
  db.all<{ name: string }>('SELECT name FROM users').forEach((u, i) => exact.push([u.name, `<profile ${i + 1}>`]))
  for (const d of db.all<{ name: string | null }>('SELECT name FROM devices')) {
    if (d.name) exact.push([d.name, '<device>'])
  }
  // Where this home is on the internet: whoever knows that is at the door
  const { remoteDomain } = app.settings
  const seen = [remoteDomain, remoteDomain?.toLowerCase(), db.kvGet<{ name?: string }>('remote.cert')?.name]
  try { seen.push(new URL(db.kvGet<string>('remote.url') ?? '').hostname) } catch { /* it has no address yet */ }
  for (const name of seen) if (name?.trim()) exact.push([name.trim(), '<address>'])
  const titles = new Set<string>()
  const add = (t: unknown) => { if (typeof t === 'string' && t.trim()) titles.add(titleKey(t)) }
  for (const [table, column] of [
    ['channels', 'name'], ['movies', 'name'], ['series', 'name'], ['episodes', 'title'], ['groups', 'name'],
    ['guide_groups', 'name'], ['plays', 'title'], ['plays', 'sub'], ['progress', 'title'],
  ]) for (const r of db.all<{ t: string }>(`SELECT DISTINCT ${column} AS t FROM ${table}`)) add(r.t)
  for (const table of ['recordings', 'schedules', 'series_rules']) {
    for (const r of db.all<{ data: string }>(`SELECT data FROM ${table}`)) {
      const x = JSON.parse(r.data) as { title?: string, channelName?: string }
      add(x.title)
      add(x.channelName)
    }
  }
  return { exact, titles }
}

function logEnd (app: App) {
  let all = ''
  for (const f of [app.logFile + '.1', app.logFile]) try { all += readFileSync(f, 'utf8') } catch { /* none yet */ }
  if (all.length <= LOG) return all
  return all.slice(all.indexOf('\n', all.length - LOG) + 1)
}

export function problemReport (app: App, s: {
  limiter: ConnectionLimiter
  tuners: { all: () => Tuner[] }
  devices: Devices
  playLog: PlayLog
}): string {
  const f = ff()
  const out: string[] = [
    `broadcastr ${VERSION}: problem report, ${new Date().toISOString()}`,
    '',
    'Names of people, providers, channels and titles, and all addresses, were taken out by the program. It can miss some:',
    'read this before you hand it on.',
    '',
    '== The server',
    `${process.platform} ${process.arch}, ${os.release()}, ${os.cpus().length} cores (${os.cpus()[0]?.model.trim() ?? '?'}), `
      + `${(os.totalmem() / 1e9).toFixed(1)} GB`,
    `Node ${process.versions.node}, ffmpeg ${f.version ?? 'not found'}`,
    `running for ${age(Date.now() - process.uptime() * 1000)}, using ${Math.round(process.memoryUsage().rss / 1e6)} MB, `
      + `load ${os.loadavg().map((x) => x.toFixed(1)).join(' ')}`,
    `settings: ${Object.entries(app.settings)
      .filter(([k, v]) => typeof v === 'boolean' || typeof v === 'number' || PLAIN.has(k))
      .map(([k, v]) => `${k} ${v}`).join(', ')}`,
    '',
    '== Playlists',
  ]
  app.db.all<{ id: string, data: string }>('SELECT id, data FROM sources').forEach((r, i) => {
    const x = JSON.parse(r.data) as {
      type?: string, enabled?: boolean, error?: string, account?: { maxConnections?: number, status?: string }
      counts?: Record<string, number>
    }
    out.push(`${i + 1}: ${x.type}${x.enabled === false ? ' (off)' : ''}, ${s.limiter.limitFor(r.id) || 'no'} stream limit, `
      + `${s.limiter.inUse(r.id)} open, says ${x.account?.maxConnections ?? '?'} allowed, `
      + (x.account?.status ? `${x.account.status}, ` : '')
      + Object.entries(x.counts ?? {}).map(([k, v]) => `${v} ${k}`).join(', ') + (x.error ? `, error: ${x.error}` : ''))
    for (const h of s.limiter.held(r.id)) {
      out.push(`   connection: ${h.kind}, login ${h.login + 1}, for ${age(h.since)} (${h.label})`)
    }
    const w = s.limiter.waitingFor(r.id)
    if (w) out.push(`   waiting for a stream: ${w}`)
  })
  out.push('', '== Open now')
  for (const t of s.tuners.all()) {
    out.push(`channel ${t.label}: ${t.status}${t.waiting ? ' (provider full)' : ''}, for ${age(t.started)}, `
      + `${t.viewers.size} watching, ${t.recordings.size} recording, ${t.reconnects} reconnects, last data ${t.lastDataAt ? age(t.lastDataAt) + ' ago' : 'never'}`)
  }
  for (const j of running.values()) out.push(`ffmpeg: ${j.label}`)
  out.push('', '== Playing, the last 7 days',
    'device | kind | plays | no picture | usual start | slowest | stops | stopped for | hours')
  const notes = s.playLog.last(7)
  const kinds = new Map<string, string>()
  const called = (id?: string) => {
    if (!id) return '?'
    if (!kinds.has(id)) kinds.set(id, `${kinds.size + 1} (${s.devices.about(id)})`)
    return kinds.get(id)!
  }
  for (const p of sumUp(notes)) {
    out.push([
      called(p.device), p.kind, p.plays, p.nothing, secs(p.usual), secs(p.slowest), p.stops, secs(p.stopped),
      p.hours.toFixed(1),
    ].join(' | '))
  }
  out.push('', '== What was played last')
  for (const n of notes.slice(-60)) {
    const words = noteWords(n)
    if (words) out.push(`${new Date(n.t).toISOString()} ${called(n.device)}: ${words}`)
  }
  out.push('', '== The log', logEnd(app))
  return mask(out.join('\n'), namesOf(app))
}
