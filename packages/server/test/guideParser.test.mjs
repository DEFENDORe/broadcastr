// Guides and playlists as providers really write them (core/src/import): letters XML doesn't allow, texts put in as
// they are, other alphabets and other encodings, a line that never ends. One bad letter costs itself, not the guide;
// a guide that breaks off is still broken.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'

const dir = mkdtempSync(join(tmpdir(), 'bcr-guides-'))
buildSync({
  stdin: {
    contents: `export { XmltvParser } from '../../core/src/import/XmltvParser'
      export { M3uParser } from '../../core/src/import/M3uParser'
      export { channelNames, epgChannelNames } from '../../core/src/lib/epgMatch'
      export { Db } from './db/sqlite'
      export { importXmltv } from './import/xmltv'`,
    resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
  },
  bundle: true, format: 'esm', platform: 'node', outfile: join(dir, 'lib.mjs'), logLevel: 'silent',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
})
const {
  XmltvParser, M3uParser, channelNames, epgChannelNames, Db, importXmltv,
} = await import(pathToFileURL(join(dir, 'lib.mjs')).href)
const dbs = []
after(() => { for (const db of dbs) db.close(); rmSync(dir, { recursive: true, force: true }) })

const stamp = (hours) =>
  new Date(Date.now() + hours * 3600_000).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000'
const show = (title, more = '', n = 0) =>
  `<programme start="${stamp(n)}" stop="${stamp(n + 1)}" channel="a"><title>${title}</title>${more}</programme>`
const guide = (inside, head = '<?xml version="1.0" encoding="UTF-8"?>') => `${head}<tv>${inside}</tv>`

/** What a parser makes of these bytes, handed over so many at a time */
async function parse (bytes, size = bytes.length) {
  const all = Buffer.from(bytes)
  let at = 0
  const stream = new ReadableStream({
    pull (c) { if (at >= all.length) c.close(); else { c.enqueue(new Uint8Array(all.subarray(at, at + size))); at += size } },
  })
  const parser = new XmltvParser(stream, 0, true)
  const found = [], channels = []
  await new Promise((resolve, reject) => {
    parser.on('programme', (p) => found.push(p))
    parser.on('channel', (c) => channels.push(c))
    parser.on('done', resolve)
    parser.on('error', reject)
    parser.Parse()
  })
  return { found, channels, titles: found.map((p) => p.title) }
}

test('a letter that isn’t allowed costs itself and nothing else', async () => {
  const cases = [
    ['Tom & Jerry', 'Tom & Jerry'], ['Tom &amp; Jerry', 'Tom & Jerry'], ['A&nbsp;B', 'A\u00a0B'],
    ['Caf&eacute; &ndash; &Eacute;t&eacute;', 'Café – Été'], ['A\x08B\x1f', 'AB'], ['A&#8;B&#x1F;', 'AB'],
    ['&#233;&#xE9;&#128512;', 'éé😀'], ['&#55357;x', 'x'], ['Law < Order', 'Law < Order'], ['1<2', '1<2'],
    ['&unknown; &', '&unknown; &'], ['R&D; &c.', 'R&D; &c.'], ['a &lt;b&gt; c', 'a <b> c'],
  ]
  const { titles } = await parse(guide(cases.map(([t], i) => show(t, '', i)).join('')))
  assert.deepEqual(titles, cases.map(([, t]) => t))
  // An address with an "&" in it, as they are everywhere
  const { found } = await parse(guide(show('x', '<icon src="http://i.example/p?a=1&b=2&amp;c=3"/>')))
  assert.equal(found[0].icon, 'http://i.example/p?a=1&b=2&c=3')
})

test('a text put in as it is (CDATA) is a text', async () => {
  const { found, channels } = await parse(guide(
    '<channel id="a"><display-name><![CDATA[Arts & More]]></display-name></channel>'
    + show('<![CDATA[News & <b>more</b>]]>', '<desc>Before <![CDATA[ in & ]]> after</desc>')
    + show('<![CDATA[]]>') + show('<![CDATA[a &amp; b]]>')
  ))
  assert.equal(channels[0]['display-name'][0].value, 'Arts & More')
  assert.deepEqual(found.map((p) => p.title), ['News & <b>more</b>', '', 'a &amp; b'])
  assert.equal(found[0].description, 'Before  in &  after')
})

test('it is the same however the guide is cut up on its way', async () => {
  const text = guide(show('<![CDATA[A & é]]] ]]>') + show('Ü &amp; &eacute; & ö &nbsp; 😀') + show('1 < 2'))
  const whole = (await parse(text)).titles
  assert.deepEqual(whole, ['A & é]]] ', 'Ü & é & ö \u00a0 😀', '1 < 2'])
  for (const size of [1, 2, 3, 5, 7, 11, 64]) assert.deepEqual((await parse(text, size)).titles, whole, `by ${size}`)
})

test('a guide that breaks off is still an error', async () => {
  const text = guide(show('One') + show('Two'))
  await assert.rejects(parse(text.slice(0, -30)), /unclosed/)
  await assert.rejects(parse(text.replace('</title>', '')))
  await assert.rejects(parse(guide(show('<![CDATA[never closed')), 16))
  await assert.rejects(parse(guide(show('<![CDATA[' + 'x'.repeat(6 << 20))), 1 << 16))
  // …as is one that makes more of itself each time it is read
  const bomb = '<!DOCTYPE tv [<!ENTITY a "ha"><!ENTITY b "&a;&a;&a;">]>'
  assert.deepEqual((await parse(guide(show('&b;'), bomb))).titles, ['&b;'])
})

test('guides that aren’t in UTF-8', async () => {
  const latin = (head) => Buffer.from(guide(show('Café Zürich') + show('Élan'), head), 'latin1')
  for (const head of ['<?xml version="1.0" encoding="ISO-8859-1"?>', '<?xml version="1.0"?>', undefined]) {
    for (const size of [1 << 16, 50]) {
      assert.deepEqual((await parse(latin(head), size)).titles, ['Café Zürich', 'Élan'], `${head}, by ${size}`)
    }
  }
  // Cyrillic, by the name the guide gives it
  const cyrillic = Buffer.concat([
    Buffer.from('<?xml version="1.0" encoding="windows-1251"?><tv>' + show('#') + '</tv>'),
  ])
  const at = cyrillic.indexOf('#')
  const bytes = Buffer.concat([cyrillic.subarray(0, at), Buffer.from([0xcd, 0xee, 0xe2, 0xee]), cyrillic.subarray(at + 1)])
  assert.deepEqual((await parse(bytes)).titles, ['Ново'])
  const wide = Buffer.from('\ufeff' + guide(show('Žluťoučký'), '<?xml version="1.0" encoding="UTF-16"?>'), 'utf16le')
  for (const size of [4096, 7]) assert.deepEqual((await parse(wide, size)).titles, ['Žluťoučký'])
  // UTF-8 that says it is something else is UTF-8, and a text cut in the middle of a letter doesn't change the rest
  assert.deepEqual((await parse(guide(show('Café'), '<?xml version="1.0" encoding="ISO-8859-1"?>'))).titles, ['Café'])
  const cut = Buffer.concat([Buffer.from('<tv>' + show('Müller') + '<programme start="20260101" channel="a"><title>Caf'),
    Buffer.from([0xc3]), Buffer.from('</title></programme>' + show('Größe') + '</tv>')])
  assert.deepEqual((await parse(cut)).titles, ['Müller', 'Caf\ufffd', 'Größe'])
})

const items = (bytes, size = 4096) => new Promise((resolve, reject) => {
  const all = Buffer.from(bytes)
  const found = []
  let at = 0
  const parser = new M3uParser(new ReadableStream({
    pull (c) { if (at >= all.length) c.close(); else { c.enqueue(new Uint8Array(all.subarray(at, at + size))); at += size } },
  }))
  parser.on('items', (list) => found.push(...list))
  parser.on('done', () => resolve(found.map((i) => i.title)))
  parser.on('error', reject)
})
test('playlists that aren’t in UTF-8, and one that is no playlist', async () => {
  const list = '#EXTM3U\r\n' + ['Télé 1', 'Österreich', 'Plain'].map((n) => `#EXTINF:-1,${n}\r\nhttp://x/${n.length}\r\n`).join('')
  for (const size of [4096, 1, 9]) {
    assert.deepEqual(await items(Buffer.from(list, 'latin1'), size), ['Télé 1', 'Österreich', 'Plain'], `by ${size}`)
    assert.deepEqual(await items(list, size), ['Télé 1', 'Österreich', 'Plain'], `UTF-8, by ${size}`)
  }
  // (joined up with every piece, a line like that took minutes, and longer the longer it was)
  const began = Date.now()
  await assert.rejects(items('#EXTM3U\n#EXTINF:-1,' + 'x'.repeat(48 << 20), 16_384), /never ends/)
  await assert.rejects(items('x'.repeat(48 << 20), 16_384), /Not a valid M3U/)
  assert.ok(Date.now() - began < 10_000)
})

test('channels in other alphabets aren’t all one because of a number', () => {
  const names = ['Россия 1', 'Матч 1', 'ΕΡΤ 1', 'قناة 1', 'テレビ 1', 'ช่อง 1']
  assert.equal(new Set(names.flatMap((n) => channelNames(n)[0])).size, names.length)
  for (const n of names) assert.ok(epgChannelNames('x', [n]).includes(channelNames(n + ' HD')[0]), n)
})

test('a guide on its way into the database', async () => {
  const db = new Db(join(dir, 'guide.db'))
  dbs.push(db)
  db.run("INSERT INTO channels (id, source_id, name, grp) VALUES ('c1', 's', 'Россия 1', 'RU')")
  const file = join(dir, 'guide.xml')
  const channel = '<channel id="a"><display-name>Россия 1</display-name></channel>'
    + '<channel id="b"><display-name>Матч 1</display-name></channel>'
  // (as many as take several goes to write, some of them of a channel nobody has)
  const many = Array.from({ length: 2600 }, (_, i) => show(`<![CDATA[No. ${i} & more]]>`, '', i / 20)).join('')
  writeFileSync(file, guide(channel + many + many.replaceAll('channel="a"', 'channel="b"')))
  const told = []
  const report = { progress () {}, patchEpg () {}, changed: (t) => told.push(t.join()) }
  const read = (more) => importXmltv(db, { id: 'g', name: 'G', filePath: file, ...more }, report, { keepDays: 8 })
  assert.equal((await read()).programmes, 2600)
  const titles = () => db.all('SELECT title FROM programmes ORDER BY id').map((r) => r.title)
  assert.deepEqual(titles(), Array.from({ length: 2600 }, (_, i) => `No. ${i} & more`))
  assert.deepEqual(told, ['programmes,epg', 'programmes,epg'])
  // Read again: that channels may have another guide is only said once it is all here
  told.length = 0
  await read({ lastSync: Date.now() })
  assert.equal(titles().length, 2600)
  assert.deepEqual(told, ['programmes', 'programmes,epg'])
  // One that breaks off leaves the one there was
  writeFileSync(file, guide(channel + many).slice(0, -40))
  await assert.rejects(read({ lastSync: 1 }))
  assert.equal(titles().length, 2600)
})

test('a guide that breaks off on a slow computer leaves nothing behind', async (t) => {
  const db = new Db(join(dir, 'slow.db'))
  dbs.push(db)
  db.run("INSERT INTO channels (id, source_id, name, grp) VALUES ('c1', 's', 'One', 'G')")
  const file = join(dir, 'slow.xml')
  const channel = '<channel id="a"><display-name>One</display-name></channel>'
  const shows = (n) => Array.from({ length: n }, (_, i) => show(`No. ${i}`, '', i / 20)).join('')
  const report = { progress () {}, patchEpg () {}, changed () {} }
  const read = (more) => importXmltv(db, { id: 'g', name: 'G', filePath: file, ...more }, report, { keepDays: 8 })
  const count = () => db.get('SELECT COUNT(*) n FROM programmes').n
  writeFileSync(file, guide(channel + shows(100)))
  await read()
  assert.equal(count(), 100)
  // Every other look at the clock is a turn over: a few rows are written at a time, and the guide has broken off long
  // before all that was read of it is written
  let clock = performance.now()
  t.mock.method(performance, 'now', () => (clock += 30))
  writeFileSync(file, guide(channel + shows(2600)).slice(0, -40))
  await assert.rejects(read({ lastSync: 1 }))
  // (what still wrote then did so a moment later)
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(count(), 100)
})

test('a season without an episode is no episode, or a series rule takes all of it for one', async () => {
  const ep = async (...nums) => (await parse(guide(show('A', nums.map(([system, n]) =>
    `<episode-num system="${system}">${n}</episode-num>`).join(''))))).found[0].episodeNum
  assert.equal(await ep(['xmltv_ns', '1.4.0/1']), 'S2E5')
  assert.equal(await ep(['xmltv_ns', '.4.']), 'E5')
  assert.equal(await ep(['xmltv_ns', '1..']), undefined)
  assert.equal(await ep(['xmltv_ns', '1 . . '], ['onscreen', 'S02E07']), 'S2E7')
})

test('a programme without an end goes on until the next one of its channel', async () => {
  const db = new Db(join(dir, 'ends.db'))
  dbs.push(db)
  for (const c of ['a', 'b']) db.run('INSERT INTO channels (id, source_id, name, grp, tvg_id) VALUES (?, ?, ?, ?, ?)', c, 's', c, 'G', c)
  const file = join(dir, 'ends.xml')
  const at = (h, title, channel = 'a', end) =>
    `<programme start="${stamp(h)}"${end ? ` stop="${stamp(end)}"` : ''} channel="${channel}"><title>${title}</title></programme>`
  const read = async (...list) => {
    writeFileSync(file, guide(list.join('')))
    await importXmltv(db, { id: 'g', name: 'G', filePath: file }, { progress () {}, patchEpg () {}, changed () {} }, { keepDays: 8 })
    return Object.fromEntries(db.all('SELECT title, stop - start n FROM programmes').map((r) => [r.title, Math.round(r.n / 36e5 * 100) / 100]))
  }
  const list = [at(1, 'Film'), at(3, 'News'), at(3.5, 'Said', 'a', 4), at(4, 'Night'), at(20, 'Last')]
  const is = { Film: 2, News: 0.5, Said: 0.5, Night: 6, Last: 1 }
  assert.deepEqual(await read(...list), is)
  // …of its own channel, in whatever order they come
  assert.deepEqual(await read(at(1, 'Film'), at(1.5, 'Other', 'b'), ...list.slice(1)), { ...is, Other: 1 })
  assert.deepEqual(await read(...[...list].reverse()), is)
  // (two that begin together end together)
  assert.deepEqual(await read(at(1, 'One'), at(1, 'Two'), at(2.5, 'Next')), { One: 1.5, Two: 1.5, Next: 1 })
})
