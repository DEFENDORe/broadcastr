// What the server tells its pages by itself (src/http/events.ts): a page that reads nothing more is not kept
// everything for, and one whose sign-in has ended is told nothing more.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-events-'))
const out = join(dir, 'events.mjs')
buildSync({
  entryPoints: [join(root, 'packages/server/src/http/events.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
})
const { EventBus } = await import(pathToFileURL(out).href)
rmSync(dir, { recursive: true, force: true })

const HELLO = { type: 'hello', serverId: 's', version: '1' }

/** A page's connection: what was written to it, how much of that still waits, and how it ended */
function page () {
  const res = {
    said: [],
    writableLength: 0,
    ended: '',
    closed: () => undefined,
    writeHead () {},
    write (text) {
      if (res.ended) throw new Error('written to after it was ' + res.ended)
      res.said.push(...text.split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)).type))
    },
    on (what, fn) { if (what === 'close') res.closed = fn },
    end () { res.ended = 'ended' },
    destroy () { res.ended = 'destroyed' },
  }
  return res
}

test('a page that reads nothing more is hung up on, and the others hear everything', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const bus = new EventBus(() => true)
  const gone = []
  bus.onClients = (c, open) => { if (!open) gone.push(c.userId) }
  const [stuck, fine] = [page(), page()]
  bus.attach(stuck, 'kim', HELLO, { token: 'a' })
  bus.attach(fine, 'lee', HELLO, { token: 'b' })
  bus.send({ type: 'tuners' })
  // A megabyte waits for the one whose TV froze
  stuck.writableLength = 1024 * 1024 + 1
  bus.send({ type: 'tuners' })
  bus.send({ type: 'tuners' })
  assert.equal(stuck.ended, 'destroyed')
  assert.deepEqual(stuck.said, ['hello', 'tuners'])
  assert.deepEqual(fine.said, ['hello', 'tuners', 'tuners', 'tuners'])
  assert.equal(bus.count, 1)
  // (its connection closes a moment later: whoever keeps track of the pages hears of it then, once)
  stuck.closed()
  assert.deepEqual(gone, ['kim'])
  bus.close()
})

test('a sign-in that has ended hears nothing more', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const good = new Set(['a', 'b'])
  const bus = new EventBus((token) => good.has(token))
  const [kim, lee] = [page(), page()]
  bus.attach(kim, 'kim', HELLO, { token: 'a' })
  bus.attach(lee, 'lee', HELLO, { token: 'b' })
  t.mock.timers.tick(25_000)
  assert.deepEqual([kim.ended, lee.ended], ['', ''])
  // Kim got a new password on another device
  good.delete('a')
  bus.send({ type: 'toast', text: 'For Kim' }, 'kim')
  t.mock.timers.tick(25_000)
  assert.equal(kim.ended, 'ended')
  assert.deepEqual(kim.said, ['hello', 'ping', 'toast'], 'within half a minute')
  bus.send({ type: 'toast', text: 'For Kim' }, 'kim')
  assert.deepEqual(lee.said, ['hello', 'ping', 'ping'])
  assert.equal(lee.ended, '')
  bus.close()
})
