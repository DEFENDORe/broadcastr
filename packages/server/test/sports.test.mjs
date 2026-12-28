// Unit tests for finding games in the guide (Sports).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'bcr-sports-'))
const load = (name, folder = 'sports') => {
  const outfile = join(dir, name + '.mjs')
  buildSync({
    entryPoints: [join(here, '..', '..', 'core', 'src', folder, name + '.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    logLevel: 'silent',
  })
  return import(pathToFileURL(outfile).href)
}
const { afterGame, matchGames, matchingGames } = await load('match')
const { replaysOf } = await load('replay')
const { laterStart } = await load('catchup', 'lib')
const { packOptions, unpackOptions } = await load('sent')
const { boardGoodFor } = await load('fresh')
const { fetchScoreboard } = await load('espn')

const H = 3600_000, t0 = Date.parse('2026-12-13T19:00:00-05:00')
const team = (name, nick, loc, abbr) => ({
  id: abbr,
  name,
  short: nick,
  nickname: nick,
  location: loc,
  abbr,
  logo: '',
  color: '',
})
const game = (id, home, away, venue, start = t0) => ({
  id,
  league: 'hockey/nhl',
  start,
  state: 'in',
  home,
  away,
  venue,
  broadcasts: [],
})
const TOR = team(
  'Toronto Maple Leafs',
  'Maple Leafs', 'Toronto', 'TOR'
), BOS = team('Boston Bruins', 'Bruins', 'Boston', 'BOS')
const NYR = team(
  'New York Rangers',
  'Rangers', 'New York', 'NYR'
), MTL = team('Montreal Canadiens', 'Canadiens', 'Montreal', 'MTL')
const games = [game('g1', TOR, BOS, 'Scotiabank Arena'), game('g2', NYR, MTL, 'Madison Square Garden')]
const P = (epgKey, title, desc, start = t0 - 5 * 60_000, stop = t0 + 3 * H) => ({ epgKey, title, desc, start, stop })
const ch = (id) => ({ id, name: id, epgKey: id })
const cases = [
  ['venue (the Sportsnet East case)', P('sne', 'Live: NHL Hockey', 'From Scotiabank Arena in Toronto.'), 'g1'],
  ['city only', P('a', 'NHL Hockey', 'Live coverage from Toronto.'), 'g1'],
  ['one team named', P('b', 'NHL Hockey', 'The Canadiens look to bounce back.'), 'g2'],
  ['pre-game show', P('c', 'NHL Pre-Game', 'From Scotiabank Arena in Toronto.'), undefined],
  ['wrong time', P('d', 'Live: NHL Hockey', 'From Scotiabank Arena in Toronto.', t0 + 3 * H, t0 + 6 * H), undefined],
  ['no league in title', P('e', 'Toronto Tonight', 'From Scotiabank Arena in Toronto.'), undefined],
  ['two teams from different games', P('f', 'NHL Hockey', 'Leafs and Rangers news.'), undefined],
  ['full names still work', P('g', 'NHL Hockey: Bruins at Maple Leafs', ''), 'g1'],
]

for (const [name, prog, want] of cases) {
  test(`sports guide match: ${name}`, () => {
    const byEpgKey = new Map([[prog.epgKey, [ch(prog.epgKey)]]])
    const { progGame } = matchGames({ games, programmes: [prog], byEpgKey, channels: [], now: t0 + 20 * 60_000 })
    assert.equal(progGame.get(`${prog.epgKey}|${prog.start}`), want)
  })
}

test('streams for a game: the surest first, channels without a guide after those that have one', () => {
  const prog = P('listed', 'NHL Hockey: Bruins at Maple Leafs', '')
  const channels = [
    { id: 'undated', name: 'NHL 01: Boston Bruins @ Toronto Maple Leafs' },
    { id: 'dated', name: 'NHL 02: Boston Bruins @ Toronto Maple Leafs', epgKey: 'event|dated' },
    { id: 'team', name: 'NHL TEAM| BOSTON BRUINS' },
    { id: 'local', name: 'US| RINK TV 5 REDHILL', epgKey: 'local' },
    { id: 'national', name: 'US| RINK TV HD' },
    { id: 'guess', name: 'US| RINK TV 6 ASHFORD' },
  ]
  const order = (state, now) => {
    const { options } = matchGames({
      games: [{ ...games[0], state, broadcasts: ['Rink TV'] }],
      programmes: [prog],
      byEpgKey: new Map([['listed', [ch('listed')]]]),
      channels,
      now,
    })
    return options.get('g1').map((o) => o.channel.id)
  }
  // Before the game an undated name may mean another day's; once it is on, it is as good as a dated one
  assert.deepEqual(order('pre', t0 - 2 * H), ['dated', 'listed', 'undated', 'team', 'local', 'national'])
  assert.deepEqual(order('in', t0 + H), ['listed', 'undated', 'dated', 'team', 'local', 'national'])
})

// ---- Games that are over, from the provider's archive
const MIN = 60_000
const over = { ...games[0], state: 'post', detail: 'Final/OT', broadcasts: ['Rink TV'] }
/** The channels a game that is over can be had on, 20 hours later: [id, from, stop] in minutes after its start */
const replays = ({ programmes = [], channels = [], game = over, others = [], now = t0 + 20 * H }) => {
  const byEpgKey = new Map()
  for (const c of channels) if (c.epgKey) byEpgKey.set(c.epgKey, [...(byEpgKey.get(c.epgKey) ?? []), c])
  const all = [game, ...others]
  const { options } = matchGames({ games: all, programmes, byEpgKey, channels, now })
  const guide = new Map()
  for (const p of programmes) guide.set(p.epgKey, [...(guide.get(p.epgKey) ?? []), p])
  return replaysOf(game, options.get(game.id), all, guide, now)
    .map(({ channel, replay }) => [channel.id, (replay.from - t0) / MIN, (replay.stop - t0) / MIN])
}
const title = 'NHL Hockey: Bruins at Maple Leafs'

test('a replay: on channels that showed the game and have an archive that goes back that far', () => {
  const has = (id, archiveDays) => ({ id, name: id, epgKey: 'a', archiveDays })
  const channels = [has('three', 3), has('none'), has('today', 0.5), { id: 'own', name: 'own', epgKey: 'a', catchup: { type: 'xc', days: 1 } }]
  assert.deepEqual(replays({ channels, programmes: [P('a', title, '')] }), [['three', -5, 210], ['own', -5, 210]])
})

test('a replay begins with the game and lasts until it must be over', () => {
  const channels = [{ id: 'c', name: 'c', epgKey: 'c', archiveDays: 3 }]
  const at = (programmes, more) => replays({ channels, programmes, ...more })
  const talk = P('c', 'Pregame: Bruins at Maple Leafs', '', t0 - 30 * MIN, t0)
  // Not with the talk before it, which names both teams too; and a channel with only the talk didn't show it
  assert.deepEqual(at([talk, P('c', title, '', t0, t0 + 2.5 * H)]), [['c', 0, 210]])
  assert.deepEqual(at([talk]), [])
  // In the middle of a long programme: where the game is, not where the programme begins
  assert.deepEqual(at([P('c', title, '', t0 - 2 * H, t0 + 5 * H)]), [['c', -10, 300]])
  // Only just over: no further than now
  assert.deepEqual(at([P('c', title, '', t0, t0 + 2.5 * H)], { now: t0 + 3 * H }), [['c', 0, 180]])
})

test('a replay without a guide: by the channel’s name, unless the two meet again', () => {
  const channels = [
    { id: 'event', name: 'NHL 01: Boston Bruins @ Toronto Maple Leafs', archiveDays: 2 },
    { id: 'dated', name: 'NHL 02: Boston Bruins @ Toronto Maple Leafs', epgKey: 'event|dated', archiveDays: 2 },
    { id: 'team', name: 'NHL TEAM| BOSTON BRUINS', archiveDays: 2 },
    { id: 'national', name: 'US| RINK TV HD', archiveDays: 2 },
  ]
  // (one with a day in its name is about another game, or its guide would have had this one)
  assert.deepEqual(replays({ channels }), [['event', -10, 210], ['team', -10, 210], ['national', -10, 210]])
  const again = { ...over, id: 'g3', home: BOS, away: TOR, start: t0 + 24 * H, state: 'pre' }
  assert.deepEqual(replays({ channels, others: [again] }).map(([id]) => id), ['team', 'national'])
  // Nothing to see of a game that wasn't played, or isn't over
  assert.deepEqual(replays({ channels, game: { ...over, detail: 'Postponed' } }), [])
  assert.deepEqual(replays({ channels, game: { ...over, state: 'in' } }), [])
})

test('a channel of the network that had the game, unless its guide says it showed something else', () => {
  const channels = [{ id: 'c', name: 'US| RINK TV HD', epgKey: 'c', archiveDays: 2 }]
  const other = { ...games[1], league: over.league, state: 'post', detail: 'Final' }
  const showed = (t, start, stop) =>
    replays({ channels, others: [other], programmes: t ? [P('c', t, '', start, stop)] : [] }).map(([id]) => id)
  assert.deepEqual(showed(), ['c'])
  assert.deepEqual(showed('NHL Hockey', t0 - H, t0 + 3 * H), ['c'])
  assert.deepEqual(showed('College Basketball'), [])
  assert.deepEqual(showed(`NHL: ${other.away.name} at ${other.home.name}`), [])
  // What ended as the game began says nothing about it
  assert.deepEqual(showed('College Basketball', t0 - 3 * H, t0 + 10 * MIN), ['c'])
})

test('an archive an hour shorter than it says: begun where it begins, if that is what is wrong', () => {
  const now = t0 + 20_000, days = (n) => ({ id: 'c', name: 'c', archiveDays: n })
  const ago = (ch, hours) => { const at = laterStart(ch, now - hours * H, now); return at && (now - at) / H }
  // "1 day": from 23 hours ago on, and two minutes to be sure
  const at = ago(days(1), 23.2)
  assert.ok(at < 23 - 2 / 60 && at > 23 - 4 / 60, String(at))
  assert.ok(ago(days(3), 71.5) < 71)
  // It should have had these: the beginning isn't what is missing
  assert.equal(ago(days(1), 22.9), undefined)
  assert.equal(ago(days(3), 23.2), undefined)
  assert.equal(ago({ id: 'n', name: 'n' }, 23.2), undefined)
  // What it begins at is never itself too early
  assert.equal(ago(days(1), at), undefined)
})

test('a game on ESPN+ is not on ESPN', () => {
  const on = (name, broadcasts) => {
    const c = { id: 'c', name }
    const g = { ...games[0], state: 'in', broadcasts }
    return matchGames({ games: [g], programmes: [], byEpgKey: new Map(), channels: [c], now: t0 }).options.get(g.id).length
  }
  assert.equal(on('US| ESPN HD', ['ESPN']), 1)
  for (const name of ['US| ESPN HD', 'US| ESPN 2 HD', 'US| ESPN NEWS HD']) assert.equal(on(name, ['ESPN+', 'Hulu']), 0)
  assert.equal(on('US| ESPN HD', ['ESPN+', 'ESPN']), 1)
  assert.equal(on('US| NESN+ HD', ['NESN+']), 1)
  assert.equal(on('US| NESN PLUS HD', ['NESN+']), 1)
})

test('what goes to a page has each channel once, and is the same there', () => {
  const one = { id: 'one', name: 'One' }, two = { id: 'two', name: 'Two' }
  const options = new Map([
    ['a', [{ channel: one, kind: 'guide', live: true, programme: { title: 'A game' } }, { channel: two, kind: 'team', live: false }]],
    ['b', [{ channel: one, kind: 'guide', live: false, replay: { start: 1, stop: 2, from: 1 } }]],
    ['c', []],
  ])
  const sent = JSON.parse(JSON.stringify(packOptions(options)))
  assert.deepEqual(sent.channels, [one, two])
  assert.deepEqual(unpackOptions(sent), options)
  assert.deepEqual(unpackOptions({}), new Map())
})

test('a game at a time comes to the same, with a stop after each', () => {
  const input = {
    games,
    programmes: [P('listed', 'NHL Hockey: Bruins at Maple Leafs', '')],
    byEpgKey: new Map([['listed', [ch('listed')]]]),
    channels: [{ id: 'event', name: 'NHL 01: Boston Bruins @ Toronto Maple Leafs' }, { id: 'other', name: 'NHL 02: NYR @ MTL' }],
    now: t0,
  }
  const steps = matchingGames(input)
  let stops = 0, step
  while (!(step = steps.next()).done) stops++
  assert.ok(stops >= games.length)
  assert.deepEqual(step.value, matchGames(input))
  assert.deepEqual([...step.value.options].map(([id, l]) => [id, l.map((o) => o.channel.id)]), [
    ['g1', ['listed', 'event']], ['g2', ['other']],
  ])
})

test('one game that makes no sense is left out, and the others of the day stay', async () => {
  const side = (homeAway, name) => ({ homeAway, team: { id: name, displayName: name }, score: '1' })
  const good = { id: '1', date: '2026-12-13T19:00Z', competitions: [{ competitors: [side('home', 'A'), side('away', 'B')] }] }
  const bad = [null, 'x', { id: '2' }, { ...good, id: '3', date: 'soon' }, { ...good, id: '4', competitions: [{ competitors: 5 }] },
    { ...good, id: '5', competitions: [{ competitors: [null, null] }] }]
  for (const league of ['hockey/nhl', 'mma/ufc']) {
    const games = await fetchScoreboard(league, async () => ({ events: [...bad, good, ...bad] }))
    assert.deepEqual(games.map((g) => g.id), [`${league}:1`])
    assert.deepEqual(await fetchScoreboard(league, async () => ({ events: 'none' })), [])
  }
})

test('all of a college basketball day is asked for, not only its ranked teams, and football as it is', async () => {
  const asked = []
  const ask = async (url) => { asked.push(new URL(url).search); return { events: [] } }
  const day = new Date('2026-12-19T12:00:00Z')
  for (const league of ['basketball/mens-college-basketball', 'football/college-football', 'hockey/nhl']) {
    await fetchScoreboard(league, ask, day)
  }
  await fetchScoreboard('mma/ufc', ask)
  assert.deepEqual(asked, ['?dates=20261219&groups=50', '?dates=20261219', '?dates=20261219', ''])
})

test('a scoreboard is read again as often as something on it can change', () => {
  const M = 60_000
  const game = (state, inMinutes = 0) => ({ state, start: t0 + inMinutes * M })
  // A game that is on, about to be, or late: half a minute, whatever else is on the board
  assert.equal(boardGoodFor([game('post', -300), game('in', -40), game('pre', 240)], t0), 30_000)
  assert.equal(boardGoodFor([game('pre', 20)], t0), 30_000)
  assert.equal(boardGoodFor([game('pre', -5)], t0), 30_000)
  // Games later on: a quarter of an hour, and in time for the first to be half an hour away
  assert.equal(boardGoodFor([game('post', -300), game('pre', 240)], t0), 15 * M)
  assert.equal(boardGoodFor([game('pre', 38)], t0), 8 * M)
  // All over, or nothing on that day: an hour
  assert.equal(boardGoodFor([game('post', -300), game('post', -200)], t0), 60 * M)
  assert.equal(boardGoodFor([], t0), 60 * M)
})

test('a game that is over is only offered where it can still be watched', () => {
  const now = t0 + 3 * H
  const on = P('a', 'NHL Hockey: Bruins at Maple Leafs', '', t0, now + 10 * 60_000)
  const list = [
    { channel: ch('a'), kind: 'guide', programme: on, live: true },
    { channel: ch('b'), kind: 'guide', programme: { ...on, stop: now - 1 }, live: true },
    { channel: ch('c'), kind: 'guide', programme: { ...on, start: now - H, stop: now + H }, live: true },
    { channel: ch('d'), kind: 'network', live: true },
    { channel: ch('e'), kind: 'guide', live: false, replay: { start: t0, stop: now, from: 0 } },
    { channel: ch('f'), kind: 'guide', live: true, rerun: true },
  ]
  assert.deepEqual(afterGame(games[0], list, now).map((o) => o.channel.id), ['a', 'e', 'f'])
})
