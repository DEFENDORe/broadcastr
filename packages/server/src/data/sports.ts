// Live sports: ESPN scoreboards (fetched and cached once for everyone, each for as long as it can be trusted)
// matched to the channels that carry each game in this viewer's lineup.

import type { Channel, Programme } from '@broadcastr/core/types'
import { fetchScoreboard, setSportsApiBase, type Game } from '@broadcastr/core/sports/espn'
import { fetchGameStats, type GameStats } from '@broadcastr/core/sports/stats'
import {
  matchGames, matchingGames, sportyChannel, sportyProgramme, type WatchOption,
} from '@broadcastr/core/sports/match'
import { replaysOf, REPLAY_DAYS, REPLAY_SPAN } from '@broadcastr/core/sports/replay'
import {
  findingReruns, maybeRerun, mayBeIn, rerunOptions, RERUN_DAYS,
} from '@broadcastr/core/sports/rerun'
import { fetchTeams, type TeamPick } from '@broadcastr/core/sports/teams'
import { packOptions } from '@broadcastr/core/sports/sent'
import { boardGoodFor, LIVE } from '@broadcastr/core/sports/fresh'
import { archiveDays, canCatchup } from '@broadcastr/core/lib/catchup'
import { afterGame } from '@broadcastr/core/sports/match'
import { HOUR } from '@broadcastr/core/lib/util'
import { setImmediate as soon } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import type { App } from '../app'
import type { Queries } from './queries'
import type { Viewer } from './viewer'
import { getJson } from '../net/fetch'
import { PROGRAMME_COLS, toProgramme } from '../db/rows'

/**
 * The scores, and where each game can be watched (the channels once, as packOptions sends them). The second is
 * most of it by far and changes every few minutes at most, while scores are asked for twice a minute: so it has
 * a `tag`, and whoever says they `have` that one is sent the scores alone.
 */
export interface SportsResult extends Partial<ReturnType<typeof packOptions>> {
  games: Game[]
  tomorrow: Game[]
  yesterday: Game[]
  /** From before yesterday: those that can still be watched, the last first */
  older: Game[]
  progGame?: [string, string][]
  /** Programmes that show a game that is over, from the archive or once more: the guide shows no score there */
  replayed?: [string, string][]
  tag: string
  updated: number
  error: string | null
}

export class Sports {
  private boards = new Map<string, { at: number, keep: number, games: Promise<Game[]> }>()
  private matched = new Map<string, { key: string, found: Promise<ReturnType<typeof matchGames>> }>()
  /** Where games that are over were shown on channels with an archive, by viewer */
  private replays = new Map<string, {
    key: string, options: Map<string, WatchOption[]>, shown: Map<string, string>
  }>()
  /** Programmes that show an old game again, by viewer */
  private reruns = new Map<string, { key: string, found: Promise<Map<string, string>> }>()

  constructor (private app: App, private queries: Queries) {
    const apply = () => { if (app.settings.sportsApi) setSportsApiBase(app.settings.sportsApi) }
    apply()
    app.onSettings(apply)
  }

  /** `keep`: how long at least, for a day that is long over */
  private board (league: string, day?: Date, keep = 0): Promise<Game[]> {
    const key = league + '|' + (day ? day.toDateString() : 'current')
    const hit = this.boards.get(key)
    if (hit && Date.now() - hit.at < hit.keep) return hit.games
    const games = fetchScoreboard(league, (url) => getJson(url, { timeout: 15_000 }), day)
    // (nobody asks for the boards of last week any more)
    for (const [k, b] of this.boards) if (Date.now() - b.at > 24 * HOUR) this.boards.delete(k)
    // Good for half a minute until it is known what is on it: then for as long as nothing on it can change
    const read = { at: Date.now(), keep: LIVE, games }
    this.boards.set(key, read)
    games.then((list) => { read.keep = Math.max(keep, boardGoodFor(list, read.at)) }, () => {
      if (this.boards.get(key) === read) this.boards.delete(key)
    })
    return games
  }

  /** Game details (sports/stats.ts) by game id, kept a little while: everyone looking shares one fetch */
  private details = new Map<string, { at: number, keep: number, stats: Promise<GameStats | null> }>()

  /**
   * One game's details. A game on now is asked for again after 20 seconds, one that is over
   * after an hour; one on no scoreboard this server has read is not asked for at all.
   */
  async stats (gameId: string): Promise<GameStats | null> {
    const hit = this.details.get(gameId)
    if (hit && Date.now() - hit.at < hit.keep) return hit.stats
    const game = await this.known(gameId)
    if (!game || game.state === 'pre') return null
    const stats = fetchGameStats(gameId, (url) => getJson(url, { timeout: 15_000 }))
    this.details.set(gameId, { at: Date.now(), keep: game.state === 'in' ? 20_000 : HOUR, stats })
    stats.catch(() => this.details.delete(gameId))
    // Only so many kept: the oldest go first
    for (const key of this.details.keys()) { if (this.details.size <= 60) break; this.details.delete(key) }
    return stats
  }

  private teamLists = new Map<string, { at: number, teams: Promise<TeamPick[]> }>()

  /** A league's teams, to pick favourites from (they change once a year) */
  teams (league: string): Promise<TeamPick[]> {
    const hit = this.teamLists.get(league)
    if (hit && Date.now() - hit.at < 24 * HOUR) return hit.teams
    const teams = fetchTeams(league, (url) => getJson(url, { timeout: 15_000 }))
    this.teamLists.set(league, { at: Date.now(), teams })
    teams.then((t) => { if (!t.length) this.teamLists.delete(league) }, () => this.teamLists.delete(league))
    return teams
  }

  /** A game from a scoreboard already fetched for someone (so an id from outside never starts a fetch of its own) */
  private async known (gameId: string): Promise<Game | undefined> {
    for (const [key, b] of this.boards) {
      if (!gameId.startsWith(key.slice(0, key.indexOf('|')) + ':')) continue
      const game = (await b.games.catch(() => [] as Game[])).find((g) => g.id === gameId)
      if (game) return game
    }
    return undefined
  }

  private async candidates (viewer: Viewer) {
    await this.queries.guides.guidesFirst()
    const byEpgKey = this.queries.channelsByEpgKeyCached(viewer)
    const channels: Channel[] = []
    for (const list of byEpgKey.values()) for (const c of list) if (sportyChannel(c)) channels.push(c)
    // Sporty channels without a guide still match by team/event name
    for (const c of this.queries.sportyWithoutGuide(viewer)) channels.push(c)
    const now = Date.now()
    const programmes = (await this.sportyProgrammes(now))
      .filter((p) => byEpgKey.has(p.epgKey) && p.stop > now - 5 * HOUR && p.start < now + 36 * HOUR)
    return { channels, programmes, byEpgKey }
  }

  /**
   * The channels games that are over can be had on from a provider's archive, and for how long. A game is looked
   * for once (until the guide or the channels change), and only on channels with an archive, so it costs nothing
   * where no provider has one.
   */
  private findReplays (
    viewer: Viewer, games: Game[], sporty: Programme[], lists: string, now: number
  ): Map<string, WatchOption[]> {
    const key = [lists, viewer.kids, viewer.prefs.hideAdult].join('|')
    let known = this.replays.get(viewer.id)
    if (known?.key !== key) {
      known = { key, options: new Map(), shown: new Map() }
      this.replays.set(viewer.id, known)
    }
    const options = known!.options
    const fresh = games.filter((g) => g.state === 'post' && !options.has(g.id))
    if (fresh.length) {
      const byEpgKey = new Map<string, Channel[]>()
      const channels = this.queries.sportyWithoutGuide(viewer).filter((c) => archiveDays(c) > 0)
      for (const [epgKey, list] of this.queries.channelsByEpgKeyCached(viewer)) {
        const kept = list.filter((c) => archiveDays(c) > 0)
        if (!kept.length) continue
        byEpgKey.set(epgKey, kept)
        for (const c of kept) if (sportyChannel(c)) channels.push(c)
      }
      const programmes = !byEpgKey.size ? [] : sporty.filter((p) =>
        byEpgKey.has(p.epgKey) && fresh.some((g) => p.stop > g.start && p.start < g.start + 7 * HOUR))
      const { options: found, progGame } = byEpgKey.size || channels.length
        ? matchGames({ games, only: new Set(fresh.map((g) => g.id)), programmes, byEpgKey, channels, now })
        : { options: new Map<string, WatchOption[]>(), progGame: new Map<string, string>() }
      for (const [programme, game] of progGame) known!.shown.set(programme, game)
      const guide = new Map<string, Programme[]>()
      for (const p of programmes) {
        const list = guide.get(p.epgKey)
        if (list) list.push(p)
        else guide.set(p.epgKey, [p])
      }
      for (const g of fresh) options.set(g.id, replaysOf(g, found.get(g.id) ?? [], games, guide, now))
    }
    // Those still in the archive
    const out = new Map<string, WatchOption[]>()
    for (const g of games) {
      const left = options.get(g.id)?.filter((o) => canCatchup(o.channel, o.replay!.from, now))
      if (left?.length) out.set(g.id, left)
    }
    return out
  }

  /**
   * The programmes that show an old game again, up to a day ahead, and the games of the last week. The scoreboards
   * of last week are only asked for where the guide has something that may be one, and once: nothing on them changes.
   */
  private async findReruns (
    viewer: Viewer, leagues: string[], day: (offset: number) => Date, games: Game[],
    known: Map<string, string>, sporty: Programme[], lists: string, now: number
  ) {
    const byEpgKey = this.queries.channelsByEpgKeyCached(viewer)
    // (not further than the games to come are known: two teams often meet again within days)
    const programmes = sporty.filter((p) =>
      p.stop > now - REPLAY_SPAN && p.start < now + 24 * HOUR && byEpgKey.has(p.epgKey)
      && !known.has(`${p.epgKey}|${p.start}`) && maybeRerun(p))
    const asked = leagues.filter((l) => programmes.some((p) => mayBeIn(p, l)))
    const boards = asked.flatMap((l) =>
      Array.from({ length: RERUN_DAYS - 1 }, (_, i) => this.board(l, day(-2 - i), 12 * HOUR)))
    const old = (await Promise.allSettled(boards)).flatMap((r) => r.status === 'fulfilled' ? r.value : [])
    const all = [...new Map([...old, ...games].map((g) => [g.id, g])).values()]
    const key = [lists, viewer.kids, viewer.prefs.hideAdult, Math.floor(now / (5 * 60_000)), known.size,
      ...all.filter((g) => g.state === 'post').map((g) => g.id)].join('|')
    let r = this.reruns.get(viewer.id)
    if (r?.key !== key) {
      r = { key, found: unhurried(findingReruns({ games: all, programmes, known })) }
      this.reruns.set(viewer.id, r)
    }
    const found = await r!.found
    return { found, old, options: rerunOptions(found, programmes, byEpgKey, now) }
  }

  /** The programmes that may be a game, read for a whole hour's worth of the windows above at a time */
  private sporty: { v: string, hour: number, list: Promise<Programme[]> } | null = null

  /**
   * Programmes from some days ago to 36 hours ahead whose genre, title or subtitle is about sport:
   * a superset for any moment of this hour (each caller narrows it to its own window). With
   * several guides that window is most of the programmes table, so it is read once, and in the
   * file's own order with only the columns that decide: through the index on when programmes end,
   * the rows came from all over the file and took seconds whenever they weren't in memory. A little
   * at a time (`Db.slowly`), as a second and more of it held up every stream. Read again when the
   * guides change or the hour does.
   */
  private sportyProgrammes (now: number): Promise<Programme[]> {
    const v = this.guideRead()
    const hour = Math.floor(now / HOUR)
    if (this.sporty?.v === v && this.sporty.hour === hour) return this.sporty.list
    const reading = { v, hour, list: this.readSporty(hour) }
    this.sporty = reading
    // (one that failed isn't kept: whoever asks next tries again)
    reading.list.catch(() => { if (this.sporty === reading) this.sporty = null })
    return reading.list
  }

  /**
   * The version of the guide these go by. While one is being read in it is told every few seconds that there is
   * more, and all of it was gone through again for each look at the scores: until it is there, the last one is good.
   */
  private guide = ''
  private guideRead () {
    if (!this.guide || !this.readingGuide()) this.guide = this.app.v('programmes')
    return this.guide
  }
  /** Is a guide being read in? (set by the server) */
  readingGuide: () => boolean = () => false

  private async readSporty (hour: number): Promise<Programme[]> {
    const ids: number[] = []
    await this.app.db.slowly<{ id: number, title: string, sub: string | null, genre: string | null }>(
      'SELECT id, title, sub, genre FROM programmes NOT INDEXED WHERE stop > ? AND start < ?',
      [hour * HOUR - REPLAY_SPAN, (hour + 1) * HOUR + 36 * HOUR],
      ({ id, title, sub, genre }) => { if (sportyProgramme(title, sub, genre)) ids.push(id) }
    )
    // Then all of the few that may be a game, descriptions included (matching reads them)
    const list: Programme[] = []
    for (let i = 0; i < ids.length; i += 500) {
      const some = ids.slice(i, i + 500)
      const rows = this.app.db.all(
        `SELECT ${PROGRAMME_COLS} FROM programmes WHERE id IN (${some.map(() => '?').join(',')})`,
        ...some
      )
      list.push(...rows.map(toProgramme))
      await soon()
    }
    // In the order the old query gave them (by end, then as stored): where a channel has two
    // programmes for one game, the first one is shown
    return list.sort((a, b) => a.stop - b.stop || Number(a.id) - Number(b.id))
  }

  async get (viewer: Viewer, leagues: string[], tz: number, have?: string): Promise<SportsResult> {
    const now = Date.now()
    // Days in the viewer's time zone (offset in minutes, like Date.getTimezoneOffset)
    const local = (t: number) => new Date(t - tz * 60_000)
    const day = (offset: number) => {
      const d = local(now)
      d.setUTCDate(d.getUTCDate() + offset)
      return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12))
    }
    const reqs: Promise<Game[]>[] = []
    for (const l of leagues) {
      for (const off of [-1, 0, 1]) reqs.push(this.board(l, day(off)))
      if (l.startsWith('mma/')) reqs.push(this.board(l))
    }
    const results = await Promise.allSettled(reqs)
    const all = new Map<string, Game>()
    let error: string | null = null
    for (const r of results) {
      if (r.status === 'fulfilled') for (const g of r.value) all.set(g.id, g)
      else error = (r.reason as Error)?.message ?? String(r.reason)
    }
    const startOfDay = (t: number) => {
      const d = local(t)
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + tz * 60_000
    }
    const today0 = startOfDay(now), tomorrow0 = startOfDay(today0 + 36 * HOUR)
    const yesterday: Game[] = [], today: Game[] = [], later: Game[] = []
    for (const g of all.values()) {
      if (g.state === 'in') today.push(g)
      else if (g.start < today0) yesterday.push(g)
      else if (g.start < tomorrow0) today.push(g)
      else later.push(g)
    }
    const byStart = (a: Game, b: Game) => a.start - b.start
    yesterday.sort(byStart); today.sort(byStart); later.sort(byStart)
    const games = [...today, ...later]
    const lists = this.app.v('channels', 'epg', 'pins', 'chanPrefs:' + viewer.id)
      + '|' + this.guideRead() + '|' + this.queries.catalog.enabledIds().join()
    const key = lists
      + '|'
      + games.map((g) => g.id + g.state).join(',')
      + '|'
      + [viewer.kids, viewer.prefs.hideAdult, Math.floor(now / (5 * 60_000))].join()
    let m = this.matched.get(viewer.id)
    if (!m || m.key !== key) {
      const found = this.candidates(viewer).then((all) => unhurried(matchingGames({ games, ...all, now })))
      m = { key, found }
      this.matched.set(viewer.id, m)
      found.catch(() => { if (this.matched.get(viewer.id)?.found === found) this.matched.delete(viewer.id) })
    }
    const { options, progGame } = await m.found
    // (one of these that can't be read is only missed: today's games are what the page is for)
    const before = (await Promise.allSettled(leagues.flatMap((l) =>
      Array.from({ length: REPLAY_DAYS - 1 }, (_, i) => this.board(l, day(-2 - i), 12 * HOUR)))))
      .flatMap((r) => r.status === 'fulfilled' ? r.value : []).filter((g) => !all.has(g.id))
    const sporty = await this.sportyProgrammes(now)
    const replays = this.findReplays(viewer, [...before, ...yesterday, ...games], sporty, lists, now)
    const reruns = await this.findReruns(viewer, leagues, day, [...yesterday, ...games], progGame, sporty, lists, now)
    const older = [...new Map([...before, ...reruns.old].map((g) => [g.id, g])).values()]
      .filter((g) => !all.has(g.id) && (replays.has(g.id) || reruns.options.has(g.id)))
      .sort((a, b) => b.start - a.start)
    const replayed = new Map([...this.replays.get(viewer.id)?.shown ?? [], ...reruns.found])
    // What the where-to-watch part was made from: the same again, and it is the same (a replay leaves when its
    // archive no longer reaches back to it, so how many there are of each is part of it)
    const tag = createHash('sha1')
      .update([viewer.id, key, ...[...replays].map(([id, list]) => id + ':' + list.length),
        ...[...reruns.options].flatMap(([id, list]) =>
          [id, ...list.map((o) => o.channel.id + o.programme!.start + o.live)])].join('|'))
      .digest('hex').slice(0, 16)
    const scores = {
      games: today, tomorrow: later, yesterday, older, tag, updated: now, error: all.size ? null : error,
    }
    const watch = new Map([...options, ...replays])
    for (const [id, list] of reruns.options) {
      watch.set(id, [...(watch.get(id) ?? []).filter((o) => o.replay), ...list])
    }
    // (once a game is over its channels show something else, unless its programme is still on)
    for (const g of [...yesterday, ...games]) {
      const list = g.state === 'post' && watch.get(g.id)
      if (!list) continue
      const left = afterGame(g, list, now)
      if (left.length) watch.set(g.id, left); else watch.delete(g.id)
    }
    if (have === tag) return scores
    return {
      ...scores,
      ...packOptions(watch),
      progGame: [...progGame],
      replayed: [...replayed],
    }
  }
}

/**
 * Takes it a step at a time, and lets everything else that waits go first after each: with thousands of channels
 * the matching is a good part of a second, in which no channel that is being watched got anything.
 */
async function unhurried<T> (steps: Generator<unknown, T>): Promise<T> {
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
    await soon()
  }
}
