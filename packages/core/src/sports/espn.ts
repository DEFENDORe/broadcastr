// Live scores from ESPN's public scoreboard JSON (no key needed). Only the league name is sent.

import type { JsonFetcher } from '../import/xtream'

export interface League { id: string, name: string, short: string, sport: string, words: string[] }

export const LEAGUES: League[] = [
  { id: 'hockey/nhl', name: 'NHL', short: 'NHL', sport: 'hockey', words: ['nhl', 'hockey'] },
  { id: 'football/nfl', name: 'NFL', short: 'NFL', sport: 'football', words: ['nfl', 'football'] },
  { id: 'basketball/nba', name: 'NBA', short: 'NBA', sport: 'basketball', words: ['nba', 'basketball'] },
  { id: 'baseball/mlb', name: 'MLB', short: 'MLB', sport: 'baseball', words: ['mlb', 'baseball'] },
  { id: 'soccer/usa.1', name: 'MLS', short: 'MLS', sport: 'soccer', words: ['mls', 'soccer'] },
  {
    id: 'soccer/eng.1',
    name: 'Premier League',
    short: 'EPL',
    sport: 'soccer',
    words: ['premier league', 'epl', 'soccer', 'football'],
  },
  {
    id: 'soccer/uefa.champions',
    name: 'Champions League',
    short: 'UCL',
    sport: 'soccer',
    words: ['champions league', 'ucl', 'soccer'],
  },
  { id: 'soccer/esp.1', name: 'LaLiga', short: 'LaLiga', sport: 'soccer', words: ['laliga', 'la liga', 'soccer'] },
  {
    id: 'football/college-football',
    name: 'College Football',
    short: 'NCAAF',
    sport: 'football',
    words: ['ncaa', 'college football', 'ncaaf'],
  },
  {
    id: 'basketball/mens-college-basketball',
    name: 'College Basketball',
    short: 'NCAAB',
    sport: 'basketball',
    words: ['ncaa', 'college basketball', 'ncaab'],
  },
  { id: 'basketball/wnba', name: 'WNBA', short: 'WNBA', sport: 'basketball', words: ['wnba'] },
  { id: 'mma/ufc', name: 'UFC', short: 'UFC', sport: 'mma', words: ['ufc', 'mma'] },
]
export const leagueById = (id: string) => LEAGUES.find((l) => l.id === id)

export interface Team {
  id: string
  name: string // "Toronto Maple Leafs"
  short: string // "Maple Leafs"
  nickname: string // "Maple Leafs"
  location: string // "Toronto"
  abbr: string // "TOR"
  logo?: string
  color?: string
  score?: string
  record?: string
  winner?: boolean
}

export interface Game {
  id: string
  league: string
  leagueName: string
  start: number
  state: 'pre' | 'in' | 'post'
  /** e.g. "12:34 - 2nd", "Final/OT", "7:00 PM ET" */
  detail: string
  home: Team
  away: Team
  broadcasts: string[]
  venue?: string
  /** MMA/boxing: the card's name ("UFC 310: Pantoja vs. Asakura") and its bouts, main event first */
  title?: string
  fights?: Fight[]
}

export interface Fight {
  id: string
  a: Team
  b: Team
  start: number
  state: 'pre' | 'in' | 'post'
  detail: string
  weightClass?: string
}

let apiBase = 'https://site.api.espn.com'
export const setSportsApiBase = (b: string) => { apiBase = b.replace(/\/+$/, '') }
export const sportsApiBase = () => apiBase

/** (a day is given as its noon in UTC, which in New Zealand is the next day already) */
const ymd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, '')

function team (c: any): Team {
  const t = c?.team ?? {}
  return {
    id: String(t.id ?? ''),
    name: t.displayName || [t.location, t.name].filter(Boolean).join(' ') || t.shortDisplayName || '?',
    short: t.shortDisplayName || t.name || t.displayName || '?',
    nickname: t.name || t.shortDisplayName || '',
    location: t.location || '',
    abbr: t.abbreviation || '',
    logo: t.logo || t.logos?.[0]?.href,
    color: t.color ? '#' + t.color : undefined,
    score: c?.score !== undefined && c?.score !== null
      ? String(typeof c.score === 'object' ? c.score.displayValue ?? c.score.value : c.score)
      : undefined,
    record: c?.records?.[0]?.summary,
    winner: c?.winner,
  }
}

function fighter (c: any): Team {
  const a = c?.athlete ?? {}
  const name: string = a.displayName || a.fullName || [a.firstName, a.lastName].filter(Boolean).join(' ') || '?'
  const last: string = a.lastName || name.split(' ').slice(-1)[0]
  return {
    id: String(a.id ?? c?.id ?? ''),
    name,
    short: a.shortName || name,
    nickname: last,
    location: '',
    abbr: last,
    logo: a.flag?.href || a.headshot?.href,
    record: c?.records?.[0]?.summary ?? c?.record,
    winner: c?.winner === true,
  }
}

const stateOf = (st: any): Game['state'] => st?.state === 'in' ? 'in' : st?.state === 'post' ? 'post' : 'pre'

/** Fight cards: one ESPN "event" per card, one "competition" per bout. */
function parseFightCard (ev: any, league: League): Game | undefined {
  const bouts: Fight[] = []
  for (const comp of ev.competitions ?? []) {
    const cs = comp.competitors ?? []
    if (cs.length < 2) continue
    const st = comp.status?.type ?? {}
    bouts.push({
      id: String(comp.id ?? bouts.length),
      a: fighter(cs.find((c: any) => c.order === 1) ?? cs[0]),
      b: fighter(cs.find((c: any) => c.order === 2) ?? cs[1]),
      start: Date.parse(comp.date || comp.startDate || ev.date),
      state: stateOf(st),
      detail: st.shortDetail || st.detail || '',
      weightClass: comp.type?.text || comp.type?.abbreviation || comp.note,
    })
  }
  if (!bouts.length) return undefined
  // ESPN lists bouts in running order (early prelims first), so the main event is last
  const fights = [...bouts].reverse()
  const main = fights[0]
  const evState = stateOf(ev.status?.type)
  const state: Game['state'] = bouts.some((f) => f.state === 'in') ? 'in'
    : bouts.every((f) => f.state === 'post') ? 'post'
      : bouts.some((f) => f.state === 'post') ? 'in' : evState
  const current = bouts.find((f) => f.state === 'in')
  const done = bouts.filter((f) => f.state === 'post').length
  const broadcasts = new Set<string>()
  for (const comp of ev.competitions ?? []) {
    for (const b of comp.broadcasts ?? []) for (const n of b.names ?? []) broadcasts.add(n)
    for (const g of comp.geoBroadcasts ?? []) if (g.media?.shortName) broadcasts.add(g.media.shortName)
  }
  return {
    id: `${league.id}:${ev.id}`,
    league: league.id,
    leagueName: league.short,
    start: Math.min(...bouts.map((f) => f.start).filter(Number.isFinite), Date.parse(ev.date) || Infinity),
    state,
    detail: state === 'in' ? (current
      ? `Bout ${bouts.indexOf(current) + 1} of ${bouts.length}${current.detail ? ' · ' + current.detail : ''}`
      : `${done} of ${bouts.length} done`)
      : state === 'post' ? 'Final'
      : '',
    home: main.b,
    away: main.a,
    broadcasts: [...broadcasts],
    venue: ev.competitions?.[0]?.venue?.fullName,
    title: ev.name || ev.shortName || `${main.a.nickname} vs ${main.b.nickname}`,
    fights,
  }
}

function parseGame (ev: any, league: League): Game | undefined {
  const comp = ev.competitions?.[0]
  if (!comp) return undefined
  const cs = comp.competitors ?? []
  const home = cs.find((c: any) => c.homeAway === 'home') ?? cs[0]
  const away = cs.find((c: any) => c.homeAway === 'away') ?? cs[1]
  if (!home || !away) return undefined
  const st = ev.status?.type ?? comp.status?.type ?? {}
  const broadcasts = new Set<string>()
  for (const b of comp.broadcasts ?? []) for (const n of b.names ?? []) broadcasts.add(n)
  for (const g of comp.geoBroadcasts ?? []) if (g.media?.shortName) broadcasts.add(g.media.shortName)
  return {
    id: `${league.id}:${ev.id}`,
    league: league.id,
    leagueName: league.short,
    start: Date.parse(ev.date || comp.date),
    state: st.state === 'in' ? 'in' : st.state === 'post' ? 'post' : 'pre',
    detail: st.shortDetail || st.detail || st.description || '',
    home: team(home),
    away: team(away),
    broadcasts: [...broadcasts],
    venue: comp.venue?.fullName,
  }
}

/** One game that doesn't look like one, or has no time, is left out: the others of the day are not to go with it */
function parseScoreboard (json: any, league: League): Game[] {
  const read = league.sport === 'mma' ? parseFightCard : parseGame
  return (Array.isArray(json?.events) ? json.events : []).flatMap((ev: any) => {
    try {
      const game = read(ev, league)
      return game && Number.isFinite(game.start) ? [game] : []
    } catch { return [] }
  })
}

/**
 * Whose games a scoreboard is asked for, where it has only some of them otherwise: of a Saturday's 89 games of men's
 * college basketball it lists the 10 with a ranked team, and all of Division I as group 50. (College football's has
 * every game already: asked for its group 80, 117 of them became the 55 of the top division.)
 */
const ALL_OF: Record<string, string> = { 'basketball/mens-college-basketball': '50' }

export async function fetchScoreboard (leagueId: string, getJson: JsonFetcher, day?: Date): Promise<Game[]> {
  const league = leagueById(leagueId)
  if (!league) return []
  const asked = new URLSearchParams()
  if (day) asked.set('dates', ymd(day))
  if (ALL_OF[league.id]) asked.set('groups', ALL_OF[league.id])
  const url = `${apiBase}/apis/site/v2/sports/${league.id}/scoreboard${asked.size ? '?' + asked : ''}`
  const json = await getJson<any>(url)
  return parseScoreboard(json, league)
}
