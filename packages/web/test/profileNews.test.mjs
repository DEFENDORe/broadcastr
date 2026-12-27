// A profile's settings changed on another device, or by an admin: what this page takes over of it, and that it
// never undoes what was changed here meanwhile (backend/backend.ts, refreshMe).
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-news-'))
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
const entry = join(dir, 'all.ts')
writeFileSync(entry, `
  export { Backend } from ${JSON.stringify(join(src, 'backend/backend'))}
  export { appStore, settingsStore } from ${JSON.stringify(join(src, 'app/state'))}
  export { DEFAULT_PREFS } from '@broadcastr/core/prefs'
`)
const out = join(dir, 'all.mjs')
// (what looks at the browser, and what is only imported when it is needed, is left out)
const without = {
  name: 'without',
  setup (b) {
    b.onResolve({ filter: /^\.\/(device|events)$/ }, ({ path }) => ({ path, namespace: 'none' }))
    b.onResolve({ filter: /./ }, ({ kind, path }) => (kind === 'dynamic-import' ? { path, external: true } : undefined))
    b.onLoad({ filter: /./, namespace: 'none' }, () => ({
      contents: 'export const describeDevice = () => ({}); export const connectEvents = () => {}',
    }))
  },
}
await build({
  entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
  absWorkingDir: src, nodePaths: [join(src, '../../../node_modules')], plugins: [without],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
})
const { Backend, appStore, settingsStore, DEFAULT_PREFS } = await import(pathToFileURL(out).href)

const user = { id: 'u', name: 'Ann', role: 'user', kids: false, lastSeen: 1 }
let server, asked, answers
beforeEach(() => {
  server = { user, prefs: { ...DEFAULT_PREFS }, streamToken: 't', owner: false }
  asked = []
  answers = null
  settingsStore.set({ ...DEFAULT_PREFS })
  appStore.set({ user, streamToken: 't', versions: {} })
  globalThis.fetch = async (path, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined
    asked.push([init.method ?? 'GET', path, body])
    const said = JSON.stringify(path === '/api/me' ? server : [])
    if (answers) await answers(path)
    return new Response(said, { headers: { 'content-type': 'application/json' } })
  }
})
const versions = () => appStore.get().versions

test('hearing of its own change does nothing', async () => {
  let drawn = 0
  const off = settingsStore.subscribe(() => drawn++)
  const offApp = appStore.subscribe(() => drawn++)
  server.user = { ...user, lastSeen: 99 }
  await new Backend().refreshMe()
  off(); offApp()
  assert.equal(drawn, 0)
})

test('settings of another device are taken over, and the lists they change are fetched again', async () => {
  server.prefs = { ...DEFAULT_PREFS, hideAdult: true, sportsTeams: ['a'] }
  await new Backend().refreshMe()
  assert.deepEqual([settingsStore.get().hideAdult, settingsStore.get().sportsTeams], [true, ['a']])
  assert.equal(versions().channels, 1)
  server.prefs = { ...server.prefs, theme: 'light' }
  await new Backend().refreshMe()
  assert.equal(versions().channels, 1, 'a theme changes no list')
})

test('made a kids profile, everything it is shown is made anew', async () => {
  server.user = { ...user, kids: true, maxRating: 2 }
  await new Backend().refreshMe()
  assert.equal(appStore.get().user.kids, true)
  assert.deepEqual([versions().channels, versions().movies, versions().recordings], [1, 1, 1])
})

test('an answer older than what was changed here meanwhile is not taken', async () => {
  const b = new Backend()
  let go
  const held = new Promise((r) => { go = r })
  answers = (path) => (path === '/api/me' ? held : undefined)
  const hearing = b.refreshMe()
  const before = settingsStore.get()
  settingsStore.set({ lang: 'fr' })
  await b.savePrefs({ lang: 'fr' }, before)
  server.prefs = { ...DEFAULT_PREFS, lang: 'fr' }
  go()
  await hearing
  assert.equal(settingsStore.get().lang, 'fr')
  assert.equal(asked.filter(([, path]) => path === '/api/me').length, 2, 'and it was asked again')
})

test('what is heard while a change is on its way is asked for after it', async () => {
  const b = new Backend()
  let through
  const held = new Promise((r) => { through = r })
  answers = (path) => (path === '/api/me/prefs' ? held : undefined)
  const before = settingsStore.get()
  settingsStore.set({ lang: 'fr' })
  const saving = b.savePrefs({ lang: 'fr' }, before)
  await b.refreshMe()
  assert.equal(asked.length, 1)
  server.prefs = { ...DEFAULT_PREFS, lang: 'fr', theme: 'light' }
  through()
  await saving
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual([settingsStore.get().lang, settingsStore.get().theme], ['fr', 'light'])
})

test('of a list, only what was put in and taken out is sent', async () => {
  await new Backend().savePrefs(
    { sportsTeams: ['b', 'c'], spoilerFree: true }, { ...DEFAULT_PREFS, sportsTeams: ['a', 'b'] }
  )
  assert.deepEqual(asked[0], ['PATCH', '/api/me/prefs', {
    spoilerFree: true, lists: { sportsTeams: { add: ['c'], remove: ['a'] } },
  }])
})
