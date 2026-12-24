// What kind of programme something is (core lib/genre.ts, src/import/kinds.ts, src/data/kinds.ts), and old games shown
// again on television (core sports/rerun.ts): found, listed, and with their stats.
//   npm test   (npm run build first)

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { cleanUp } from './cleanUp.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const load = async (file) => import('data:text/javascript,' + encodeURIComponent((await esbuild.build({
  entryPoints: [join(root, 'packages/core/src', file)], bundle: true, format: 'esm', write: false,
})).outputFiles[0].text))
const { kindOfCategories, kindOfTitle, kindKey, kindOfTmdb, agreed, genreOf } = await load('lib/genre.ts')
const { teamKey, isFavouriteGame } = await load('sports/teams.ts')
const { findingReruns, rerunOptions } = await load('sports/rerun.ts')

const HOUR = 3600_000, DAY = 24 * HOUR
const all = (steps) => { for (;;) { const s = steps.next(); if (s.done) return s.value } }

test('categories: what most of them mean together, not the first word that fits', () => {
  for (const [cats, kind] of [
    [['Series', 'Animated', 'Science fiction', 'Comedy'], 'series'], [['Series', 'Science', 'Nature'], 'docs'],
    [['Movie', 'Children', 'Animated'], 'movie'], [['Series', 'Children', 'Comedy'], 'kids'],
    [['Series', 'Animated', 'Sitcom'], 'series'], [['Series', 'Animated'], 'kids'],
    [['Series', 'Reality', 'Basketball'], 'series'], [['Sports', 'Hockey'], 'sports'],
    [['Documentary', 'Football'], 'docs'], [['Newsmagazine'], 'news'], [['Travel'], 'docs'], [['Talk'], 'series'],
    [['Spielfilm'], 'movie'], [['Cinéma'], 'movie'], [['Religious'], undefined], [[], undefined],
  ]) assert.equal(kindOfCategories(cats), kind, cats.join())
})

test('titles: only what is plain', () => {
  assert.equal(kindOfTitle('NHL Hockey: Leafs at Bruins'), 'sports')
  assert.equal(kindOfTitle('Știrile de seară'), 'news')
  assert.equal(kindOfTitle('Newsies'), undefined)
  assert.equal(genreOf(['Series'], 'Paid Programming'), undefined)
  assert.equal(genreOf(['Sports'], 'No Game Today'), undefined)
  assert.equal(kindKey('New: The Office S2 E5'), kindKey('The Office ᴺᵉʷ'))
  assert.equal(kindKey('Pokémon (2019)'), 'pokemon')
})

test('guides that disagree say nothing', () => {
  assert.equal(agreed(new Map([['docs', 7], ['news', 1]])), 'docs')
  assert.equal(agreed(new Map([['movie', 5], ['series', 5]])), undefined)
})

test('TMDB: the show or the film of that name by how long it runs, and nothing when in doubt', () => {
  const tv = { media_type: 'tv', name: 'Fargo', genre_ids: [80], vote_count: 900 }
  const film = { media_type: 'movie', title: 'Fargo', genre_ids: [80], vote_count: 900 }
  assert.equal(kindOfTmdb([film, tv], 'Fargo', 60), 'series')
  assert.equal(kindOfTmdb([tv, film], 'Fargo', 120), 'movie')
  assert.equal(kindOfTmdb([film], 'Fargo', 30), undefined)
  assert.equal(kindOfTmdb([{ ...tv, vote_count: 1 }], 'Fargo', 60), undefined)
  assert.equal(kindOfTmdb([{ ...tv, name: 'Something Else' }], 'Fargo', 60), undefined)
  const gumball = { media_type: 'tv', name: 'The Amazing World of Gumball', genre_ids: [16, 10751] }
  assert.equal(kindOfTmdb([gumball], 'Die fantastische Welt von Gumball', 15), 'kids')
  assert.equal(kindOfTmdb([{ media_type: 'person', name: 'Some Body Known' }], 'Some Body Known', 30), undefined)
})

const team = (id, location, name) => ({ id, abbr: id, location, nickname: name, short: name, name: `${location} ${name}` })
const BOS = team('BOS', 'Boston', 'Bruins'), TOR = team('TOR', 'Toronto', 'Maple Leafs'), MTL = team('MTL', 'Montreal', 'Canadiens')
const t0 = Date.parse('2026-12-21T00:00:00Z') // (the evening of the 20th where it was played)
const game = (id, home, away, start, more) =>
  ({ id, league: 'hockey/nhl', start, state: 'post', detail: 'Final', home, away, broadcasts: [], ...more })
const P = (title, start, more) => ({ epgKey: 'a', title, start, stop: start + 2 * HOUR, ...more })
const rerunOf = (p, games, known = new Map()) => all(findingReruns({ games, programmes: [p], known })).get(`a|${p.start}`)

test('a game shown again: which one it was', () => {
  const last = game('last', BOS, TOR, t0), before = game('before', TOR, BOS, t0 - 3 * DAY)
  const both = [before, last, game('other', MTL, TOR, t0)]
  const title = 'NHL Hockey: Maple Leafs at Bruins'
  assert.equal(rerunOf(P(title, t0 + 14 * HOUR), both), 'last')
  // Days later it could be either, unless a date says
  assert.equal(rerunOf(P(title, t0 + 3 * DAY), both), undefined)
  assert.equal(rerunOf(P(title, t0 + 3 * DAY), [last]), 'last')
  assert.equal(rerunOf(P(title, t0 + 3 * DAY, { desc: 'From Dec. 20.' }), both), 'last')
  assert.equal(rerunOf(P(title + ' (12/17)', t0 + 3 * DAY), both), 'before')
  assert.equal(rerunOf(P(title + ' (12/2)', t0 + 14 * HOUR), both), undefined, 'one of another day')
})

test('what isn’t a game shown again', () => {
  const games = [game('g', BOS, TOR, t0)]
  const title = 'NHL Hockey: Maple Leafs at Bruins'
  const later = t0 + 14 * HOUR
  assert.equal(rerunOf(P(title, t0), games), undefined, 'the game itself')
  assert.equal(rerunOf(P(title, later, { isNew: true }), games), undefined, 'a new one')
  assert.equal(rerunOf(P('NHL Classics: Maple Leafs vs. Bruins', later), games), undefined)
  assert.equal(rerunOf(P('Pregame: Maple Leafs at Bruins', later), games), undefined)
  assert.equal(rerunOf(P('NBA: Toronto at Boston', later), games), undefined)
  assert.equal(rerunOf(P('Maple Leafs Lunch', later), games), undefined)
  assert.equal(rerunOf(P(title, later), [{ ...games[0], detail: 'Postponed' }]), undefined)
  assert.equal(rerunOf(P(title, later), games, new Map([[`a|${later}`, 'today']])), undefined, 'known as another')
})

test('where it is shown again: each channel once, the soonest time, nothing that is over', () => {
  const ps = [P('x', 10 * HOUR), P('x', 5 * HOUR), P('x', 0)]
  const found = new Map(ps.map((p) => [`a|${p.start}`, 'g']))
  const [o, ...more] = rerunOptions(found, ps, new Map([['a', [{ id: 'one' }]]]), 6 * HOUR).get('g')
  assert.equal(more.length, 0)
  assert.deepEqual([o.programme.start, o.live, o.rerun], [5 * HOUR, true, true])
})

// ---- All of it, with a server

const SERVER = 7787
const base = `http://127.0.0.1:${SERVER}`
const hour = Math.floor(Date.now() / HOUR) * HOUR
const played = hour - 4 * DAY
const xmlTime = (t) => new Date(t).toISOString().replace(/[-:T]|\.\d+Z/g, '') + ' +0000'
const guide = (channel, shows) => `<tv><channel id="${channel}"><display-name>${channel}</display-name></channel>${
  shows.map(([title, from, hours, ...cats]) =>
    `<programme channel="${channel}" start="${xmlTime(hour + from * HOUR)}" stop="${xmlTime(hour + (from + hours) * HOUR)}">`
    + `<title>${title}</title>${cats.map((c) => `<category>${c}</category>`).join('')}</programme>`).join('')}</tv>`
const pages = {
  '/list.m3u': '#EXTM3U\n#EXTINF:-1 tvg-id="told",TOLD\nhttp://x.invalid/1.ts\n'
    + '#EXTINF:-1 tvg-id="silent",SILENT\nhttp://x.invalid/2.ts\n#EXTINF:-1 tvg-id="rink",RINK SPORTS\nhttp://x.invalid/3.ts\n'
    + '#EXTINF:-1 tvg-id="vault" catchup="default" catchup-days="5" '
    + 'catchup-source="http://x.invalid/a/${start}.ts",VAULT\nhttp://x.invalid/4.ts\n',
  '/vault.xml': guide('vault', [['NHL Hockey: Canadiens at Bruins', -60, 3, 'Sports'], ['Skating', 0, 2, 'Sports']]),
  '/silent.xml': guide('silent', [
    ['Family Quiz', 0, 1], ['Paid Programming', 1, 1], ['Unheard Of Tales', 2, 1], ['Nobody Knows This', 3, 1],
  ]),
  '/told.xml': guide('told', [['Family Quiz', 5, 1, 'Series', 'Game show']]),
  '/rink.xml': guide('rink', [
    ['NHL Hockey: Maple Leafs at Bruins', -1, 3, 'Sports'], ['Skating', 2, 1, 'Sports'],
    ['NHL Hockey: Maple Leafs at Bruins', 5, 3, 'Sports'],
  ]),
}
const side = (homeAway, t, score) => ({ homeAway, score, team: {
  id: t.id, displayName: t.name, shortDisplayName: t.short, name: t.nickname, location: t.location, abbreviation: t.abbr,
} })
const searched = []
const details = []
const boards = []
let web, server, dir, cookie = ''
const call = async (method, path, body) => {
  const r = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined,
  })
  const jar = new Map(cookie.split('; ').filter(Boolean).map((c) => c.split('=')))
  for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar.set(k, v) }
  cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
  return r.json()
}
const until = async (what, ask) => {
  for (let i = 0; i < 30; i++) {
    const r = await ask()
    if (r) return r
    await new Promise((done) => setTimeout(done, 200))
  }
  assert.fail(what + ' never came ' + JSON.stringify([await call('GET', '/api/epg'), (await call('GET', '/api/channels?group=all')).map((c) => [c.name, c.epgKey])]))
}
const kindsOf = async (name) => {
  const c = (await call('GET', '/api/channels?group=all')).find((x) => x.name === name)
  if (!c?.epgKey) return undefined
  const r = await call('POST', '/api/programmes', { keys: [c.epgKey], from: hour - 6 * HOUR, to: hour + 12 * HOUR })
  const list = r[c.epgKey] ?? []
  return list.length ? Object.fromEntries(list.map((p) => [p.title, p.genre])) : undefined
}

before(async () => {
  web = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    if (pages[url.pathname]) { res.end(pages[url.pathname]); return }
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/3/search/multi') {
      const q = url.searchParams.get('query')
      searched.push(q)
      res.end(JSON.stringify({ results: q === 'Unheard Of Tales'
        ? [{ media_type: 'tv', name: 'Unheard of Tales', genre_ids: [99], vote_count: 3 }]
        : q === 'The Long Night'
          ? [{ media_type: 'movie', id: 77, title: 'The Long Night', poster_path: '/long.jpg', release_date: '2019-03-01' }]
          : [] }))
    } else if (url.pathname === '/3/movie/77') {
      details.push(url.pathname)
      res.end(JSON.stringify({
        id: 77, title: 'The Long Night', overview: 'It gets late.', release_date: '2019-03-01', vote_average: 7.4,
        genres: [{ id: 18, name: 'Drama' }],
        credits: { cast: [{ id: 1, name: 'Ada Example', character: 'Night', profile_path: '/ada.jpg' }, { id: 2, name: 'Ben Sample' }] },
      }))
    } else if (url.pathname.endsWith('/scoreboard')) {
      const day = url.searchParams.get('dates')
      boards.push(day)
      const games = [['9', played, TOR], ['10', hour - 60 * HOUR, MTL]]
        .filter(([, at]) => new Date(at).toISOString().slice(0, 10).replace(/-/g, '') === day)
      res.end(JSON.stringify({ events: games.map(([id, at, away]) => ({
        id, date: new Date(at).toISOString(), status: { type: { state: 'post', shortDetail: 'Final' } },
        competitions: [{ competitors: [side('home', BOS, '2'), side('away', away, '3')] }],
      })) }))
    } else if (url.pathname.endsWith('/teams')) {
      const teams = [TOR, BOS, {}].map((t) => ({ team: { id: t.id, displayName: t.name, abbreviation: t.abbr, color: 'nonsense' } }))
      res.end(JSON.stringify({ sports: [{ leagues: [{ teams }] }] }))
    } else if (url.pathname.endsWith('/summary')) {
      res.end(JSON.stringify({ header: { competitions: [{ competitors: [
        { homeAway: 'home', team: { id: 'BOS' }, linescores: [{ displayValue: '2' }] },
        { homeAway: 'away', team: { id: 'TOR' }, linescores: [{ displayValue: '3' }] },
      ] }] } }))
    } else { res.statusCode = 404; res.end('{}') }
  })
  await new Promise((r) => web.listen(0, '127.0.0.1', r))
  const at = `http://127.0.0.1:${web.address().port}`
  dir = mkdtempSync(join(tmpdir(), 'bcr-kinds-'))
  server = spawn(
    process.execPath,
    [join(root, 'packages/server/dist/server.mjs'), '--port', String(SERVER), '--host', '127.0.0.1', '--data', dir],
    { stdio: 'ignore' }
  )
  await until('the server', () => fetch(base + '/api/status').then((r) => r.ok).catch(() => false))
  await call('POST', '/api/setup', { name: 'Admin' })
  await call('PATCH', '/api/admin/settings', { tmdbApi: at, sportsApi: at, tmdbKey: 'a-test-key', tmdbEnabled: true })
  await call('POST', '/api/sources', { name: 'List', type: 'm3u', url: at + '/list.m3u', enabled: true, refresh: true })
  await until('the channels', async () => (await call('GET', '/api/channels?group=all')).length === 4)
  // The one that says nothing first: it learns from the one after it
  for (const name of ['silent', 'told', 'rink', 'vault']) {
    await call('POST', '/api/epg', { name, url: `${at}/${name}.xml`, enabled: true, refresh: true })
    await until('the guide ' + name, async () => (await kindsOf(name === 'rink' ? 'RINK SPORTS' : name.toUpperCase())))
  }
})
after(async () => { web.close(); await cleanUp(server, dir) })

test('a guide without categories learns from another, and TMDB is asked for the rest', async () => {
  const k = await until('what TMDB said', async () => {
    const r = await kindsOf('SILENT')
    return r?.['Unheard Of Tales'] && r
  })
  assert.equal(k['Family Quiz'], 'series')
  assert.equal(k['Unheard Of Tales'], 'docs')
  assert.ok(!k['Paid Programming'] && !k['Nobody Knows This'])
  await until('the last title', () => searched.includes('Nobody Knows This'))
  assert.deepEqual([...searched].sort(), ['Nobody Knows This', 'Unheard Of Tales'], 'asked once, and only for those')
})

test('a game of days ago that is on again: found, and with its stats', async () => {
  await call('PATCH', '/api/me/prefs', { sportsScores: true, sportsLeagues: ['hockey/nhl'] })
  const r = await call('GET', '/api/sports?tz=0')
  assert.deepEqual([r.games.length, r.yesterday.length, r.older.map((g) => g.id)], [0, 0, ['hockey/nhl:10', 'hockey/nhl:9']])
  const [o, ...more] = r.watch.find(([id]) => id === 'hockey/nhl:9')[1]
  assert.equal(more.length, 0)
  assert.deepEqual([o.rerun, o.live, o.programme.start], [true, true, hour - HOUR])
  // One from before yesterday that nobody shows again, but that an archive still has
  const [kept] = r.watch.find(([id]) => id === 'hockey/nhl:10')[1]
  assert.deepEqual([kept.replay.start, kept.replay.from], [hour - 60 * HOUR, hour - 60 * HOUR])
  assert.ok(r.replayed.some(([, id]) => id === 'hockey/nhl:10'), 'and the player finds its stats')
  // Both times it is shown are known to the player, and neither shows a score in the guide
  assert.equal(r.replayed.filter(([, id]) => id === 'hockey/nhl:9').length, 2)
  assert.equal(r.progGame.length, 0)
  const stats = await call('GET', '/api/sports/game?id=hockey/nhl:9')
  assert.deepEqual(stats.lines, { home: ['2'], away: ['3'] })
  // Last week's boards are read once
  const n = boards.length
  await call('GET', '/api/sports?tz=0')
  assert.ok(boards.length === n, 'nothing was asked again')
})

test('favourite teams: a league’s teams to pick from, kept with the profile, and whose games they are', async () => {
  assert.deepEqual((await call('GET', '/api/sports/teams?league=hockey/nhl')).map((t) => [t.id, t.name, t.color]), [
    ['BOS', 'Boston Bruins', undefined], ['TOR', 'Toronto Maple Leafs', undefined],
  ])
  assert.ok((await call('GET', '/api/sports/teams?league=mma/ufc')).error, 'fighters are no team')
  assert.ok((await call('GET', '/api/sports/teams?league=../../x')).error)
  await call('PATCH', '/api/me/prefs', { sportsTeams: ['hockey/nhl:TOR'] })
  assert.ok(isFavouriteGame(game('g', BOS, TOR, 0), ['hockey/nhl:TOR']))
  assert.ok(!isFavouriteGame(game('g', BOS, MTL, 0), ['hockey/nhl:TOR']))
  // A club is one in every competition; two leagues of another sport count their teams each for itself
  assert.equal(teamKey('soccer/eng.1', '9'), teamKey('soccer/uefa.champions', '9'))
  assert.notEqual(teamKey('football/nfl', '9'), teamKey('football/college-football', '9'))
})

test('a programme somebody looks at: TMDB says what film it is, once, and nothing when in doubt', async () => {
  const ask = (title, minutes) =>
    call('GET', `/api/tmdb/programme?title=${encodeURIComponent(title)}&minutes=${minutes}`)
  const film = await ask('The Long Night (2019)', 110)
  assert.deepEqual(
    [film.kind, film.tmdbId, film.title, film.year, film.overview, film.genres, film.vote],
    ['movie', 77, 'The Long Night', '2019', 'It gets late.', ['Drama'], 7.4]
  )
  assert.ok(film.poster.endsWith('/long.jpg'))
  assert.deepEqual(film.cast.map((c) => [c.name, c.character]), [['Ada Example', 'Night'], ['Ben Sample', undefined]])
  assert.equal(film.here, undefined, 'it is not among the movies here')
  // Looked at again, by whoever: what was kept answers
  const n = [searched.length, details.length]
  assert.equal((await ask('New: The Long Night', 120)).tmdbId, 77)
  assert.deepEqual([searched.length, details.length], n)
  // Half an hour of that name is not the film, and what TMDB doesn't know is nothing
  assert.equal(await ask('The Long Night', 30), null)
  assert.equal(await ask('Nobody Knows This', 90), null)
  assert.equal(await ask('Paid Programming', 90), null)
  assert.equal(await ask('', 90), null)
})
