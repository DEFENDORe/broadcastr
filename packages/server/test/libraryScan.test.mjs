// What a scan of a library's folders (src/library/library.ts) and the reading of a media server
// (src/library/servers.ts) must not do: take a drive that goes away in the middle for deleted films, or go on
// putting titles in for a library or a server that was removed meanwhile. The real code and a real database, with
// folders that are made to fail at the moment that matters.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import fsp from 'node:fs/promises'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join, dirname, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-scan-'))
const out = join(dir, 'scan.mjs')
buildSync({
  stdin: {
    contents: `export { MediaLibrary } from './library/library'; export { MediaServers } from './library/servers'
      export { Db } from './db/sqlite'; export { json } from './library/client'`,
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
})
const { MediaLibrary, MediaServers, Db, json } = await import(pathToFileURL(out).href)

const db = new Db(join(dir, 'test.db'))
const app = {
  db,
  serverId: 'test',
  log () {},
  changed () {},
  reads () {},
  importsChanged () {},
  invalidateSources () {},
  auth: { sign: () => 'signed' },
}
const library = new MediaLibrary(app, {})
const servers = new MediaServers(app)
after(() => {
  library.close()
  servers.close()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** What the code under test reads folders and files with, for as long as `during` runs */
async function withFiles (patch, during) {
  const real = { ...fsp }
  Object.assign(fsp, patch(real))
  syncBuiltinESMExports()
  try { return await during() } finally {
    Object.assign(fsp, real)
    syncBuiltinESMExports()
  }
}
const count = (table, where, ...params) => db.get(`SELECT count(*) n FROM ${table} WHERE ${where}`, ...params).n
const films = (id) => db.all('SELECT name FROM movies WHERE source_id = ? ORDER BY name', 'lib:' + id).map((m) => m.name)

/** A library of three films, each in a folder of its own, that nothing watches */
function threeFilms (id) {
  const root = join(dir, id)
  for (const name of ['A Film (2001)', 'B Film (2002)', 'C Film (2003)']) {
    mkdirSync(join(root, name), { recursive: true })
    writeFileSync(join(root, name, name + '.mkv'), 'not really a film')
  }
  const lib = { id, name: 'Films', kind: 'movies', paths: [root], enabled: true, watch: false }
  db.run('INSERT INTO libraries (id, data) VALUES (?, ?)', id, JSON.stringify(lib))
  return root
}

for (const leaves of ['nothing', 'an empty folder']) {
  test(`a drive that goes away while its folders are looked through takes no titles with it (it leaves ${leaves})`, async () => {
    const id = leaves === 'nothing' ? 'gone' : 'empty'
    const root = threeFilms(id)
    await library.scan(id)
    assert.deepEqual(films(id), ['A Film', 'B Film', 'C Film'])

    // The first film's folder is read; then the drive is gone, and every other folder with it
    let folders = 0
    await withFiles((real) => ({
      readdir: (path, ...more) => {
        if (String(path).startsWith(root + sep) && ++folders === 2) {
          renameSync(root, root + '-away')
          if (leaves !== 'nothing') mkdirSync(root)
        }
        return real.readdir(path, ...more)
      },
    }), () => library.scan(id))
    assert.ok(folders >= 2, 'it went in the middle')
    assert.deepEqual(films(id), ['A Film', 'B Film', 'C Film'])
    assert.match(library.get(id).status, /can't be reached/)

    // Back again: all is as it was, and nothing is said any more
    if (leaves !== 'nothing') rmSync(root, { recursive: true })
    renameSync(root + '-away', root)
    await library.scan(id)
    assert.deepEqual(films(id), ['A Film', 'B Film', 'C Film'])
    assert.equal(library.get(id).status, undefined)

    // A folder that is really gone, with the rest still there, is a film that was deleted
    rmSync(join(root, 'B Film (2002)'), { recursive: true })
    await library.scan(id)
    assert.deepEqual(films(id), ['A Film', 'C Film'])
  })
}

test('a file that is listed but cannot be looked at keeps its title, also in a library nothing watches', async () => {
  const root = threeFilms('listed')
  await library.scan('listed')
  const lost = join(root, 'B Film (2002)', 'B Film (2002).mkv')
  await withFiles((real) => ({
    stat: (path, ...more) => path === lost
      ? Promise.reject(Object.assign(new Error('no such file'), { code: 'ENOENT' }))
      : real.stat(path, ...more),
  }), () => library.scan('listed'))
  assert.deepEqual(films('listed'), ['A Film', 'B Film', 'C Film'])
  assert.equal(count('library_files', 'library_id = ?', 'listed'), 3)
  // (one that isn't listed any more is gone, as ever)
  rmSync(lost)
  await library.scan('listed')
  assert.deepEqual(films('listed'), ['A Film', 'C Film'])
})

test('a library removed while it is looked through for the first time leaves nothing behind', async () => {
  threeFilms('removed')
  let read = 0
  await withFiles((real) => ({
    // (the second film is being read: the first is in already)
    readFile: (path, ...more) => {
      if (String(path).endsWith('.nfo') && ++read === 3) library.remove('removed')
      return real.readFile(path, ...more)
    },
  }), () => library.scan('removed'))
  assert.ok(read >= 3 && read <= 4, `it stopped there (${read})`)
  assert.equal(library.get('removed'), undefined)
  for (const [table, where] of [
    ['movies', 'source_id = ?'], ['groups', 'source_id = ?'], ['series', 'source_id = ?'],
  ]) assert.equal(count(table, where, 'lib:removed'), 0, table)
  assert.equal(count('library_files', 'library_id = ?', 'removed'), 0)
})

test('a media server removed while it is read for the first time leaves nothing behind', async () => {
  const id = 'plex1'
  const sid = 'srv:' + id
  const server = { id, name: 'Attic', type: 'plex', url: 'http://media.test', token: 't', enabled: true }
  db.run('INSERT INTO media_servers (id, data) VALUES (?, ?)', id, JSON.stringify(server))
  const asked = []
  const film = (n) => ({ id: String(n), name: `Film ${n}`, file: `/parts/${n}/file.mkv`, ext: 'mkv', tmdbId: n })
  servers.client = () => ({
    sections: async () => [
      { key: '1', name: 'Films', kind: 'movies' }, { key: '2', name: 'More films', kind: 'movies' },
      { key: '3', name: 'Shows', kind: 'tv' },
    ],
    movies: async (sec) => {
      asked.push(sec.name)
      if (sec.name === 'More films') servers.remove(id)
      return [film(sec.key + '1'), film(sec.key + '2')]
    },
    shows: async (sec) => { asked.push(sec.name); return [] },
    episodes: async (sec) => { asked.push(sec.name); return [] },
  })
  await servers.sync(id)
  assert.deepEqual(asked, ['Films', 'More films'], 'and it is asked nothing more')
  assert.equal(servers.get(id), undefined)
  for (const table of ['movies', 'series', 'groups']) assert.equal(count(table, 'source_id = ?', sid), 0, table)
  assert.equal(count('art', 'id LIKE ?', sid + ':%'), 0, 'nor what it said about its films')
})

test('a media server behind a login of its own is signed in to, and no error names that login', async () => {
  const asked = []
  const web = createServer((req, res) => {
    asked.push([req.method, req.headers.authorization, req.headers['content-type']])
    res.end('{"id":1}')
  })
  await new Promise((r) => web.listen(0, '127.0.0.1', r))
  const at = `http://me:s3cret@127.0.0.1:${web.address().port}/pins`
  assert.deepEqual(await json(at, {}, { body: '{}' }), { id: 1 })
  assert.deepEqual(asked, [['POST', 'Basic ' + Buffer.from('me:s3cret').toString('base64'), 'application/json']])
  web.closeAllConnections()
  await new Promise((r) => web.close(r))
  for (const init of [{}, { body: '{}' }]) {
    await assert.rejects(json(at, {}, init), (e) => /refused the connection/.test(e.message) && !/s3cret/.test(e.message))
  }
})
