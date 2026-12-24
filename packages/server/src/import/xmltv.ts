// Importing an XMLTV guide, and the guide made from the names of event channels.

import { setTimeout as sleep } from 'node:timers/promises'
import { eventOf } from '@broadcastr/core/lib/eventName'
import { channelCountry } from '@broadcastr/core/lib/region'
import { HOUR, MINUTE } from '@broadcastr/core/lib/util'
import { genreOf, kindOfCategories, nothingOn } from '@broadcastr/core/lib/genre'
import { guideSuits, freeGuide } from '@broadcastr/core/lib/freeGuides'
import { channelNames, epgChannelNames, MATCHING } from '@broadcastr/core/lib/epgMatch'
import { sportyProgramme } from '@broadcastr/core/sports/match'
import { REPLAY_SPAN } from '@broadcastr/core/sports/replay'
import { XmltvParser, type SimpleProgramme } from '@broadcastr/core/import/XmltvParser'
import type { EpgSource } from '@broadcastr/core/types'
import { openSource } from '../net/fetch'
import type { Db } from '../db/sqlite'
import { BATCH, type EpgReporter } from './shared'
import { forgetProgrammes } from './forget'
import { KnownKinds, shareKinds } from './kinds'

/** How long programmes are kept once they are over: as far back as the TV guide goes */
const PAST = 12 * HOUR
/** How often it is told that there is more of a guide, while it is read (ms) */
const TELL_EVERY = 5000

/**
 * Gives event channels a guide of their own, made from their names (core/src/lib/eventName.ts).
 * Every import does all of them again: the names change with the events.
 */
export function importEvents (db: Db) {
  const now = Date.now()
  const rows: [string, number, number, string][] = []
  for (const c of db.stmt(
    'SELECT id, name, grp, archive_days > 0 OR catchup IS NOT NULL archive FROM channels'
  ).iterate() as Iterable<{ id: string, name: string, grp: string, archive: number }>) {
    const e = eventOf(c.name, channelCountry({ name: c.name, group: c.grp }), now)
    if (e && e.stop > now - (c.archive ? REPLAY_SPAN : PAST)) rows.push(['event|' + c.id, e.start, e.stop, e.title])
  }
  const add = db.raw.prepare(
    "INSERT INTO programmes (epg_key, start, stop, title, genre, cat) VALUES (?, ?, ?, ?, ?, 'Event')"
  )
  db.tx(() => {
    db.run("DELETE FROM programmes WHERE epg_key >= 'event|' AND epg_key < 'event}'")
    for (const [key, start, stop, title] of rows) add.run(key, start, stop, title, genreOf(undefined, title) ?? null)
  })
}

/**
 * tvg-ids and names of the playlist channels a guide could be for, so only usable guide data is kept. And the guide
 * channels somebody picked by hand, whatever they are called: no channel of that name may be left.
 */
function wantedChannels (db: Db, guideId: string, country: string | undefined) {
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const c of db.stmt(
    'SELECT name, grp, tvg_id FROM channels'
  ).iterate() as Iterable<{ name: string, grp: string, tvg_id: string | null }>) {
    if (c.tvg_id) ids.add(c.tvg_id)
    if (!guideSuits(country, { name: c.name, group: c.grp })) continue
    for (const k of channelNames(c.name)) names.add(k)
  }
  const any = ids.size > 0 || names.size > 0
  const prefix = guideId + '|'
  for (const { epg_key: key } of db.all<{ epg_key: string }>('SELECT DISTINCT epg_key FROM epg_pins')) {
    if (key.startsWith(prefix)) ids.add(key.slice(prefix.length))
  }
  return { ids, names, any }
}

interface ProgrammeRow {
  id: number
  epg_key: string
  start: number
  stop: number
  title: string
  descr: string | null
  sub: string | null
  is_new: number | null
  genre: string | null
  cat: string | null
  extra: string | null
}

/** What may have been a game, of a guide as it was read last (`lastOld`: its rows end there), that is over */
const pastSport = (db: Db, prefix: string, lastOld: number, now: number) =>
  db.all<ProgrammeRow>(
    'SELECT * FROM programmes WHERE epg_key >= ? AND epg_key < ? AND id <= ? AND stop <= ? AND stop > ?',
    prefix, prefix + '￿', lastOld, now, now - REPLAY_SPAN
  ).filter((r) => sportyProgramme(r.title, r.sub, r.genre))

/** Programmes of every guide that are over long enough go; what may have been a game goes later (`keepSport`) */
async function forgetPast (db: Db, keepFrom: number, keepSport: number) {
  await forgetProgrammes(db, 'stop < ?', keepSport)
  const gone: number[] = []
  for (const r of db.stmt(
    'SELECT id, title, sub, genre FROM programmes WHERE stop < ?'
  ).iterate(keepFrom) as Iterable<Pick<ProgrammeRow, 'id' | 'title' | 'sub' | 'genre'>>) {
    if (!sportyProgramme(r.title, r.sub, r.genre)) gone.push(r.id)
  }
  const drop = db.stmt('DELETE FROM programmes WHERE id = ?')
  for (let i = 0; i < gone.length; i += BATCH) {
    db.tx(() => { for (const id of gone.slice(i, i + BATCH)) drop.run(id) })
    await sleep(15)
  }
}

/** By how much each of a guide's channels is off, in milliseconds, by its id in the guide */
function shiftsOf (db: Db, eid: string) {
  const out = new Map<string, number>()
  for (const r of db.all<{ key: string, minutes: number }>(
    'SELECT key, minutes FROM epg_shifts WHERE key >= ? AND key < ?', eid + '|', eid + '|\uffff'
  )) out.set(r.key.slice(eid.length + 1), r.minutes * MINUTE)
  return out
}

export async function importXmltv (
  db: Db,
  src: EpgSource & { filePath?: string },
  report: EpgReporter,
  opts: { keepDays?: number } = {}
) {
  const eid = src.id
  report.progress({ phase: 'Downloading guide' })
  const from = src.filePath ?? src.url
  if (!from) throw new Error('This guide has no URL or file.')
  // Existing programmes stay until the new guide is in; then the old rows go.
  // (which those are is looked up as the first new one is written: until then another import may take rows out, and
  // the numbers of those are given out again. None at all is an answer too: 0, with everything after it new)
  let lastOld: number | undefined
  const newestRow = () => Number(db.get<{ m: number }>('SELECT MAX(id) m FROM programmes')?.m ?? 0)
  const wanted = wantedChannels(db, eid, freeGuide(src.url)?.country)
  const opened = await openSource(from)
  const now = Date.now()
  const keepFrom = now - PAST
  const known = new KnownKinds(db)
  // What may have been a game is kept longer if a provider has an archive: yesterday's games are found by it
  const archive = !!db.get('SELECT 1 FROM channels WHERE archive_days > 0 OR catchup IS NOT NULL LIMIT 1')
  const keepSport = archive ? now - REPLAY_SPAN : keepFrom
  /** Where the new guide begins, by channel */
  const begins = new Map<string, number>()
  const keepUntil = now + (opts.keepDays ?? 8) * 24 * HOUR
  let count = 0
  /** Programmes in the file, wanted or not */
  let read = 0
  let told = 0
  let skipped = 0
  const keep = new Map<string, boolean>()
  const seenChannels = new Set<string>()
  const displayOf = new Map<string, string>()
  const insProg = db.raw.prepare(
    'INSERT INTO programmes (epg_key, start, stop, title, descr, sub, is_new, genre, cat, extra) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  )
  const insChan = db.raw.prepare(
    'INSERT OR REPLACE INTO epg_channels (id, epg_source_id, names, display) VALUES (?, ?, ?, ?)'
  )
  let batch: unknown[][] = []
  let chanBatch: unknown[][] = []
  // A guide whose times are off is put right as it is read: all of it (`shift`), and one channel of it more
  const shifts = shiftsOf(db, eid)
  const whole = (Number(src.shift) || 0) * MINUTE

  const flush = () => {
    const b = batch, c = chanBatch
    batch = []; chanBatch = []
    if (!b.length && !c.length) return
    db.tx(() => {
      if (b.length) lastOld ??= newestRow()
      for (const r of c) insChan.run(...(r as [string, string, string, string | null]))
      for (const r of b) {
        insProg.run(...(r as [string, number, number, string, string
          | null, string | null, number | null, string | null, string | null, string | null]))
      }
    })
    // (not with every batch: whoever shows the guide or today's games reads them again each time)
    if (Date.now() - told < TELL_EVERY) return
    told = Date.now()
    report.changed(['programmes', 'epg'])
  }

  const decide = (id: string, names: string[]) => {
    const ok = !wanted.any || wanted.ids.has(id) || names.some((x) => wanted.names.has(x))
    keep.set(id, ok)
    if (ok && !seenChannels.has(id)) {
      seenChannels.add(id)
      chanBatch.push([`${eid}|${id}`, eid, JSON.stringify(names), displayOf.get(id) ?? null])
    }
    return ok
  }

  // Broken off, what came of it goes again where there was a guide before: that one stays whole, and each further
  // try would leave another copy of the same programmes
  const undo = async (e: unknown) => {
    const [from, to] = [eid + '|', eid + '|￿']
    const had = lastOld !== undefined
      && db.get('SELECT 1 FROM programmes WHERE epg_key >= ? AND epg_key < ? AND id <= ? LIMIT 1', from, to, lastOld)
    if (had) {
      await forgetProgrammes(db, 'epg_key >= ? AND epg_key < ? AND id > ?', from, to, lastOld!)
      report.changed(['programmes', 'epg'])
    }
    throw e
  }

  await new Promise<void>((resolve, reject) => {
    const parser = new XmltvParser(opened.stream, opened.size, true)
    parser.on('channel', (ch: { id: string, 'display-name': { value: string }[], icon?: { src?: string }[] }) => {
      const id = ch.id.toLowerCase()
      if (ch['display-name'][0]?.value) displayOf.set(id, ch['display-name'][0].value)
      decide(id, epgChannelNames(id, ch['display-name'].map((d) => d.value)))
    })
    parser.on('programme', (p) => {
      const sp = p as SimpleProgramme
      if (!Number.isFinite(sp.start)) return
      read++
      const id = sp.channel.toLowerCase()
      let ok = keep.get(id)
      if (ok === undefined) ok = decide(id, epgChannelNames(id, []))
      if (!ok) { skipped++; return }
      const by = whole + (shifts.get(id) ?? 0)
      const start = sp.start + by
      const stop = (sp.stop ?? sp.start + HOUR) + by
      if (stop < keepSport || start > keepUntil) return
      const title = sp.title || 'Untitled'
      const genre = (nothingOn(title) ? undefined : kindOfCategories(sp.categories))
        ?? known.of(title, start, stop) ?? null
      if (stop < keepFrom && !sportyProgramme(title, sp.secondaryTitle, genre)) return
      const ex: Record<string, unknown> = {}
      if (sp.episodeNum) ex.ep = sp.episodeNum
      if (sp.repeat) ex.repeat = true
      if (sp.icon) ex.icon = sp.icon
      const extra = Object.keys(ex).length ? JSON.stringify(ex) : null
      const key = `${eid}|${id}`
      if (start < (begins.get(key) ?? Infinity)) begins.set(key, start)
      batch.push([
        key,
        start,
        stop,
        title,
        sp.description ?? null,
        sp.secondaryTitle ?? null,
        sp.isNew ? 1 : null,
        genre,
        sp.categories?.[0] ?? null,
        extra,
      ])
      count++
      if (batch.length >= BATCH) flush()
    })
    parser.on('progress', (p) =>
      report.progress({
        phase: 'Reading guide',
        percent: Number.isFinite(p.percent) && p.fileSize ? p.percent : undefined,
        detail: `${count.toLocaleString()} programmes for ${seenChannels.size.toLocaleString()} of your channels`,
      }))
    parser.on('done', () => {
      if (!read && db.get('SELECT 1 FROM programmes WHERE epg_key >= ? AND epg_key < ? LIMIT 1', eid + '|', eid + '|￿')) {
        reject(new Error('The guide came with nothing in it. What was there before is kept.'))
        return
      }
      try { flush(); resolve() } catch (e) { reject(e) }
    })
    parser.on('error', reject)
    parser.Parse().catch(reject)
  }).catch(undo)

  report.progress({ phase: 'Cleaning up guide' })
  const prefix = eid + '|'
  // Most guides begin today: the games before that are taken over from the last one
  const upTo = lastOld ?? newestRow()
  const before = archive
    ? pastSport(db, prefix, upTo, now).filter((r) => r.stop <= (begins.get(r.epg_key) ?? 0))
    : []
  await forgetProgrammes(db, 'epg_key >= ? AND epg_key < ? AND id <= ?', prefix, prefix + '￿', upTo)
  db.tx(() => {
    for (const r of before) {
      insProg.run(r.epg_key, r.start, r.stop, r.title, r.descr, r.sub, r.is_new, r.genre, r.cat, r.extra)
    }
  })
  const staleCh = db.all<{ id: string }>(
    'SELECT id FROM epg_channels WHERE epg_source_id = ?',
    eid
  ).filter((r) => !seenChannels.has(r.id.slice(prefix.length)))
  if (staleCh.length) db.tx(() => { for (const r of staleCh) db.run('DELETE FROM epg_channels WHERE id = ?', r.id) })
  await forgetPast(db, keepFrom, keepSport)
  importEvents(db)
  await shareKinds(db)
  report.changed(['programmes', 'epg'])
  report.patchEpg({
    lastSync: Date.now(),
    matching: MATCHING,
    status: undefined,
    channels: seenChannels.size,
    programmes: count,
  })
  return { programmes: count, channels: seenChannels.size, skipped }
}
