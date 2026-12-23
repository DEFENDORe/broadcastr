// Series rules: "record every new episode of this". They book the showings the guide has coming up, and delete the
// oldest recordings beyond the number somebody wants kept.

import { DEFAULT_PREFS } from '@broadcastr/core/prefs'
import type { Channel, Programme, Recording, Schedule, SeriesRule } from '@broadcastr/core/types'
import { uid } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import type { Queries } from '../data/queries'
import { HttpError } from '../http/router'
import type { Recorder } from './recorder'
import { scheduleId } from './clashes'
import type { Scheduler } from './scheduler'
import { normTitle, tellingWord } from './titles'

/** How many episodes a rule remembers having recorded, and how many it was told to leave out */
const REMEMBERED = 1000, SKIPPED = 200
/** An episode counts as recorded with at least this part of it there */
const ENOUGH = 0.9

/** One showing a rule recorded: usually one file, more if the server was started again meanwhile */
interface Take { recs: Recording[], sub?: string, started: number, whole: boolean }

/** A rule's recordings by showing, newest first */
function takesOf (recs: Recording[], ruleId: string): Take[] {
  const by = new Map<string, Recording[]>()
  for (const r of recs) {
    if (r.ruleId !== ruleId || r.status !== 'done') continue
    const key = r.scheduleId ?? r.id
    const have = by.get(key)
    if (have) have.push(r); else by.set(key, [r])
  }
  return [...by.values()].map((list) => {
    const { programmeStart, programmeStop } = list[0]
    const long = programmeStart && programmeStop ? (programmeStop - programmeStart) / 1000 : 0
    const there = list.reduce((sum, r) => sum + Math.max(0, long - (r.missing ?? 0)), 0)
    return {
      recs: list,
      sub: list[0].sub?.toLowerCase(),
      started: Math.max(...list.map((r) => r.started)),
      whole: list.some((r) => !r.missing) || there >= long * ENOUGH,
    }
  }).sort((a, b) => b.started - a.started)
}

export class SeriesRules {
  constructor (
    private app: App,
    private queries: Queries,
    private recorder: Recorder,
    private scheduler: Scheduler
  ) {}

  private get db () { return this.app.db }

  list (): SeriesRule[] { return this.db.docs<SeriesRule>('series_rules').all() }
  get (id: string) { return this.db.docs<SeriesRule>('series_rules').get(id) }

  private put (rule: SeriesRule) {
    this.db.run('INSERT OR REPLACE INTO series_rules (id, data) VALUES (?, ?)', rule.id, JSON.stringify(rule))
    this.app.changed(['rules'])
  }

  /** What a rule has booked and that hasn't begun (not what is fetched from an archive: that was on already) */
  private bookedFor (ruleId: string) {
    return this.scheduler.list().filter((s) => s.ruleId === ruleId && s.status === 'pending' && !s.archive)
  }

  save (r: Partial<SeriesRule> & { title: string }, userId?: string): SeriesRule {
    const prev = r.id ? this.get(r.id) : undefined
    const rule: SeriesRule = {
      id: r.id || uid(),
      title: r.title.trim(),
      channelId: r.channelId || undefined,
      channelName: r.channelName,
      newOnly: !!r.newOnly,
      keep: Math.max(0, Number(r.keep) || 0),
      padBefore: Number(r.padBefore ?? 2),
      padAfter: Number(r.padAfter ?? 5),
      enabled: r.enabled !== false,
      created: r.created || Date.now(),
      userId: prev?.userId ?? r.userId ?? userId,
      skipped: prev?.skipped,
      made: prev?.made,
    }
    if (!rule.title) throw new HttpError(400, 'A title to match is required.')
    this.put(rule)
    // What it booked as it was before goes: turned off it records nothing, and what still fits is booked again
    const other = prev && (prev.title !== rule.title || prev.channelId !== rule.channelId
      || prev.newOnly !== rule.newOnly)
    if (other || !rule.enabled) for (const s of this.bookedFor(rule.id)) this.scheduler.cancel(s.id)
    this.apply()
    return rule
  }

  remove (id: string) {
    this.db.run('DELETE FROM series_rules WHERE id = ?', id)
    for (const s of this.scheduler.list()) if (s.ruleId === id && s.status === 'pending') this.scheduler.cancel(s.id)
    this.app.changed(['rules', 'schedules'])
  }

  /**
   * Whether a rule for every channel may look at this one, for whoever made it: not at one that is locked, as nobody
   * was asked for the PIN. (A rule for one channel was, when it was made.)
   */
  allowed: (ch: Channel, userId?: string) => boolean = () => true

  /** Upcoming airings for a rule (shown in the rule editor) */
  upcoming (rule: Pick<SeriesRule, 'title' | 'channelId' | 'newOnly' | 'userId'>, limit = 30) {
    const want = normTitle(rule.title)
    if (!want) return []
    const viewer = { id: '', prefs: DEFAULT_PREFS }
    const byKey = this.queries.channelsByEpgKeyCached(viewer)
    const keys: string[] = []
    if (rule.channelId) {
      const ch = this.queries.channel(rule.channelId)
      if (ch?.epgKey) keys.push(ch.epgKey)
    } else {
      keys.push(...byKey.keys())
    }
    const now = Date.now()
    // Narrow by the title's most telling word, and by channel when the rule names one. (This used
    // to look for the first word only and keep 2000 rows: for "The Simpsons" that was the next 2000
    // programmes with "the" in the title, so later airings were never found or scheduled.)
    const oneChannel = rule.channelId && keys.length === 1 ? keys[0] : undefined
    const rows = this.queries.programmesWith(tellingWord(rule.title), now, 20_000, oneChannel)
    const keySet = new Set(keys)
    const out: { p: Programme, channel: Channel }[] = []
    const seenStart = new Set<string>()
    for (const p of rows) {
      if (!keySet.has(p.epgKey) || normTitle(p.title) !== want) continue
      if (rule.newOnly && p.repeat) continue
      const chans = rule.channelId ? [this.queries.channel(rule.channelId)!] : (byKey.get(p.epgKey) ?? [])
      const ch = rule.channelId
        ? chans[0]
        : chans.find((c) => this.allowed(c, rule.userId))
      if (!ch) continue
      // Same airing on several channels (HD/SD copies, shared guides): once
      const k = p.start + '|' + (p.ep ?? p.sub ?? '')
      if (seenStart.has(k)) continue
      seenStart.add(k)
      out.push({ p, channel: ch })
      if (out.length >= limit) break
    }
    return out
  }

  /**
   * Somebody took off what a rule had booked: it isn't booked again. `showing`: only this time (it was in the way
   * of something else), so the episode is recorded when it is on again.
   */
  skip (s: Schedule, showing = false) {
    const rule = s.ruleId ? this.get(s.ruleId) : undefined
    if (!rule) return
    const skipped = [...(rule.skipped ?? []), { id: s.id, sub: showing ? undefined : s.sub?.toLowerCase() }]
    this.put({ ...rule, skipped: skipped.slice(-SKIPPED) })
  }

  /** Somebody wants this after all: the rule that was to leave it out, which has it back */
  takeBack (id: string, title: string, names: (string | undefined)[]): { ruleId: string, sub?: string } | undefined {
    const subs = names.map((n) => n?.toLowerCase())
    for (const rule of this.list()) {
      const mine = normTitle(rule.title) === normTitle(title)
      const left = rule.skipped?.filter((x) => x.id === id || (mine && x.sub && subs.includes(x.sub)))
      if (!left?.length) continue
      this.put({ ...rule, skipped: rule.skipped!.filter((x) => !left.includes(x)) })
      return { ruleId: rule.id, sub: names.find((n) => n && left.some((x) => x.sub === n.toLowerCase())) }
    }
    return undefined
  }

  /**
   * The episodes a rule needn't record: those it has recorded, or is about to, and those somebody took off. What was
   * recorded is written down, as a recording may be watched and deleted before the episode is on again.
   */
  private has (rule: SeriesRule, recs: Recording[], schedules: Schedule[]): Set<string> {
    const made = new Set(rule.made)
    for (const t of takesOf(recs, rule.id)) if (t.sub && t.whole) made.add(t.sub)
    if (made.size > (rule.made?.length ?? 0)) this.put({ ...rule, made: [...made].slice(-REMEMBERED) })
    const have = new Set(made)
    for (const x of rule.skipped ?? []) if (x.sub) have.add(x.sub)
    for (const s of schedules) {
      if (s.ruleId === rule.id && s.sub && (s.status === 'pending' || s.status === 'active')) {
        have.add(s.sub.toLowerCase())
      }
    }
    return have
  }

  /** Creates scheduled recordings for every rule's upcoming airings (skipping episodes already recorded). */
  apply () {
    const rules = this.list().filter((r) => r.enabled)
    if (!rules.length) return
    const recs = this.recorder.list()
    const schedules = this.scheduler.list()
    let added = 0
    for (const rule of rules) {
      const have = this.has(rule, recs, schedules)
      const left = new Set(rule.skipped?.map((x) => x.id))
      for (const { p, channel } of this.upcoming(rule, 60)) {
        const id = scheduleId(channel.id, p.start, 'record')
        if (this.scheduler.get(id) || left.has(id)) continue
        const epKey = (p.ep ?? p.sub)?.toLowerCase()
        if (epKey && have.has(epKey)) continue
        if (epKey) have.add(epKey)
        // No stream for it then? The same episode is often on again: that showing, if it is free
        const book = this.scheduler.booked()
        const clash = this.scheduler.clashes(
          { id, channelId: channel.id, start: p.start, stop: p.stop },
          book
        ).length > 0
        const other = clash ? this.scheduler.otherShowing(channel, p, book, !!rule.channelId) : undefined
        const otherId = other && scheduleId(other.channelId, other.start, 'record')
        // (that one is booked already, by hand perhaps: it is recorded then, and stays whose it is)
        if (otherId && this.scheduler.get(otherId)) continue
        const first = { channelId: channel.id, channelName: channel.name, start: p.start, stop: p.stop }
        const at = other && !left.has(otherId!) ? other : first
        this.scheduler.save({
          id: scheduleId(at.channelId, at.start, 'record'),
          kind: 'record',
          channelId: at.channelId,
          channelName: at.channelName,
          title: p.title,
          sub: p.ep ?? p.sub,
          start: at.start,
          stop: at.stop,
          status: 'pending',
          ruleId: rule.id,
          userId: rule.userId,
        })
        added++
      }
    }
    if (added) this.app.log('info', `series rules: scheduled ${added} recording${added > 1 ? 's' : ''}`)
  }

  /**
   * These channels have another guide now: what was booked for a rule and isn't in it (the wrong guide said so)
   * goes, or the right showing of that episode would count as booked already. Then the rules look again.
   */
  guideChanged (channelIds: string[]) {
    const ids = new Set(channelIds)
    for (const s of this.scheduler.list()) {
      if (!s.ruleId || s.status !== 'pending' || s.archive || !ids.has(s.channelId)) continue
      const key = this.queries.channel(s.channelId)?.epgKey
      const p = key ? this.queries.current(key, s.start) : undefined
      if (p?.start !== s.start || normTitle(p.title) !== normTitle(s.title)) this.scheduler.cancel(s.id)
    }
    this.apply()
  }

  /** It has recorded something: that is remembered, and the oldest beyond its "keep" count go */
  recorded (ruleId: string) {
    const rule = this.get(ruleId)
    if (!rule) return
    const recs = this.recorder.list()
    this.has(rule, recs, [])
    if (!rule.keep) return
    for (const t of takesOf(recs, ruleId).slice(rule.keep)) for (const r of t.recs) this.recorder.delete(r.id)
  }
}
