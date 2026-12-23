// One game's details from ESPN's public game summary: the score by period, who scored, the teams'
// numbers side by side and each player's line. A summary is about half a megabyte; this keeps the
// few kilobytes worth showing, so a TV is never handed the rest.

import type { JsonFetcher } from '../import/xtream'
import { leagueById, sportsApiBase, type League } from './espn'

export type Side = 'home' | 'away'

export interface GameStats {
  /** The column headings of the score by period ("1", "2", "3", "OT"), and each team's row */
  periods: string[]
  lines: Record<Side, string[]>
  /** Goals, touchdowns, runs: in the order they happened. None for basketball, which has too many. */
  scoring: Scored[]
  /** The best player of each team in a few things, where there is no list of who scored */
  leaders: Leader[]
  /** Numbers both teams have, in a sensible order for the sport */
  compare: Compared[]
  /** Each team's players, in a table or two (skaters and goalies, batters and pitchers) */
  players: Record<Side, PlayerTable[]>
}

export interface Scored {
  side?: Side
  /** "1st · 2:22", "Bot 4th", "67'" */
  when: string
  text: string
  /** The score after it, away first, as the cards show it */
  away?: number
  home?: number
  /** A sending off, in football as the rest of the world plays it */
  card?: boolean
}

export interface Leader { label: string, away?: string, home?: string }
/** `fewer`: the lower number is the better one (turnovers, penalties) */
export interface Compared { label: string, away: string, home: string, fewer?: boolean }
export interface PlayerTable { title: string, cols: string[], rows: { name: string, pos?: string, stats: string[] }[] }

/** A team number to show: one or more of ESPN's names (joined by "/") and what to call it */
interface Pick { names: string[], label: string, pct?: boolean, fewer?: boolean }
const pick = (names: string | string[], label: string, pct?: boolean): Pick => ({
  names: ([] as string[]).concat(names),
  label,
  pct,
})
const fewer = (names: string | string[], label: string): Pick => ({ ...pick(names, label), fewer: true })

const COMPARE: Record<string, Pick[]> = {
  hockey: [
    pick('shotsTotal', 'Shots'),
    pick(['powerPlayGoals', 'powerPlayOpportunities'], 'Power play'),
    pick('faceoffPercent', 'Faceoffs won', true),
    pick('hits', 'Hits'),
    pick('blockedShots', 'Blocked shots'),
    pick('takeaways', 'Takeaways'),
    fewer('giveaways', 'Giveaways'),
    fewer('penaltyMinutes', 'Penalty minutes'),
  ],
  basketball: [
    pick('fieldGoalsMade-fieldGoalsAttempted', 'Field goals'),
    pick('fieldGoalPct', 'Field goal %', true),
    pick('threePointFieldGoalsMade-threePointFieldGoalsAttempted', 'Three pointers'),
    pick('freeThrowsMade-freeThrowsAttempted', 'Free throws'),
    pick('totalRebounds', 'Rebounds'),
    pick('assists', 'Assists'),
    pick('steals', 'Steals'),
    pick('blocks', 'Blocks'),
    fewer('totalTurnovers', 'Turnovers'),
    pick('pointsInPaint', 'Points in the paint'),
    pick('largestLead', 'Largest lead'),
  ],
  football: [
    pick('totalYards', 'Total yards'),
    pick('netPassingYards', 'Passing yards'),
    pick('rushingYards', 'Rushing yards'),
    pick('firstDowns', 'First downs'),
    pick('thirdDownEff', 'Third downs'),
    pick('redZoneAttempts', 'Red zone'),
    fewer('turnovers', 'Turnovers'),
    fewer('sacksYardsLost', 'Sacked (yards)'),
    fewer('totalPenaltiesYards', 'Penalties (yards)'),
    pick('possessionTime', 'Time of possession'),
  ],
  soccer: [
    pick('possessionPct', 'Possession', true),
    pick('totalShots', 'Shots'),
    pick('shotsOnTarget', 'On target'),
    pick('wonCorners', 'Corners'),
    pick('saves', 'Saves'),
    fewer('foulsCommitted', 'Fouls'),
    fewer('offsides', 'Offsides'),
    fewer('yellowCards', 'Yellow cards'),
    fewer('redCards', 'Red cards'),
  ],
}

/** A table of players: which of ESPN's groups, and which of its columns under what heading */
interface TableSpec { groups: string[], title: string, cols: [string, string][] }
const TABLES: Record<string, TableSpec[]> = {
  hockey: [
    // (ESPN's "S" is shots; its "SOG" is shootout goals)
    {
      groups: ['forwards', 'defenses', 'skaters'],
      title: 'Skaters',
      cols: [['G', 'G'], ['A', 'A'], ['S', 'Shots'], ['+/-', '+/-'], ['HT', 'Hits'], ['TOI', 'Time']],
    },
    {
      groups: ['goalies'],
      title: 'Goalies',
      cols: [['SA', 'Shots'], ['SV', 'Saves'], ['SV%', 'Save %'], ['TOI', 'Time']],
    },
  ],
  basketball: [
    {
      groups: ['*'],
      title: 'Players',
      cols: [
        ['MIN', 'Min'],
        ['PTS', 'Pts'],
        ['REB', 'Reb'],
        ['AST', 'Ast'],
        ['FG', 'FG'],
        ['3PT', '3PT'],
        ['STL', 'Stl'],
        ['BLK', 'Blk'],
      ],
    },
  ],
  football: [
    { groups: ['passing'], title: 'Passing', cols: [['C/ATT', 'Comp'], ['YDS', 'Yds'], ['TD', 'TD'], ['INT', 'Int']] },
    { groups: ['rushing'], title: 'Rushing', cols: [['CAR', 'Car'], ['YDS', 'Yds'], ['TD', 'TD'], ['LONG', 'Long']] },
    {
      groups: ['receiving'],
      title: 'Receiving',
      cols: [['REC', 'Rec'], ['YDS', 'Yds'], ['TD', 'TD'], ['LONG', 'Long']],
    },
    { groups: ['defensive'], title: 'Defence', cols: [['TOT', 'Tackles'], ['SACKS', 'Sacks'], ['TFL', 'For loss']] },
  ],
  baseball: [
    {
      groups: ['batting'],
      title: 'Batting',
      cols: [['H-AB', 'H-AB'], ['R', 'R'], ['RBI', 'RBI'], ['HR', 'HR'], ['BB', 'BB'], ['K', 'K']],
    },
    {
      groups: ['pitching'],
      title: 'Pitching',
      cols: [['IP', 'IP'], ['H', 'H'], ['ER', 'ER'], ['BB', 'BB'], ['K', 'K'], ['PC-ST', 'Pitches']],
    },
  ],
  // From the line-ups (a summary's "rosters"), not the box score
  soccer: [
    {
      groups: ['*'],
      title: 'Players',
      cols: [
        ['G', 'Goals'],
        ['A', 'Assists'],
        ['SHOT', 'Shots'],
        ['SOG', 'On target'],
        ['YC', 'Yellow'],
        ['RC', 'Red'],
      ],
    },
  ],
}

const str = (v: unknown) => typeof v === 'string' ? v : typeof v === 'number' ? String(v) : ''
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : undefined
const ordinal = (n: number) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')
const list = (v: unknown): any[] => Array.isArray(v) ? v : []

/** What a period is called in the heading of the score by period */
function periodName (sport: string, n: number) {
  if (sport === 'baseball') return String(n)
  if (sport === 'soccer') return n === 1 ? '1st' : n === 2 ? '2nd' : n === 5 ? 'Pens' : 'ET'
  const regulation = sport === 'hockey' ? 3 : 4
  if (n <= regulation) return String(n)
  if (sport === 'hockey' && n === 5) return 'SO'
  const ot = n - regulation
  return ot === 1 ? 'OT' : ot + 'OT'
}

/** When a scoring play happened, in the sport's own words */
function whenOf (sport: string, p: any) {
  const n = num(p?.period?.number) ?? 0
  const clock = str(p?.clock?.displayValue)
  if (sport === 'soccer') return clock
  if (sport === 'baseball') {
    const half = /^bot/i.test(str(p?.period?.type)) ? 'Bot' : 'Top'
    return n ? `${half} ${ordinal(n)}` : ''
  }
  const period = sport === 'football'
    ? (n <= 4 ? 'Q' + n : periodName(sport, n))
    : (n <= 3 || sport !== 'hockey' ? ordinal(n) : periodName(sport, n))
  return [n ? period : '', clock].filter(Boolean).join(' · ')
}

/** Reads a game summary (`/apis/site/v2/sports/<league>/summary?event=<id>`) */
function parseSummary (json: any, league: League): GameStats {
  const sport = league.sport
  const comp = json?.header?.competitions?.[0]
  const sides = list(comp?.competitors)
  const sideOf = (teamId: unknown): Side | undefined => {
    const c = sides.find((x) => str(x?.team?.id) === str(teamId) && str(teamId) !== '')
    return c?.homeAway === 'home' ? 'home' : c?.homeAway === 'away' ? 'away' : undefined
  }
  const competitor = (s: Side) => sides.find((x) => x?.homeAway === s)

  // The score by period (an inning not played, the last home half, is left empty)
  const rawLines = { home: list(competitor('home')?.linescores), away: list(competitor('away')?.linescores) }
  const count = Math.max(rawLines.home.length, rawLines.away.length)
  const periods = Array.from({ length: count }, (_, i) => periodName(sport, i + 1))
  const lineOf = (s: Side) => periods.map((_, i) => str(rawLines[s][i]?.displayValue ?? rawLines[s][i]?.value))

  // Who scored
  let plays: any[] = []
  if (Array.isArray(json?.scoringPlays) && json.scoringPlays.length) plays = json.scoringPlays
  else if (sport === 'soccer') {
    plays = list(json?.keyEvents).filter((e) => e?.scoringPlay || /red-card/.test(str(e?.type?.type)))
  } else if (sport !== 'basketball') plays = list(json?.plays).filter((p) => p?.scoringPlay)
  const scoring: Scored[] = plays.slice(0, 60).map((p) => ({
    side: sideOf(p?.team?.id),
    when: whenOf(sport, p),
    text: (sport === 'soccer' ? str(p?.shortText) || str(p?.text) : str(p?.text)).trim(),
    away: p?.scoringPlay === false ? undefined : num(p?.awayScore),
    home: p?.scoringPlay === false ? undefined : num(p?.homeScore),
    card: /red-card/.test(str(p?.type?.type)) || undefined,
  })).filter((s) => s.text)
  // A soccer summary's goals carry no score: count them (it names the side a goal counts for)
  if (sport === 'soccer') {
    const so = { home: 0, away: 0 }
    for (const s of scoring) {
      if (!s.card && s.side) {
        so[s.side]++
        s.home = so.home
        s.away = so.away
      }
    }
  }

  // The best of each team, where nobody's goals are listed (basketball)
  const leaders: Leader[] = []
  if (!scoring.length) {
    const byLabel = new Map<string, Leader>()
    for (const t of list(json?.leaders)) {
      const s = sideOf(t?.team?.id)
      if (!s) continue
      for (const cat of list(t?.leaders).slice(0, 4)) {
        const top = list(cat?.leaders)[0]
        const who = str(top?.athlete?.shortName) || str(top?.athlete?.displayName)
        if (!who) continue
        const label = str(cat?.displayName) || str(cat?.name)
        if (!byLabel.has(label)) byLabel.set(label, { label })
        byLabel.get(label)![s] = `${who} · ${str(top?.displayValue)}`
      }
    }
    leaders.push(...byLabel.values())
  }

  // The teams' numbers
  const teamStats = { home: new Map<string, string>(), away: new Map<string, string>() }
  for (const t of list(json?.boxscore?.teams)) {
    const s: Side | undefined = t?.homeAway === 'home' || t?.homeAway === 'away' ? t.homeAway : sideOf(t?.team?.id)
    if (!s) continue
    for (const st of list(t?.statistics)) if (st?.name) teamStats[s].set(str(st.name), str(st.displayValue))
  }
  const value = (s: Side, p: Pick) => {
    const parts = p.names.map((n) => teamStats[s].get(n))
    if (parts.some((x) => x === undefined || x === '')) return undefined
    let v = parts.join('/')
    // Soccer gives some shares as 0.6 for 60%
    if (p.pct) {
      const n = Number(v)
      v = (Number.isFinite(n) && n > 0 && n <= 1 && sport === 'soccer' && !/possession/i.test(p.label)
        ? Math.round(n * 100)
        : v)
        + '%'
    }
    return v
  }
  const compare: Compared[] = []
  for (const p of COMPARE[sport] ?? []) {
    const away = value('away', p), home = value('home', p)
    if (away !== undefined && home !== undefined) {
      compare.push(p.fewer ? { label: p.label, away, home, fewer: true } : { label: p.label, away, home })
    }
  }
  // Baseball has no team numbers of its own: hits and errors are on the scoreboard line
  if (sport === 'baseball') {
    for (const [key, label] of [['hits', 'Hits'], ['errors', 'Errors']] as const) {
      const away = str(competitor('away')?.[key]), home = str(competitor('home')?.[key])
      if (away && home) compare.push(label === 'Errors' ? { label, away, home, fewer: true } : { label, away, home })
    }
  }

  return {
    periods,
    lines: { home: lineOf('home'), away: lineOf('away') },
    scoring,
    leaders,
    compare,
    players: playersOf(json, sport, sideOf),
  }
}

function playersOf (json: any, sport: string, sideOf: (id: unknown) => Side | undefined): Record<Side, PlayerTable[]> {
  const out: Record<Side, PlayerTable[]> = { home: [], away: [] }
  const specs = TABLES[sport] ?? []
  if (sport === 'soccer') {
    for (const r of list(json?.rosters)) {
      const s: Side | undefined = r?.homeAway === 'home' || r?.homeAway === 'away' ? r.homeAway : sideOf(r?.team?.id)
      const spec = specs[0]
      if (!s || !spec) continue
      // Only who played: the starters and anyone who came on
      const rows = list(r?.roster).filter((p) => p?.starter || p?.subbedIn).map((p) => {
        const stats = new Map(list(p?.stats).map((x) => [str(x?.abbreviation), str(x?.displayValue)]))
        return {
          name: str(p?.athlete?.shortName) || str(p?.athlete?.displayName),
          pos: str(p?.position?.abbreviation) || undefined,
          stats: spec.cols.map(([k]) => stats.get(k) ?? ''),
        }
      }).filter((p) => p.name)
      if (rows.length) out[s].push({ title: spec.title, cols: spec.cols.map(([, h]) => h), rows })
    }
    return out
  }
  for (const t of list(json?.boxscore?.players)) {
    const s = sideOf(t?.team?.id)
    if (!s) continue
    const groups = list(t?.statistics)
    for (const spec of specs) {
      // (named by "name" in most sports, by "type" in baseball)
      const matching = spec.groups[0] === '*'
        ? groups.slice(0, 1)
        : groups.filter((g) => spec.groups.includes(str(g?.name) || str(g?.type)))
      const rows: PlayerTable['rows'] = []
      for (const g of matching) {
        const labels = list(g?.labels).map(str)
        const at = spec.cols.map(([k]) => labels.indexOf(k))
        for (const a of list(g?.athletes)) {
          const stats = list(a?.stats).map(str)
          if (a?.didNotPlay || !stats.length) continue
          const name = str(a?.athlete?.shortName) || str(a?.athlete?.displayName)
          if (name) {
            rows.push({
              name,
              pos: str(a?.athlete?.position?.abbreviation) || undefined,
              stats: at.map((i) => i < 0 ? '' : stats[i] ?? ''),
            })
          }
        }
      }
      if (rows.length) out[s].push({ title: spec.title, cols: spec.cols.map(([, h]) => h), rows })
    }
  }
  return out
}

/** `gameId` is a scoreboard game's id: "<league>:<event>" */
export async function fetchGameStats (gameId: string, getJson: JsonFetcher): Promise<GameStats | null> {
  const at = gameId.lastIndexOf(':')
  const league = leagueById(gameId.slice(0, at))
  const event = gameId.slice(at + 1)
  // Fight cards have no box score; and only a plain event number goes into the address
  if (!league || league.sport === 'mma' || !/^\d{1,15}$/.test(event)) return null
  const json = await getJson<any>(`${sportsApiBase()}/apis/site/v2/sports/${league.id}/summary?event=${event}`)
  return parseSummary(json, league)
}
