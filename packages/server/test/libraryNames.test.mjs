// What a file's name says (src/library/names.ts): a film's title and year, a show, its season and episode, what is no
// film at all, and what an .nfo beside it says.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const out = join(mkdtempSync(join(tmpdir(), 'broadcastr-names-')), 'names.mjs')
buildSync({
  entryPoints: [join(src, 'library/names.ts')], bundle: true, format: 'esm', platform: 'node', outfile: out,
  logLevel: 'silent',
})
const {
  discOf, idHints, isSample, movieNameOf, parseEpisodeName, parseMovieName, readNfo, seasonOf, showOf,
} = await import(pathToFileURL(out).href)

const film = (path, beside) => {
  const folder = dirname(path)
  const { title, year } = movieNameOf(folder === '.' ? '' : basename(folder), basename(path), beside)
  return `${title}|${year ?? ''}`
}

test('a film is called what its name says before the year, and a year may be part of the title', () => {
  for (const [path, is] of [
    ['The Matrix (1999)/The Matrix (1999).mkv', 'The Matrix|1999'],
    ['The.Matrix.1999.1080p.BluRay.x264.mkv', 'The Matrix|1999'],
    ['The.Matrix.1999.mkv', 'The Matrix|1999'],
    ['The.Matrix.1999/movie.mkv', 'The Matrix|1999'],
    ['Blade Runner 2049 (2017)/Blade Runner 2049 (2017).mkv', 'Blade Runner 2049|2017'],
    ['Blade.Runner.2049.2017.2160p.UHD.mkv', 'Blade Runner 2049|2017'],
    ['Blade Runner 2049.mkv', 'Blade Runner 2049|'],
    ['Wonder Woman 1984 (2020) - 1080p.mkv', 'Wonder Woman 1984|2020'],
    ['Death Race 2000 (1975).mkv', 'Death Race 2000|1975'],
    ['Class of 1999 (1990).mkv', 'Class of 1999|1990'],
    ['2001 A Space Odyssey (1968).mkv', '2001 A Space Odyssey|1968'],
    ['2001.A.Space.Odyssey.1968.mkv', '2001 A Space Odyssey|1968'],
    ['2012 (2009)/2012 (2009).mkv', '2012|2009'],
    ['1917.2019.1080p.mkv', '1917|2019'],
    ['1917.mkv', '1917|'],
    ['[2010] Inception.mkv', 'Inception|2010'],
    ['Thor.2011.mkv', 'Thor|2011'],
    ['Mr.Nice.mkv', 'Mr Nice|'],
    ["Charlotte's Web.mkv", "Charlotte's Web|"],
    ['Extended Family.mkv', 'Extended Family|'],
    ['Limited Partnership.mkv', 'Limited Partnership|'],
    ['Movie.Title.EXTENDED.mkv', 'Movie Title|'],
    ['Heat.1995.PROPER.DVDRip.avi', 'Heat|1995'],
    ['Space.Film.WEB.h264-GRP.mkv', 'Space Film|'],
    ['Avatar {edition-Extended}.mkv', 'Avatar|'],
    ['Avatar {tmdb-19995}.mkv', 'Avatar|'],
    ['Avatar (2009) [tmdbid-19995].mkv', 'Avatar|2009'],
    ['[YTS] Dune Part Two (2024) [1080p].mkv', 'Dune Part Two|2024'],
    ['Spider-Man.No.Way.Home.2021.mkv', 'Spider-Man No Way Home|2021'],
    ['Movie 43 (2013).mkv', 'Movie 43|2013'],
    ['10 Cloverfield Lane (2016).mkv', '10 Cloverfield Lane|2016'],
    ['[REC] (2007)/[REC] (2007).mkv', '[REC]|2007'],
    ['[REC].2007.1080p.BluRay.mkv', '[REC]|2007'],
    ['[REC] 2 (2009) [1080p].mkv', '[REC] 2|2009'],
  ]) assert.equal(film(path), is, path)
})

test("a folder with a year is a film's own, unless it is for sorting them", () => {
  for (const [path, is, beside] of [
    ['1999/The Matrix.mkv', 'The Matrix|'],
    ['1999/Fight Club (1999).mkv', 'Fight Club|1999'],
    ['1990s/Speed.mkv', 'Speed|'],
    ['Harry Potter Collection (2001-2011)/Harry Potter and the Goblet of Fire (2005).mkv',
      'Harry Potter and the Goblet of Fire|2005'],
    ['Best of 2010/Inception (2010).mkv', 'Inception|2010', ['Inception (2010).mkv', 'Toy Story 3 (2010).mkv']],
    ['Oscars 2020/Parasite (2018).mkv', 'Parasite|2018'],
    // (what is in a film's own folder may be called anything)
    ['Alien (1979)/film.mkv', 'Alien|1979'],
    ['Amelie (2001)/Le Fabuleux Destin (2001).mkv', 'Amelie|2001'],
    ['Alien (1979)/Alien.1980.Extended.mkv', 'Alien|1979'],
  ]) assert.equal(film(path, beside), is, path)
})

const episode = (path) => {
  const e = parseEpisodeName(path)
  return e ? `${e.season}x${e.episode}${e.episodeEnd ? '-' + e.episodeEnd : ''}|${e.title ?? ''}` : null
}

test('season and episode, by the name or by the folder it is in', () => {
  for (const [path, is] of [
    ['Show (2005)/Season 01/Show (2005) - S01E01 - Rose.mkv', '1x1|Rose'],
    ['Show/Season 1/Show.S01E02E03.720p.mkv', '1x2-3|'],
    ['Show/Season 1/Show.S01E02E03E04.Three.Parter.mkv', '1x2-4|Three Parter'],
    ['Show/Season 1/Show - S01E02-S01E03 - Two Parter.mkv', '1x2-3|Two Parter'],
    ['Show/Season 1/Show - S01E02-03 - Two Parter.mkv', '1x2-3|Two Parter'],
    ['Show/Season 1/Show - 1x02-1x03 - Two Parter.mkv', '1x2-3|Two Parter'],
    ['Show/Season 1/Show.S01E02-100.Miles.mkv', '1x2|100 Miles'],
    ['Show/Season 1/Show.S01E05-02.mkv', '1x5|02'],
    ['Show/Season 1/Show - s01e02-e03 - Two Parter.mkv', '1x2-3|Two Parter'],
    ['Show/Season 1/Show - S01E02-1080p.mkv', '1x2|'],
    ['Show/Season 1/Show.S01E05-720p.WEB-DL.mkv', '1x5|'],
    ['Show/Season 1/Show.S01.E04.mkv', '1x4|'],
    ['Show/Season 4/Show - 4x16 - Above and Below.mkv', '4x16|Above and Below'],
    ['Show/Season 1/Show Season 1 Episode 9.mkv', '1x9|'],
    ['Show/Season 2/Show - 05 - Title.mkv', '2x5|Title'],
    ['Show/Season 2/05 - Title.mkv', '2x5|Title'],
    ['Show/Season 2/05 - 12 Angry Men.mkv', '2x5|12 Angry Men'],
    ['Show/Season 2/03 - 11.mkv', '2x3|11'],
    ['Show/Season 2/Show Episode 5.mkv', '2x5|'],
    ['Show/Season 2/Show Ep05.mkv', '2x5|'],
    ['Show/Season 02 (2009)/05 Title.mkv', '2x5|Title'],
    ['Show/Season 1/Disc 1/Show - 03.mkv', '1x3|'],
    ['Show/Temporada 1/05.mkv', '1x5|'],
    ['Show/S2/Show.E03.mkv', '2x3|'],
    ['Show/Specials/01 - Making of.mkv', '0x1|Making of'],
    ['Show/Show Part 1.mkv', '1x1|'],
    ['Frieren/[SubsPlease] Frieren - 12 (1080p) [ABCD1234].mkv', '1x12|'],
    ['One Piece/[Erai-raws] One Piece - 1071 [1080p].mkv', '1x1071|'],
    ['Bleach (Season 2)/[G] Bleach - 21v2 [1080p].mkv', '2x21|'],
    ['Naruto/Naruto 101.mkv', '1x101|'],
    ['The Daily Show/2024/The Daily Show - 2024-03-05 - Guest.mkv', '2024x305|Guest'],
    ['The Daily Show/The Daily Show 2024 03 05.mkv', '2024x305|'],
    ['Show/Season 1/Show S01E05 - Web of Lies.mkv', '1x5|Web of Lies'],
    ['Show/Season 1/Show S01E06 - Internal Affairs.1080p.WEB.h264.mkv', '1x6|Internal Affairs'],
    ['Show/Season 1/Show S01E07 - The Proper Study.mkv', '1x7|The Proper Study'],
    ['Show/Season 1/Title Without Number.mkv', null],
    // (a season that is a year)
    ['MythBusters/Season 2003/MythBusters - S2003E02 - Jet Car.mkv', '2003x2|Jet Car'],
    ['MythBusters/Season 2003/02 - Jet Car.mkv', '2003x2|Jet Car'],
    ['MythBusters.S2003.1080p/MythBusters.S2003E02E03.mkv', '2003x2-3|'],
    ['Show/2x05.mkv', '2x5|'],
    ['Show/2x05 - Title.mkv', '2x5|Title'],
    ['Show/1920x1080.mkv', null],
  ]) assert.equal(episode(path), is, path)
  assert.equal(seasonOf('Show/Season 3/Title Without Number.mkv'), 3)
  assert.equal(seasonOf('Show/Title.mkv'), undefined)
})

test('which show a file is of', () => {
  const show = (path) => {
    const { key, name, depth } = showOf(path, '/media/Bluey')
    return `${key}|${parseMovieName(name).title}|${depth}`
  }
  for (const [path, is] of [
    ['Breaking.Bad/Season 1/Breaking.Bad.S01E01.mkv', 'Breaking.Bad|Breaking Bad|1'],
    ['The.Wire/S01/The.Wire.S01E01.720p.mkv', 'The.Wire|The Wire|1'],
    ['Severance.S01.1080p.WEB-DL-NTb/Severance.S01E01.mkv', 'Severance|Severance|1'],
    ['Severance.S02E03.1080p.WEB.h264-GRP/severance.s02e03.mkv', 'Severance|Severance|1'],
    ['Severance/Season 2/Severance - S02E01.mkv', 'Severance|Severance|1'],
    ['[Judas] Vinland Saga (Season 2)/[Judas] Vinland Saga - S02E05.mkv', 'Vinland Saga|Vinland Saga|1'],
    ['Kids/Bluey/Season 1/Bluey - S01E01.mkv', 'Kids/Bluey|Bluey|2'],
    ['Star Wars/Star Wars Rebels/Season 2/Star Wars Rebels - S02E01.mkv', 'Star Wars/Star Wars Rebels|Star Wars Rebels|2'],
    // (a folder between that is no show)
    ['Show/1080p/Season 1/S01E01.mkv', 'Show|Show|1'],
    ['Show/Complete Series/Season 1/S01E01.mkv', 'Show|Show|1'],
    ['Show Name {tvdb-12345}/Season 1/Show Name - S01E01.mkv', 'Show Name {tvdb-12345}|Show Name|1'],
    ['Bluey.S01E01.mkv', 'Bluey|Bluey|0'],
    // (the library's folder is the show itself)
    ['Season 1/01 - Pilot.mkv', 'Bluey|Bluey|0'],
    ['24/Season 1/24 - S01E01.mkv', '24|24|1'],
    ['1923/Season 1/1923 - S01E01.mkv', '1923|1923|1'],
    ['MythBusters/Season 2003/MythBusters - S2003E01.mkv', 'MythBusters|MythBusters|1'],
  ]) assert.equal(show(path), is, path)
})

test('extras by the names Plex and Jellyfin have for them are left out, titles with those words are not', () => {
  for (const p of [
    'Alien (1979)/Alien (1979)-scene.mkv', 'Alien (1979)/Alien (1979)-clip.mkv', 'Alien (1979)/Alien (1979)-other.mkv',
    'Alien (1979)/Alien (1979)-deletedscene.mkv', 'Alien (1979)/Scenes/one.mkv', 'Alien (1979)/Other/one.mkv',
    'Alien (1979)/backdrops/one.mp4', 'Alien (1979)/clips/one.mp4',
  ]) assert.equal(isSample(p), true, p)
  for (const p of ['Crime-Scene.mkv', 'English/Other/Some Film (2001).mkv', 'Clips/A Film (2001).mkv']) {
    assert.equal(isSample(p), false, p)
  }
  assert.equal(isSample('Show/Other/one.mkv', true), true)
  assert.equal(isSample('Kids/Other/Bluey/Season 1/01.mkv', true), false)
})

test('the pieces of a copied disc, and ids in names', () => {
  assert.equal(discOf('Film (1999)/BDMV/STREAM/00001.m2ts'), 'Film (1999)')
  assert.equal(discOf('Films/Film (1999)/VIDEO_TS/VTS_01_1.VOB'), 'Films/Film (1999)')
  assert.equal(discOf('Film (1999)/film.mkv'), undefined)
  assert.equal(idHints('Avatar (2009) {tmdb-19995}/a.mkv').tmdb, 19995)
})

test('an .nfo of today: ratings in a list, a season 0, and signs written as numbers', () => {
  const nfo = readNfo(`<?xml version="1.0"?><episodedetails><title>L&#039;&#xE9;t&#233; &amp;amp; it&apos;s</title>
    <season>0</season><episode>7</episode><plot><![CDATA[A & b]]></plot><ratings><rating name="imdb" max="10"><value>8.4</value>
    </rating><rating name="x" default="true"><value>7.1</value></rating></ratings></episodedetails>`)
  assert.deepEqual(
    [nfo.title, nfo.season, nfo.episode, nfo.plot, nfo.rating], ["L'\u00e9t\u00e9 &amp; it's", 0, 7, 'A & b', 7.1]
  )
  assert.equal(readNfo('<movie><rating>6.5</rating><season>-1</season></movie>').rating, 6.5)
  assert.equal(readNfo('<movie><season>-1</season></movie>').season, undefined)
})

test('an .nfo with nothing but beginnings in it is read in no time', () => {
  // (they come along with downloads, and everything that plays waits for whoever reads one)
  for (const piece of ['<title>', '<title ', '<uniqueid ', '<uniqueid type="tmdb"', '<title></titl']) {
    const began = performance.now()
    readNfo(piece.repeat(60_000))
    const ms = Math.round(performance.now() - began)
    assert.ok(ms < 1500, `${piece} took ${ms} ms`)
  }
})
