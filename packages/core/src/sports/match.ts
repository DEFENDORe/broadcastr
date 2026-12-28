// Finds where you can watch each game: guide programmes, event channels, team channels, broadcasters.

import type { Channel, Programme } from '../types'
import { normalizeName } from '../lib/epgMatch'
import { tidyName } from '../lib/tidyName'
import { HOUR } from '../lib/util'
import { LEAGUES, leagueById, type Game, type League, type Team } from './espn'

export interface WatchOption {
  channel: Channel
  kind: 'guide' | 'event' | 'team' | 'network'
  programme?: Programme
  /** Airing now (guide) / event channel */
  live: boolean
  /** A game that is over, to be had from the provider's archive: what to ask for (replay.ts) */
  replay?: Replay
  /** A game that is over, shown again by this channel: its programme says when (rerun.ts) */
  rerun?: boolean
}

/** From when to when to ask an archive for, and where in it to begin */
export interface Replay { start: number, stop: number, from: number }

/**
 * Where a game that is over can still be watched: once it is, its channels show something else. What is left is the
 * archive, a showing again, and a channel whose programme of the game is still on.
 */
export const afterGame = (g: Pick<Game, 'start'>, options: WatchOption[], now: number) =>
  options.filter(({ replay, rerun, programme: p }) =>
    replay || rerun || (p && p.start <= g.start + HOUR && p.stop > now))

/** Lowercase, accents removed, punctuation → spaces, padded so we can test whole words with includes(). */
export function norm (s: string) {
  return ' ' + s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim() + ' '
}

export const has = (text: string, phrase: string) => phrase.length > 1 && text.includes(' ' + phrase + ' ')

/** Ways a team is written: " toronto maple leafs ", " maple leafs ", " leafs " (padded like the texts). */
export function teamNames (t: Team): string[] {
  const out = new Set<string>()
  for (const n of [t.name, t.short, t.nickname, t.location && t.nickname ? `${t.location} ${t.nickname}` : '']) {
    const k = norm(n || '').trim()
    if (k && k.length >= 4) out.add(k)
  }
  // "Leafs", "Jackets", "Knights": fine here because a match always needs BOTH teams (or a league + "team" word)
  const nick = norm(t.nickname || '').trim().split(' ')
  if (nick.length > 1 && nick[nick.length - 1].length >= 5) out.add(nick[nick.length - 1])
  return [...out].map((n) => ` ${n} `)
}

export const teamHit = (text: string, names: string[]) => names.some((n) => text.includes(n))
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/**
 * "TOR @ BOS", "TOR vs BOS", "TOR-BOS" in a text in small letters. (Made once for a game: it is tried on thousands
 * of names, nearly all of which have neither of the two in them, and that is seen sooner without the pattern.)
 */
export const abbrPair = ({ home, away }: Game) => {
  if (!home.abbr || !away.abbr) return undefined
  const a = home.abbr.toLowerCase(), b = away.abbr.toLowerCase()
  const A = literal(a), B = literal(b)
  const pair = new RegExp(`\\b(${A}\\s*(@|vs?\\.?|at|-|v)\\s*${B}|${B}\\s*(@|vs?\\.?|at|-|v)\\s*${A})\\b`)
  return (lower: string) => lower.includes(a) && lower.includes(b) && pair.test(lower)
}
/** Names another league and not this one: "NBA 03: TOR @ BOS" isn't the hockey game of those cities */
export const otherLeague = (text: string, league: League | undefined) =>
  !league?.words.some((w) => has(text, w)) && LEAGUES.some((l) => l !== league && has(text, l.short.toLowerCase()))

// Broadcaster names ESPN uses → how IPTV channel names usually spell them
const NETWORK_ALIASES: Record<string, string[]> = {
  sn: ['sportsnet'],
  sn1: ['sportsnet one', 'sportsnet 1'],
  snp: ['sportsnet pacific'],
  sno: ['sportsnet ontario'],
  sne: ['sportsnet east'],
  snw: ['sportsnet west'],
  tsn: ['tsn'],
  tsn1: ['tsn 1', 'tsn1'],
  tsn2: ['tsn 2', 'tsn2'],
  tsn3: ['tsn 3', 'tsn3'],
  tsn4: ['tsn 4', 'tsn4'],
  tsn5: ['tsn 5', 'tsn5'],
  tvas: ['tva sports'],
  tvas2: ['tva sports 2'],
  rds: ['rds'],
  rds2: ['rds 2', 'rds2'],
  sn360: ['sportsnet 360'],
  'sn now': ['sportsnet now'],
  citytv: ['citytv'],
  ctv: ['ctv'],
  'ctv2': ['ctv 2', 'ctv2'],
  global: ['global'],
  cbc: ['cbc'],
  espn: ['espn'],
  espn2: ['espn2', 'espn 2'],
  abc: ['abc'],
  nbc: ['nbc'],
  cbs: ['cbs'],
  fox: ['fox'],
  fs1: ['fs1', 'fox sports 1'],
  tnt: ['tnt'],
  tbs: ['tbs'],
  nhln: ['nhl network'],
  'nhl net': ['nhl network'],
  nfln: ['nfl network'],
  'nfl net': ['nfl network'],
  nbatv: ['nba tv'],
  'nba tv': ['nba tv'],
  mlbn: ['mlb network'],
  'mlb net': ['mlb network'],
  truTV: ['trutv'],
}

/** Channel names that look like a broadcaster ESPN might list (so they're considered even without sports words) */
const NETWORK_NAME = new RegExp(
  '\\b(' + [...new Set(Object.values(NETWORK_ALIASES).flat())].map(literal).join('|') + ')\\b',
  'i'
)

/** A channel's name as the matching reads it */
interface Named {
  c: Channel
  text: string
  /** The same without a country in front */
  name: string
  /** The name as it is, in small letters */
  lower: string
  /** For a channel without a guide: all of its name but country and quality ("US| ESPN HD" → "espn") */
  whole?: string
}
const named = (c: Channel): Named => {
  const text = norm(c.name)
  const bare = tidyName(c.name)
  return {
    c,
    text,
    name: norm(bare).replace(/^ (ca|us|usa|uk|en)\s/, ' '),
    lower: c.name.toLowerCase(),
    whole: c.epgKey ? undefined : normalizeName(bare.replace(/^\s*(ca|us|usa|uk|en)\s+/i, '')),
  }
}

/**
 * Finds a broadcaster's channels. With a guide, every channel whose name begins like it. Without
 * one, only the broadcaster itself ("US| FOX HD"): nothing tells what the others show, and a game on
 * FOX or ESPN would be offered on every local station and on hundreds of "ESPN+ 047" event channels.
 */
function broadcaster (b: string) {
  const aliases = NETWORK_ALIASES[b.toLowerCase()]
  const starts = (aliases ?? [norm(b).trim()]).map((a) => ` ${a} `)
  const whole = new Set((aliases ?? [b]).map(normalizeName))
  // "ESPN+" is not ESPN: it streams what the channel doesn't show, a dozen games at once
  const plus = b.endsWith('+') ? b.slice(0, -1).toLowerCase() : ''
  const hasPlus = (n: Named) => !plus || n.lower.includes(plus + '+') || n.lower.includes(plus + ' plus')
  // (how a name begins rules out nearly all of them, so that is looked at first)
  return (n: Named) =>
    starts.some((s) => n.name.startsWith(s)) && hasPlus(n) && (n.whole === undefined || whole.has(n.whole))
}

/**
 * How sure an option is, the surest first: live guide match, event channels, other guide matches,
 * team channels, networks. An event channel without a guide doesn't say which day it means, so
 * until the game is on, a guide that lists it goes first.
 */
export const tier = (o: WatchOption) =>
  o.kind === 'guide' ? (o.live ? 0 : 2)
    : o.kind === 'event' ? (o.live || o.channel.epgKey ? 1 : 3)
    : o.kind === 'team' ? 4
    : 5

/** How much of a game a programme shows (its first three hours: what comes later may be about it, but isn't it) */
export const shows = (g: Game, p: Programme | undefined) =>
  p ? Math.min(p.stop, g.start + 3 * HOUR) - Math.max(p.start, g.start) : 0

/** Does the guide say this was something else than the game: another sport, or two other teams? */
export function isSomethingElse (g: Game, p: Programme, games: Game[]) {
  const title = norm(`${p.title} ${p.sub ?? ''}`)
  const league = leagueById(g.league)
  return (!!league && !league.words.some((w) => has(title, w)))
    || games.some((o) =>
      o !== g && !o.fights && teamHit(title, teamNames(o.home)) && teamHit(title, teamNames(o.away)))
}

export interface MatchInput {
  games: Game[]
  /** Look only for these (the other games are there to tell them apart) */
  only?: Set<string>
  /** Sports-like programmes in a window around now (pre-filtered for speed) */
  programmes: Programme[]
  /** epgKey → channels using that guide entry */
  byEpgKey: Map<string, Channel[]>
  /** Channels whose names look like sports channels (pre-filtered) */
  channels: Channel[]
  now: number
}

export function matchGames (input: MatchInput) {
  const steps = matchingGames(input)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/** So many names are read between two stops: a few thousandths of a second */
const AT_A_TIME = 1000

/**
 * The same, a game at a time. With thousands of channels all of it takes a good part of a second, and a server
 * that is sending television meanwhile has to get round to that in between.
 */
export function* matchingGames ({ games, only, programmes, byEpgKey, channels, now }: MatchInput) {
  const options = new Map<string, WatchOption[]>()
  /** `${epgKey}|${start}` → game id (for score badges in the guide) */
  const progGame = new Map<string, string>()
  // (reading the names is a good part of the work: that too is done some at a time)
  const normProgs: { p: Programme, text: string, title: string }[] = []
  for (const p of programmes) {
    normProgs.push({ p, text: norm(`${p.title} ${p.sub ?? ''} ${p.desc ?? ''}`), title: norm(`${p.title} ${p.sub ?? ''}`) })
    if (normProgs.length % AT_A_TIME === 0) yield
  }
  const normChans: Named[] = []
  for (const c of channels) {
    normChans.push(named(c))
    if (normChans.length % AT_A_TIME === 0) yield
  }
  const teamChans = normChans.filter(({ c }) => /\bteams?\b/i.test(c.name))
  // Channels by the words in their names: a team is only looked for in the few names that have its last word
  const byWord = new Map<string, Named[]>()
  for (const n of normChans) {
    for (const word of new Set(n.text.trim().split(' '))) {
      const list = byWord.get(word)
      if (list) list.push(n)
      else byWord.set(word, [n])
    }
  }
  const naming = (team: string[]) => {
    const found = new Set<Named>()
    for (const name of team) {
      for (const n of byWord.get(name.slice(name.lastIndexOf(' ', name.length - 2) + 1, -1)) ?? []) {
        if (n.text.includes(name)) found.add(n)
      }
    }
    return found
  }
  // A broadcaster's channels, found once: the same few send most of the games
  const sending = new Map<string, Named[]>()
  const sentBy: SentBy = (b) => {
    let list = sending.get(b)
    if (!list) sending.set(b, list = normChans.filter(broadcaster(b)))
    return list
  }
  yield

  for (const g of games) {
    if (only && !only.has(g.id)) continue
    if (g.fights) { matchCard(g, normProgs, normChans, sentBy, byEpgKey, now, options, progGame); yield; continue }
    const league = leagueById(g.league)
    const hn = teamNames(g.home), an = teamNames(g.away), abbrs = abbrPair(g)
    const opts: WatchOption[] = []
    const seen = new Set<string>()
    const add = (o: WatchOption) => {
      if (!seen.has(o.channel.id)) { seen.add(o.channel.id); opts.push(o); return }
      // Once it is over, the programme that had the game, not the talk before it that comes first in the guide
      if (g.state !== 'post' || o.kind !== 'guide') return
      const had = opts.find((x) => x.channel.id === o.channel.id)!
      if (shows(g, o.programme) > shows(g, had.programme)) had.programme = o.programme
    }
    const from = g.start - 45 * 60_000
    const until = g.state === 'post' ? g.start + 4 * 3600_000 : Math.max(g.start + 4 * 3600_000, now + 60_000)

    // 1) Guide programmes naming both teams around game time
    for (const { p, text, title } of normProgs) {
      if (p.stop < from || p.start > until) continue
      const both = (teamHit(text, hn) && teamHit(text, an)) || abbrs?.(title)
      if (!both) continue
      progGame.set(`${p.epgKey}|${p.start}`, g.id)
      for (const ch of byEpgKey.get(p.epgKey) ?? []) {
        add({ channel: ch, kind: 'guide', programme: p, live: p.start <= now && p.stop > now })
      }
    }
    // 1b) Broadcasts that don't name the teams: "Live: NHL Hockey" with "From Scotiabank Arena in
    // Toronto". The title must name the league or sport, the programme must start at game time,
    // and the description must name the arena, or the home team's city when it's the only game
    // of that league there at that time.
    if (league) {
      const venue = norm(g.venue ?? '').trim()
      const city = norm(g.home.location ?? '').trim()
      const cityOnly = city.length >= 4
        && !games.some((o) =>
          o !== g
            && o.league === g.league
            && Math.abs(o.start - g.start) < 3 * 3600_000
            && norm(o.home.location ?? '').trim() === city)
      for (const { p, text, title } of normProgs) {
        if (p.start < g.start - 40 * 60_000 || p.start > g.start + 30 * 60_000 || p.stop <= g.start) continue
        if (progGame.has(`${p.epgKey}|${p.start}`)) continue
        if (!league.words.some((w) => has(title, w))) continue
        // Not a pre-game, highlights or a recap show
        if (/\b(pre ?game|post ?game|highlights?|recap|classic|replay|rewind|encore|magazine)\b/.test(title)) continue
        const venueHit = venue.length >= 6 && has(text, venue)
        const cityHit = cityOnly && (has(text, 'in ' + city) || has(text, 'at ' + city) || has(text, 'from ' + city))
        const oneTeam = teamHit(text, hn) || teamHit(text, an)
        if (!venueHit && !cityHit && !oneTeam) continue
        // One named team must not be a team from a different game at the same time
        if (
          !venueHit
          && !cityHit
          && games.some((o) =>
            o !== g
              && o.league === g.league
              && Math.abs(o.start - g.start) < 3 * 3600_000
              && (teamHit(text, teamNames(o.home)) || teamHit(text, teamNames(o.away))))
        ) {
          continue
        }
        progGame.set(`${p.epgKey}|${p.start}`, g.id)
        for (const ch of byEpgKey.get(p.epgKey) ?? []) {
          add({ channel: ch, kind: 'guide', programme: p, live: p.start <= now && p.stop > now })
        }
      }
    }
    // 2) Event channels: "NFL | 01 - Vikings at Patriots", "NBA on TSN: Celtics vs. Nets (2026-12-13 15:00)"
    const home = naming(hn), away = naming(an)
    for (const n of normChans) {
      const { c, text, lower } = n
      if (
        (home.has(n) && away.has(n))
        || (abbrs?.(lower) && (c.epgKey || !otherLeague(text, league)))
      ) {
        add({ channel: c, kind: 'event', live: g.state === 'in' })
      }
    }
    // 3) Team channels: "NHL TEAM| BOSTON BRUINS" (one team + league word)
    if (league) {
      for (const { c, text } of teamChans) {
        if (seen.has(c.id)) continue
        const leagueWord = league.words.some((w) => has(text, w))
        if (leagueWord && (teamHit(text, hn) || teamHit(text, an))) {
          add({ channel: c, kind: 'team', live: g.state === 'in' })
        }
      }
    }
    // 4) National broadcasters ESPN lists (best effort)
    for (const b of g.broadcasts) {
      for (const n of sentBy(b)) {
        if (!seen.has(n.c.id) && !/\b(replay|ppv|vip)\b/.test(n.name)) {
          add({ channel: n.c, kind: 'network', live: g.state === 'in' })
        }
      }
    }
    opts.sort((a, b) => tier(a) - tier(b))
    options.set(g.id, opts)
    yield
  }
  return { options, progGame }
}

type SentBy = (broadcaster: string) => Named[]

/** Fight cards: "UFC 310", "UFC Fight Night", main-event surnames; guide titles, PPV/event channels, broadcasters. */
function matchCard (g: Game, normProgs: {
  p: Programme
  text: string
  title: string
}[], normChans: Named[], sentBy: SentBy,
  byEpgKey: Map<string, Channel[]>, now: number, options: Map<string, WatchOption[]>, progGame: Map<string, string>) {
  const title = norm(g.title ?? '')
  const num = title.match(/ ufc (\d{3}) /)?.[1]
  const fightNight = has(title, 'fight night')
  const main = g.fights![0]
  const lastA = norm(main.a.nickname).trim(), lastB = norm(main.b.nickname).trim()
  const names = (text: string) => lastA.length > 2 && lastB.length > 2 && has(text, lastA) && has(text, lastB)
  // A card runs ~6 hours (early prelims to main event)
  const from = g.start - 60 * 60_000
  const until = Math.max(g.start + 7 * 3600_000, g.state === 'in' ? now + 60_000 : 0)
  const isCard = (text: string) =>
    has(text, 'ufc')
      && ((num ? has(text, 'ufc ' + num) : false)
        || names(text)
        || (fightNight && has(text, 'fight night') && names(text)))
  const opts: WatchOption[] = []
  const seen = new Set<string>()
  const add = (o: WatchOption) => { if (!seen.has(o.channel.id)) { seen.add(o.channel.id); opts.push(o) } }
  for (const { p, title: t } of normProgs) {
    if (p.stop < from || p.start > until) continue
    // Titles only: descriptions mention upcoming cards all week
    if (!isCard(t) && !(has(t, 'ufc') && names(t))) continue
    progGame.set(`${p.epgKey}|${p.start}`, g.id)
    for (const ch of byEpgKey.get(p.epgKey) ?? []) {
      add({ channel: ch, kind: 'guide', programme: p, live: p.start <= now && p.stop > now })
    }
  }
  for (const { c, text } of normChans) if (isCard(text)) add({ channel: c, kind: 'event', live: g.state === 'in' })
  for (const b of g.broadcasts) {
    if (/\+|ppv|pay.?per/i.test(b)) continue
    for (const n of sentBy(b)) {
      if (!seen.has(n.c.id) && !/\b(replay|vip)\b/.test(n.name)) {
        add({ channel: n.c, kind: 'network', live: g.state === 'in' })
      }
    }
  }
  opts.sort((a, b) => tier(a) - tier(b))
  options.set(g.id, opts)
}

/** Cheap pre-filter: could this text be about a sports event? */
const SPORTY =
  /\b(nhl|nfl|nba|mlb|mls|wnba|ncaa[fb]?|cfl|ufc|mma|hockey|football|basketball|baseball|soccer|premier league|champions league|la ?liga|sports?|espn|tsn|sportsnet|tva sports|dazn|vs\.?|team|ppv)\b|@|\bvs\b/i

/** Could this programme be a game? */
export const sportyProgramme = (title: string, sub?: string | null, genre?: string | null) =>
  genre === 'sports' || SPORTY.test(title) || (!!sub && SPORTY.test(sub))

/** Could this channel show a game, going by its name and group? (the same cheap pre-filter, for channels) */
export const sportyChannel = (c: Channel) =>
  SPORTY.test(c.name) || SPORTY.test(c.group) || NETWORK_NAME.test(c.name)
