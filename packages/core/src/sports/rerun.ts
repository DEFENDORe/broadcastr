// Old games shown again on ordinary television: a programme that names two teams while they aren't playing. Which of
// their games it is, a guide rarely says: a date in the title, or else the last one they played.

import type { Channel, Programme } from '../types'
import { HOUR } from '../lib/util'
import { abbrPair, has, norm, otherLeague, teamHit, teamNames, type WatchOption } from './match'
import { leagueById, type Game } from './espn'

const MINUTE = 60_000
const DAY = 24 * HOUR
/** How many days back games are looked for */
export const RERUN_DAYS = 7
/** A game shown again within this time of its end is that game, also when the same two met the day before as well */
const JUST_PLAYED = 36 * HOUR

/** Between two teams, in a title */
const PAIR = /\b(vs?\.?|at)\b|@|\s[-–]\s/i
/** About a game, or one from long ago */
const TALK = /\b(pre ?game|post ?game|recap|preview|magazine|highlights?|classics?|greatest|countdown|tonight|press conference)\b/i
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MONTH = `(${MONTHS.join('|')})[a-z]*\\.?`

/** The days a text names, as "12-20" (month and day); none: undefined */
function daysNamed (text: string): string[] | undefined {
  const out: string[] = []
  const add = (month: number, day: number) => {
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) out.push(`${month}-${day}`)
  }
  const month = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1
  for (const m of text.matchAll(/\b\d{4}-(\d{1,2})-(\d{1,2})\b/g)) add(Number(m[1]), Number(m[2]))
  for (const m of text.matchAll(new RegExp(`\\b${MONTH} (\\d{1,2})(st|nd|rd|th)?\\b`, 'gi'))) add(month(m[1]), Number(m[2]))
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})(st|nd|rd|th)? ${MONTH}\\b`, 'gi'))) add(month(m[3]), Number(m[1]))
  // (12/20 in America, 20/12 elsewhere: both, as only one of them will be a day they played)
  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})(\/\d{2,4})?\b/g)) {
    add(Number(m[1]), Number(m[2]))
    add(Number(m[2]), Number(m[1]))
  }
  return out.length ? out : undefined
}

/** Could it be a game shown again? Looked at before any scoreboard is asked for. */
export const maybeRerun = (p: Programme) =>
  !p.isNew && p.stop - p.start >= 25 * MINUTE && !TALK.test(p.title)
  && (PAIR.test(`${p.title} ${p.sub ?? ''}`) || /\bufc \d{3}\b/i.test(p.title))

/** Does the programme name this league, or its sport, or at least no other league? */
export const mayBeIn = (p: Programme, league: string) => {
  const l = leagueById(league)
  const text = norm(`${p.title} ${p.sub ?? ''} ${p.desc ?? ''}`)
  return !!l && l.words.some((w) => has(text, w))
}

interface Input {
  /** Of the last days, whatever became of them */
  games: Game[]
  programmes: Programme[]
  /** What was found to be a game already (`matchGames`) */
  known: Map<string, string>
}

/** `${epgKey}|${start}` → the game that is shown again there. A step at a time, like the matching of new games. */
export function* findingReruns ({ games, programmes, known }: Input): Generator<undefined, Map<string, string>> {
  const out = new Map<string, string>()
  const over = games
    .filter((g) => g.state === 'post' && !/postpone|cancel|suspend/i.test(g.detail))
    .sort((a, b) => b.start - a.start)
    .map((g) => ({
      g,
      home: teamNames(g.home), away: teamNames(g.away), abbrs: g.fights ? undefined : abbrPair(g),
      card: g.fights ? /ufc (\d{3})/i.exec(g.title ?? '')?.[1] : undefined,
      day: new Date(g.start),
    }))
  let n = 0
  for (const p of programmes) {
    if (known.has(`${p.epgKey}|${p.start}`) || !maybeRerun(p)) continue
    if (++n % 50 === 0) yield
    const said = `${p.title} ${p.sub ?? ''}`
    const title = norm(said)
    const lower = said.toLowerCase()
    const found = over.filter(({ g, home, away, abbrs, card }) => {
      // (it has to be over by then: before that it is the game itself, or something about it)
      if (p.start < g.start + (g.fights ? 5 : 1.75) * HOUR || p.start > g.start + (RERUN_DAYS + 2) * DAY) return false
      if (g.fights) return !!card && has(title, 'ufc ' + card)
      if (otherLeague(title, leagueById(g.league))) return false
      return (teamHit(title, home) && teamHit(title, away)) || !!abbrs?.(lower)
    })
    if (!found.length) continue
    const days = daysNamed(`${said} ${p.desc ?? ''}`)
    // (a game's day is where it was played: in the evening in America it is the next day already in UTC)
    const on = (d: Date) => [0, -12].map((h) => new Date(d.getTime() + h * HOUR))
      .map((x) => `${x.getUTCMonth() + 1}-${x.getUTCDate()}`)
    const dated = days && found.filter((f) => on(f.day).some((d) => days.includes(d)))
    // A date in a description may be about anything; one in the title is the game's
    if (daysNamed(said) && !dated?.length) continue
    const game = dated?.length === 1 ? dated[0].g
      : found.length === 1 || p.start - found[0].g.start < JUST_PLAYED ? found[0].g
      : undefined
    if (game) out.set(`${p.epgKey}|${p.start}`, game.id)
  }
  return out
}

/** Where a game is shown again, now or later: each channel once, with the first time */
export function rerunOptions (
  reruns: Map<string, string>, programmes: Programme[], byEpgKey: Map<string, Channel[]>, now: number
): Map<string, WatchOption[]> {
  const out = new Map<string, WatchOption[]>()
  const seen = new Set<string>()
  for (const p of [...programmes].sort((a, b) => a.start - b.start)) {
    const game = reruns.get(`${p.epgKey}|${p.start}`)
    if (!game || p.stop <= now) continue
    for (const channel of byEpgKey.get(p.epgKey) ?? []) {
      const key = `${game}|${channel.id}`
      if (seen.has(key)) continue
      seen.add(key)
      const list = out.get(game) ?? []
      list.push({ channel, kind: 'guide', programme: p, live: p.start <= now, rerun: true })
      out.set(game, list)
    }
  }
  return out
}
