// A media server an admin chose from outside the home (src/library/servers.ts): each later reading of it, its pictures
// and what it says of intros are asked for on the internet only, as they were when it was saved.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-servers-'))
const out = join(dir, 'servers.mjs')
buildSync({
  stdin: {
    contents: "export { MediaServers } from './library/servers'\nexport { Db } from './db/sqlite'",
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { MediaServers, Db } = await import(pathToFileURL(out).href)

test('chosen from outside, a media server never leads into the home network, however often it is read', async (t) => {
  const asked = []
  const device = createServer((req, res) => {
    asked.push(new URL(req.url, 'http://x').pathname)
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ MediaContainer: { friendlyName: 'Attic', Directory: [] } }))
  })
  await new Promise((resolve) => device.listen(0, '127.0.0.1', resolve))
  const db = new Db(join(dir, 'test.db'))
  const app = {
    db, serverId: 'x', reads () {}, invalidateSources () {}, changed () {}, importsChanged () {}, log () {},
    auth: { sign: () => 'sig', verify: () => true },
  }
  const servers = new MediaServers(app)
  t.after(() => { servers.close(); device.close(); db.close(); rmSync(dir, { recursive: true, force: true }) })
  const url = `http://127.0.0.1:${device.address().port}`
  const settled = async () => { while (servers.syncing.size) await new Promise((r) => setTimeout(r, 10)) }

  // (being asked for the first time is held to that by the request itself: api/routes/library.ts)
  const s = await servers.save({ type: 'plex', url, token: 'x', publicOnly: true })
  await settled()
  asked.length = 0
  await assert.rejects(servers.sync(s.id), /private network/i)
  assert.match(servers.get(s.id).status, /private network/i)
  await assert.rejects(servers.openImage(s.id, Buffer.from('/photo').toString('base64url'), 'sig'), /private network/i)
  await assert.rejects(servers.skips(`srv:${s.id}:1`), /private network/i)
  assert.deepEqual(asked, [])

  // Saved again at home it is read as ever
  await servers.save({ ...servers.get(s.id), publicOnly: undefined })
  await settled()
  asked.length = 0
  await servers.sync(s.id)
  assert.ok(asked.length > 0)
  assert.equal(servers.get(s.id).status, undefined)
})
