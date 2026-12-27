// Which guide a channel gets (src/data/queries.ts, core/src/lib/epgMatch.ts, freeGuides.ts) and the
// guide event channels make from their own names (core/src/lib/eventName.ts).
//   npm test   (npm run build first)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { DatabaseSync } from 'node:sqlite'
import { cleanUp } from './cleanUp.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const dir = mkdtempSync(join(tmpdir(), 'bcr-guide-'))
const lib = join(root, 'packages/core/src/lib')
buildSync({
  stdin: {
    contents: "export * from './epgMatch'; export * from './eventName'; export * from './freeGuides'",
    resolveDir: lib,
  },
  bundle: true, format: 'esm', outfile: join(dir, 'lib.mjs'),
})
const { normalizeName, channelNames, epgChannelNames, eventOf, guideSuits, freeGuide, FREE_GUIDES } = await import(join(
  dir,
  'lib.mjs'
))

/** The surest name a channel and a guide channel have in common */
const common = (channel, id, ...display) => {
  const there = epgChannelNames(id, display)
  return channelNames(channel).find((n) => there.includes(n))
}

test('names: tags and quality don’t count, the feed does', () => {
  for (const n of ['PRIME| AMC+ ᴿᴬᵂ', 'US| AMC+ HD', 'AMC Plus', '|US| AMC+ ⁶⁰ᶠᵖˢ']) {
    assert.equal(normalizeName(n), 'amcplus', n)
  }
  assert.equal(normalizeName('NBA TEAM| MILWAUKEE BUCKS'), normalizeName('NBA - Milwaukee Bucks'))
  assert.ok(common('US| HBO WEST HD', 'HBO.(Pacific).us2', 'HBO (Pacific)'))
  assert.equal(common('US| HBO HD', 'HBO.(Pacific).us2', 'HBO (Pacific)'), undefined)
  assert.equal(common('US| ESPN 2 HD', 'ESPN2.(Alternate).us2', 'ESPN2 (Alternate)'), undefined)
})

test('names: words one side leaves out, and call signs', () => {
  assert.equal(common('US| HALLMARK HD', 'Hallmark.Channel.HD.us2', 'Hallmark Channel HD'), '~hallmark')
  assert.equal(common('US| ABC 7 WASHINGTON DC (WJLA)', 'WJLA-DT.us_locals1'), '#wjla')
  assert.equal(common('TV| A3 NEW YORK 02 WCBS CBS ᴿᴬᵂ', 'WCBS-DT.us_locals1'), '#wcbs')
  // The second channel of a station is another channel
  assert.equal(common('US| CBS 2 NEW YORK (WCBS)', 'WCBS-DT2.us_locals1'), undefined)
  assert.equal(common('TV| CHATTANOOGA WTVC-D2 FOX', 'WTVC-DT2.us_locals1'), '#wtvc2')
  assert.equal(common('US| FOX 14 WEST MONROE LA (KARD)', 'West.TV.us2', 'West TV'), undefined)
})

test('a country’s guide is for that country’s channels', () => {
  assert.equal(guideSuits('CA', { name: 'US| DISCOVERY HD', group: 'US| ENTERTAINMENT' }), false)
  assert.equal(guideSuits('US', { name: 'TV| 20/20', group: 'US| TV' }), true)
  assert.equal(guideSuits('CA', { name: 'TV| 20/20', group: 'US| TV' }), false)
  assert.equal(guideSuits('US', { name: 'Something', group: 'Various' }), true)
  assert.equal(guideSuits(undefined, { name: 'US| DISCOVERY HD', group: '' }), true)
  assert.equal(new Set(FREE_GUIDES.map((g) => g.url)).size, FREE_GUIDES.length)
  assert.equal(freeGuide(FREE_GUIDES[0].url), FREE_GUIDES[0])
})

test('events: the ways providers write them', () => {
  const now = Date.parse('2026-12-15T20:00:00Z')
  const cases = [
    ['US (Paramount 003) | Bologna vs. Palermo (2026-12-15 15:50:00)', 'Bologna vs. Palermo', '2026-12-15T20:50:00Z'],
    [
      'US (ESPN+ 001) | Adelaide United vs. Brisbane Roar FC Dec 15 3:25AM ET (2026-12-15 03:25:12)',
      'Adelaide United vs. Brisbane Roar FC', '2026-12-15T08:25:00Z',
    ],
    [
      'Serie A: Bologna vs Palermo @ Dec 15 2:50 PM :Paramount+  03', 'Serie A: Bologna vs Palermo',
      '2026-12-15T19:50:00Z',
    ],
    [
      'NEXT | BKN - NETS VS DAL - MAVERICKS | Wed 16 Dec 18:30 EST (US) | 8K EXCLUSIVE | US: NBA PASS PPV 8',
      'BKN - NETS VS DAL - MAVERICKS', '2026-12-16T23:30:00Z',
    ],
    [
      'Next | Buffalo vs. North Texas | all | 16-12-2026 | 03:00 (GMT) | 8K EXCLUSIVE | CA: SOCCER PPV 23',
      'Buffalo vs. North Texas', '2026-12-16T03:00:00Z',
    ],
    [
      'AU (STAN 01) | Kashima Antlers v Machida Zelvia  J.League 2026 (2026-12-16 20:55:50)',
      'Kashima Antlers v Machida Zelvia J.League 2026', '2026-12-16T09:55:00Z',
    ],
    [
      'TC+ 1: 12/02 12:50pm,Van De Zandschulp, Botic - Tsitsipas, Stefanos',
      'Van De Zandschulp, Botic - Tsitsipas, Stefanos', '2026-12-02T17:50:00Z',
    ],
    // The year turns: in December, "Jan 2" is next month
    ['Roma vs Frosinone @ Jan 2 12:00 PM :Paramount+  51', 'Roma vs Frosinone', '2027-01-02T17:00:00Z'],
  ]
  for (const [name, title, start] of cases) {
    const e = eventOf(name, 'US', now)
    assert.equal(e?.title, title, name)
    assert.equal(new Date(e.start).toISOString(), start.replace('Z', '.000Z'), name)
  }
})

test('events: nothing is made up', () => {
  const now = Date.parse('2026-12-15T20:00:00Z')
  for (const name of [
    'CA (SN+ 026) |  (2098-12-31 08:00:01)', // not in use
    ':Paramount+  26',
    '- NO EVENT STREAMING - | 8K EXCLUSIVE | US: ESPN+ PPV 251',
    'NCAAF 37: 7PM Washington at Stanford', // which day?
    'NFL  | 15 - SNF 8:20pm Lions at Vikings',
    'US (BTN+ 002) | Tennis (W): Illinois vs. Nebraska (2026-04-23 08:50:00)', // long over
    'US| CBS 2 CHICAGO IL (WBBM)',
    'Match @ Dec 45 27:99 PM',
  ]) assert.equal(eventOf(name, 'US', now), undefined, name)
})

// ---- The whole way: a playlist, two guides, and what the channels get
const SERVER = 7745
const FILES = 9945
const base = `http://127.0.0.1:${SERVER}`
let server, files, cookie = ''
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** The channels of each game, put together again as a page does (each channel is sent once) */
function watchOn (sent, game) {
  const channels = new Map(sent.channels.map((c) => [c.id, c]))
  assert.equal(channels.size, sent.channels.length)
  return sent.watch.find(([id]) => id === game)?.[1].map((o) => ({ ...o, channel: channels.get(o.channel) }))
}

async function call (path, body) {
  const r = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', cookie },
    body: body && JSON.stringify(body),
  })
  const set = r.headers.getSetCookie()
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ')
  return r.json()
}
const stamp = (t) => new Date(t).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000'
const HOUR = 3600_000
const soon = new Date(Date.now() + 5 * HOUR).toISOString()
const lastWeek = new Date(Date.now() - 7 * 24 * HOUR).toISOString().slice(0, 10)
const channel = (id, name, titles) => `<channel id="${id}"><display-name>${name}</display-name></channel>` +
  titles.map((t, i) =>
    `<programme channel="${id}" start="${stamp(Date.now() + (i - 1) * HOUR)}" stop="${stamp(Date.now() + i * HOUR)}"><title>${t}</title></programme>`).join(
      ''
    )
const PAGES = {
  '/list.m3u': `#EXTM3U url-tvg="http://127.0.0.1:${FILES}/own.xml"
#EXTINF:-1 tvg-id="news.us" group-title="US| NEWS",US| NEWS ONE HD
http://127.0.0.1:${FILES}/1.ts
#EXTINF:-1 tvg-id="film.us" group-title="US| FILM",US| FILM ONE HD
http://127.0.0.1:${FILES}/2.ts
#EXTINF:-1 tvg-id="kids.us" group-title="US| KIDS",US| KIDS ONE HD
http://127.0.0.1:${FILES}/3.ts
#EXTINF:-1 tvg-id="sport.us" group-title="US| SPORTS",US| SPORTS ONE HD
http://127.0.0.1:${FILES}/5.ts
#EXTINF:-1 group-title="US| PPV",Reds vs Blues @ ${soon.slice(0, 10)} ${soon.slice(11, 16)} GMT :PPV 01
http://127.0.0.1:${FILES}/4.ts
`,
  // Channels nobody has a guide for: what they are called is all there is to go by
  '/games.m3u': '#EXTM3U\n' + [
    ['US| NHL', 'NHL 01: Toronto Maple Leafs @ Boston Bruins'],
    ['US| NHL', 'NHL 02: Toronto Maple Leafs @ Boston Bruins'], // (hidden in the test)
    ['US| NHL', `NHL 03: Toronto Maple Leafs @ Boston Bruins (${lastWeek} 19:00:00)`],
    ['US| ADULT', 'NHL 04: Toronto Maple Leafs @ Boston Bruins'],
    ['US| NHL', 'NHL 05: TOR @ BOS'],
    ['US| NBA', 'NBA 06: TOR @ BOS'],
    ['US| NHL', 'NHL TEAM| BOSTON BRUINS'],
    ['US| SPORTS', 'US| RINK TV HD'],
    ['US| SPORTS', 'US| RINK TV 5 REDHILL HD'],
  ].map(([group, name], i) =>
    `#EXTINF:-1 group-title="${group}",${name}\nhttp://127.0.0.1:${FILES}/g${i}.ts\n`).join(''),
  '/own.xml': `<tv>${channel('news.us', 'News One', ['a', 'Own news', 'Own news later'])}${channel('film.us', 'Film One', ['No information', 'No information', 'No information'])}${channel('kids.us', 'Kids One', [])}</tv>`,
  '/more.xml': `<tv>${channel('n1', 'News One', ['a', 'Other news', 'c'])}${channel('f1', 'Film One', ['a', 'A film', 'c'])}${channel('k1', 'Kids One', ['a', 'A cartoon', 'c'])}${channel('s1', 'Sports One', ['a', 'NHL Hockey: Maple Leafs at Bruins', 'c'])}</tv>`,
}

/** A channel in two versions with a guide that has its name and the wrong programmes, and the one with the right ones */
const versions = (...names) => `#EXTM3U url-tvg="http://127.0.0.1:${FILES}/drama.xml"\n` + names.map((name, i) =>
  `#EXTINF:-1 group-title="US| DRAMA",US| ${name}\nhttp://127.0.0.1:${FILES}/v${i}.ts\n`).join('')
PAGES['/versions.m3u'] = versions('DRAMA ONE HD', 'DRAMA ONE SD', 'COMEDY ONE HD')
PAGES['/drama.xml'] = `<tv>${channel('drama', 'Drama One', ['a', 'Wrong show', 'b', 'Space Doctor'])}${
  channel('comedy', 'Comedy One', ['a', 'Right show', 'b', 'c', 'd', 'Space Doctor'])}</tv>`

/** A stand-in scoreboard: one hockey game, on now (core/src/sports/espn.ts reads it) */
const side = (homeAway, name, nick, location, abbreviation) => ({
  homeAway,
  team: { id: abbreviation, displayName: name, shortDisplayName: nick, name: nick, location, abbreviation },
})
const SCOREBOARD = JSON.stringify({ events: [{
  id: '1', date: new Date(Date.now() - 10 * 60_000).toISOString(), status: { type: { state: 'in' } },
  competitions: [
    {
      competitors: [
        side('home', 'Boston Bruins', 'Bruins', 'Boston', 'BOS'),
        side('away', 'Toronto Maple Leafs', 'Maple Leafs', 'Toronto', 'TOR'),
      ],
      venue: { fullName: 'TD Garden' },
      geoBroadcasts: [{ media: { shortName: 'Rink TV' } }],
    },
  ],
}] })
/** Its game summary, cut down to what sports/stats.ts reads, plus things it leaves out */
const SUMMARY = JSON.stringify({
  header: { competitions: [{ competitors: [
    { homeAway: 'home', team: { id: 'BOS' }, linescores: [{ displayValue: '1' }, { displayValue: '0' }] },
    { homeAway: 'away', team: { id: 'TOR' }, linescores: [{ displayValue: '0' }, { displayValue: '1' }] },
  ] }] },
  plays: [
    { scoringPlay: false, text: 'Faceoff won', period: { number: 1 } },
    {
      scoringPlay: true,
      text: 'A. Home Goal (3) Wrist Shot',
      period: { number: 1 },
      clock: { displayValue: '4:10' },
      team: { id: 'BOS' },
      homeScore: 1,
      awayScore: 0,
    },
    {
      scoringPlay: true,
      text: 'B. Away Goal (7) Snap Shot, assists: C. Away (2)',
      period: { number: 2 },
      clock: { displayValue: '12:01' },
      team: { id: 'TOR' },
      homeScore: 1,
      awayScore: 1,
    },
  ],
  boxscore: {
    teams: [
      {
        homeAway: 'home',
        team: { id: 'BOS' },
        statistics: [
          { name: 'shotsTotal', displayValue: '21' },
          { name: 'hits', displayValue: '9' },
          { name: 'odd', displayValue: 'x' },
        ],
      },
      {
        homeAway: 'away',
        team: { id: 'TOR' },
        statistics: [{ name: 'shotsTotal', displayValue: '18' }, { name: 'hits', displayValue: '14' }],
      },
    ],
    players: [
      { team: { id: 'TOR' }, statistics: [{ name: 'forwards', labels: ['G', 'A', 'S', '+/-', 'SOG', 'TOI'], athletes: [
        {
          athlete: { shortName: 'B. Away', position: { abbreviation: 'C' } },
          stats: ['1', '0', '4', '1', '0', '18:20'],
        },
        { athlete: { shortName: 'D. Bench' }, didNotPlay: true, stats: [] },
      ] }] },
    ],
  },
  news: { articles: [{ headline: 'left out' }] },
})
/** Another league's: one game, over since yesterday */
const TIPOFF = Math.floor(Date.now() / 60_000) * 60_000 - 26 * HOUR
const YESTERDAY = JSON.stringify({ events: [{
  id: '7',
  date: new Date(TIPOFF).toISOString(),
  status: { type: { state: 'post', shortDetail: 'Final/OT' } },
  competitions: [{ competitors: [
    side('home', 'New York Knicks', 'Knicks', 'New York', 'NY'),
    side('away', 'Boston Celtics', 'Celtics', 'Boston', 'BOS'),
  ] }],
}] })
/** A channel with an archive and one without, and what both showed: the game, and a film, yesterday */
PAGES['/replays.m3u'] = `#EXTM3U url-tvg="http://127.0.0.1:${FILES}/replays.xml"
#EXTINF:-1 tvg-id="court" catchup="default" catchup-days="3" catchup-source="http://127.0.0.1:${FILES}/archive/{utc}-{duration}.ts",COURT ONE
http://127.0.0.1:${FILES}/c1.ts
#EXTINF:-1 tvg-id="other",COURT TWO
http://127.0.0.1:${FILES}/c2.ts
`
const shown = (id, title, start, hours) =>
  `<programme channel="${id}" start="${stamp(start)}" stop="${stamp(start + hours * HOUR)}"><title>${title}</title></programme>`
const replayGuide = (past) => `<tv>${['court', 'other'].map((id) =>
  (past ? shown(id, 'NBA Basketball: Celtics at Knicks', TIPOFF, 2.5) + shown(id, 'A film', TIPOFF + 2.5 * HOUR, 2) : '')
  + shown(id, 'On now', Date.now() - HOUR, 2)).join('')}</tv>`
PAGES['/replays.xml'] = replayGuide(true)
const page = (url) => url.startsWith('/apis/site/v2/sports/hockey/nhl/scoreboard') ? SCOREBOARD
  : url.startsWith('/apis/site/v2/sports/basketball/nba/scoreboard') ? YESTERDAY
  : url === '/apis/site/v2/sports/hockey/nhl/summary?event=1' ? SUMMARY : PAGES[url]

before(async () => {
  files = createServer((req, res) =>
    res.writeHead(page(req.url) ? 200 : 404).end(page(req.url))).listen(FILES, '127.0.0.1')
  server = spawn(
    process.execPath,
    [
      join(root, 'packages/server/dist/server.mjs'),
      '--port',
      String(SERVER),
      '--host',
      '127.0.0.1',
      '--data',
      join(dir, 'data'),
    ],
    { stdio: 'ignore' }
  )
  for (let i = 0; i < 60; i++) {
    if (await fetch(base + '/api/status').then((r) => r.ok).catch(() => false)) break
    await sleep(250)
  }
  await call('/api/setup', { name: 'Admin' })
})
after(async () => {
  files?.close()
  await cleanUp(server, dir)
})

/** What each channel shows as on next, by the start of its name */
async function upcoming () {
  const out = {}
  for (const c of await call('/api/channels?group=all')) {
    const key = c.epgKey
    const list = key
      ? (await call('/api/programmes', { keys: [key], from: Date.now(), to: Date.now() + 24 * HOUR }))[key]
      : []
    out[c.name.replace('US| ', '').split(' ')[0]] = list?.[0]?.title
  }
  return out
}
/** Waits for a guide to be read */
async function loaded (name) {
  for (let i = 0; i < 80; i++) {
    if ((await call('/api/epg')).some((e) => e.name.startsWith(name) && e.lastSync)) return
    await sleep(150)
  }
  assert.fail('the guide never loaded: ' + name)
}

test('a guide with nothing for a channel gives way to the next; an event speaks for itself', async () => {
  await call('/api/sources', {
    name: 'List',
    type: 'm3u',
    url: `http://127.0.0.1:${FILES}/list.m3u`,
    enabled: true,
    refresh: true,
  })
  await loaded('List')
  const before = await upcoming()
  assert.equal(before.NEWS, 'Own news')
  assert.equal(before.KIDS, undefined)
  assert.equal(before.Reds, 'Reds vs Blues')
  assert.equal(before.SPORTS, undefined)
  const more = await call('/api/epg', {
    name: 'More',
    url: `http://127.0.0.1:${FILES}/more.xml`,
    enabled: true,
    refresh: true,
  })
  await loaded('More')
  assert.deepEqual(await upcoming(), {
    NEWS: 'Own news',
    FILM: 'A film',
    KIDS: 'A cartoon',
    SPORTS: 'NHL Hockey: Maple Leafs at Bruins',
    Reds: 'Reds vs Blues',
  })
  // Moved to the top, it wins everywhere
  await call('/api/epg/order', { ids: [more.id] })
  assert.equal((await call('/api/epg'))[0].id, more.id, 'the others keep their order after it')
  assert.equal((await upcoming()).NEWS, 'Other news')
})

const patch = (path, body) =>
  fetch(base + path, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  })

test('sport on now, and the guide reads its indexes, not the whole programmes table', async () => {
  const sports = (await call('/api/channels?group=all')).find((c) => c.name.startsWith('US| SPORTS'))
  assert.deepEqual((await call('/api/guide/kinds-now')).sports, [sports.epgKey])
  // The game on the scoreboard is found in that channel's guide (src/data/sports.ts)
  await patch('/api/admin/settings', { sportsApi: `http://127.0.0.1:${FILES}` })
  await patch('/api/me/prefs', { sportsScores: true, sportsLeagues: ['hockey/nhl'] })
  const found = await call('/api/sports?tz=0')
  const options = watchOn(found, 'hockey/nhl:1')
  assert.deepEqual(options.map((o) => [o.channel.name, o.kind, o.live, o.programme?.title]), [
    ['US| SPORTS ONE HD', 'guide', true, 'NHL Hockey: Maple Leafs at Bruins'],
  ])
  // A page that has that answer says so, and is sent the scores alone: where to watch is the same, and is most
  // of it. (Asked for twice at most: it is another every five minutes, and the clock may just have got there.)
  let had = found
  let again = await call('/api/sports?tz=0&have=' + had.tag)
  if (again.watch) { had = again; again = await call('/api/sports?tz=0&have=' + had.tag) }
  assert.ok(had.tag && had.watch.length && had.channels.length)
  assert.deepEqual(
    [again.tag, again.watch, again.channels, again.progGame, again.games.map((g) => g.id)],
    [had.tag, undefined, undefined, undefined, had.games.map((g) => g.id)]
  )
  assert.ok((await call('/api/sports?tz=0&have=something-else')).watch.length, 'all of it for whoever has another')
  // Its details: who scored, the teams side by side and the players, and nothing else of the summary
  assert.deepEqual(await call('/api/sports/game?id=hockey/nhl:1'), {
    periods: ['1', '2'],
    lines: { home: ['1', '0'], away: ['0', '1'] },
    scoring: [
      { side: 'home', when: '1st · 4:10', text: 'A. Home Goal (3) Wrist Shot', away: 0, home: 1 },
      { side: 'away', when: '2nd · 12:01', text: 'B. Away Goal (7) Snap Shot, assists: C. Away (2)', away: 1, home: 1 },
    ],
    leaders: [],
    compare: [{ label: 'Shots', away: '18', home: '21' }, { label: 'Hits', away: '14', home: '9' }],
    players: {
      home: [],
      away: [
        {
          title: 'Skaters',
          cols: ['G', 'A', 'Shots', '+/-', 'Hits', 'Time'],
          rows: [{ name: 'B. Away', pos: 'C', stats: ['1', '0', '4', '1', '', '18:20'] }],
        },
      ],
    },
  })
  // A game on no scoreboard the server has read, or an id that isn't one, is not asked for
  const missing = (id) =>
    fetch(base + '/api/sports/game?id=' + encodeURIComponent(id), { headers: { cookie } }).then((r) => r.status)
  assert.equal(await missing('hockey/nhl:2'), 404)
  assert.equal(await missing('hockey/nhl:1/../../x'), 404)
  assert.equal(await missing('nope'), 404)
  // The questions asked of every guide channel, and every minute: with many guides the table is
  // big, and reading all of it held up every other request (src/db/schema.ts)
  const db = new DatabaseSync(join(dir, 'data', 'broadcastr.db'), { readOnly: true })
  const plan = (sql, ...args) => db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).map((r) => r.detail).join('; ')
  const now = Date.now()
  assert.match(
    plan('SELECT DISTINCT epg_key, genre FROM programmes WHERE start <= ? AND stop > ? AND genre IS NOT NULL', now, now),
    /COVERING INDEX programmes_kinds/
  )
  assert.match(
    plan('SELECT title FROM programmes WHERE epg_key = ? AND stop > ? ORDER BY start LIMIT 4', 'x', now),
    /programmes_key_span/
  )
  db.close()
})

test('a game on channels without a guide: by their names, and only where those can be trusted', async () => {
  const source = await call('/api/sources', {
    name: 'Games',
    type: 'm3u',
    url: `http://127.0.0.1:${FILES}/games.m3u`,
    enabled: true,
    refresh: true,
  })
  let added = []
  for (let i = 0; i < 80 && added.length < 9; i++) {
    await sleep(150)
    added = (await call('/api/channels?group=all')).filter((c) => c.sourceId === source.id)
  }
  assert.equal(added.length, 9)
  assert.ok(added.every((c) => !c.epgKey))
  const offered = async () => {
    const options = watchOn(await call('/api/sports?tz=0'), 'hockey/nhl:1')
    return options.map((o) => [o.channel.name, o.kind])
  }
  // Not for one that is over (NHL 03), another sport of the same cities (NBA 06), or a local station
  // of the broadcaster's (RINK TV 5). What a guide says goes first.
  const all = [
    ['US| SPORTS ONE HD', 'guide'],
    ['NHL 01: Toronto Maple Leafs @ Boston Bruins', 'event'],
    ['NHL 02: Toronto Maple Leafs @ Boston Bruins', 'event'],
    ['NHL 04: Toronto Maple Leafs @ Boston Bruins', 'event'],
    ['NHL 05: TOR @ BOS', 'event'],
    ['NHL TEAM| BOSTON BRUINS', 'team'],
    ['US| RINK TV HD', 'network'],
  ]
  await patch('/api/me/prefs', { hideAdult: false })
  assert.deepEqual(await offered(), all)
  // Hidden channels and, if those are hidden, adult categories are left out, as everywhere
  await call('/api/manage/channels', { ids: [added.find((c) => c.name.startsWith('NHL 02')).id], hidden: true })
  assert.deepEqual(await offered(), all.filter(([name]) => !name.startsWith('NHL 02')))
  await patch('/api/me/prefs', { hideAdult: true })
  assert.deepEqual(await offered(), all.filter(([name]) => !/^NHL 0[24]/.test(name)))
  // And so is a source that is turned off
  await call('/api/sources', { ...source, enabled: false })
  assert.deepEqual(await offered(), all.slice(0, 1))
})

test('a guide chosen by hand counts for every version of the channel, at once, and for good', async () => {
  const source = await call('/api/sources', {
    name: 'Versions',
    type: 'm3u',
    url: `http://127.0.0.1:${FILES}/versions.m3u`,
    enabled: true,
    refresh: true,
  })
  await loaded('Versions')
  const guide = `src-${source.id}`
  const [wrong, right] = [`${guide}|drama`, `${guide}|comedy`]
  const now = await call('/api/guide/now', { keys: [wrong, right, 'nobody|knows'] })
  assert.deepEqual([now[wrong].title, now[right].title, now['nobody|knows']], ['Wrong show', 'Right show', null])
  // (and of all there are, to search in)
  const all = await call('/api/guide/now')
  assert.deepEqual([all[wrong], all[right]], ['Wrong show', 'Right show'])

  await patch('/api/me/prefs', { combineVariants: true })
  const row = async () => (await call('/api/channels?group=all')).find((c) => c.name === 'US| DRAMA ONE HD')
  const drama = await row()
  const ids = drama.variants.map((v) => v.id)
  assert.equal(ids.length, 2)
  assert.equal(drama.epgKey, wrong)
  // A rule books what the guide says, so it has to follow the guide
  const rule = await call('/api/rules', { title: 'Space Doctor', channelId: drama.id, channelName: drama.name })
  const booked = async () => (await call('/api/schedules')).filter((s) => s.ruleId === rule.id).map((s) =>
    Math.round((s.start - Date.now()) / HOUR))
  assert.deepEqual(await booked(), [2])

  const match = (epgKey) => call('/api/guide/match', { ids, epgKey })
  assert.deepEqual(await match(right), { ok: true })
  assert.equal((await row()).epgKey, right)
  assert.deepEqual((await row()).variants.map((v) => v.epgKey), [right, right])
  assert.deepEqual(await call('/api/guide/of', { ids: [ids[1]] }), { epgKey: right })
  assert.deepEqual(await booked(), [4])
  assert.deepEqual(await call('/api/guide/match'), { channels: 1 })
  assert.match((await match('nobody|knows')).error, /no longer there/)
  assert.equal((await row()).epgKey, right)

  // Kept when the guide is read again, also once no channel of that name is left
  PAGES['/versions.m3u'] = versions('DRAMA ONE HD', 'DRAMA ONE SD')
  const read = async () => (await call('/api/epg')).find((e) => e.id === guide).lastSync
  const before = await read()
  await call(`/api/sources/${source.id}/refresh`, {})
  for (let i = 0; i < 80 && await read() === before; i++) await sleep(150)
  assert.notEqual(await read(), before)
  assert.equal((await call('/api/guide/now', { keys: [right] }))[right]?.title, 'Right show')

  // No guide is none, not the other version's. And everything back to automatic
  await match('')
  assert.equal((await row()).epgKey, undefined)
  assert.deepEqual(await call('/api/guide/of', { ids }), {})
  assert.deepEqual(await booked(), [])
  await call('/api/chanprefs/reset', { what: 'guide' })
  assert.equal((await row()).epgKey, wrong)
  assert.deepEqual(await booked(), [2])
  assert.deepEqual(await call('/api/guide/match'), { channels: 0 })
})

test('yesterday’s game: found on the channel that showed it, played from its archive, and remembered', async () => {
  const source = await call('/api/sources', {
    name: 'Replays',
    type: 'm3u',
    url: `http://127.0.0.1:${FILES}/replays.m3u`,
    enabled: true,
    refresh: true,
  })
  await loaded('Replays')
  await patch('/api/admin/settings', { sportsApi: `http://127.0.0.1:${FILES}` })
  await patch('/api/me/prefs', { sportsScores: true, sportsLeagues: ['basketball/nba'] })
  const found = async () => {
    const r = await call('/api/sports?tz=0')
    assert.deepEqual(r.yesterday.map((g) => g.id), ['basketball/nba:7'])
    return watchOn(r, 'basketball/nba:7')?.map((o) => [o.channel.name, o.kind, o.replay])
  }
  // (two and a half hours in the guide, three to be sure of overtime)
  const replay = { start: TIPOFF, stop: TIPOFF + 3 * HOUR, from: TIPOFF }
  assert.deepEqual(await found(), [['COURT ONE', 'guide', replay]])

  // What it plays is the archive's
  const court = (await call('/api/channels?group=all')).find((c) => c.name === 'COURT ONE')
  PAGES[`/archive/${TIPOFF / 1000}-${3 * 3600}.ts`] = 'the game'
  const plan = await call('/api/play', { kind: 'catchup', id: court.id, ...replay })
  assert.equal(plan.type, 'ts')
  assert.equal(await (await fetch(base + plan.url, { headers: { cookie } })).text(), 'the game')

  // An archive that hasn't got it: the player hears so, and the log says what the provider answered, not where
  const gone = await call('/api/play', { kind: 'catchup', id: court.id, start: TIPOFF + HOUR, stop: replay.stop })
  assert.equal((await fetch(base + gone.url, { headers: { cookie } })).status, 404)
  const log = readFileSync(join(dir, 'data', 'logs', 'server.log'), 'utf8')
  assert.match(log, /catch-up: the provider answered 404\n/)

  // A guide that begins today doesn't take it away; what isn't sport goes after half a day as before
  PAGES['/replays.xml'] = replayGuide(false)
  const guide = `src-${source.id}`
  const read = async () => (await call('/api/epg')).find((e) => e.id === guide).lastSync
  const before = await read()
  await call(`/api/sources/${source.id}/refresh`, {})
  for (let i = 0; i < 80 && await read() === before; i++) await sleep(150)
  assert.notEqual(await read(), before)
  assert.deepEqual(await found(), [['COURT ONE', 'guide', replay]])
  const db = new DatabaseSync(join(dir, 'data', 'broadcastr.db'), { readOnly: true })
  const kept = db.prepare('SELECT title FROM programmes WHERE epg_key = ? ORDER BY start').all(`${guide}|court`)
  db.close()
  assert.deepEqual(kept.map((r) => r.title), ['NBA Basketball: Celtics at Knicks', 'On now'])
})
