// What a device says it can play (src/player/caps.ts): HEVC only where a chip of its own decodes it, or on Apple's.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const built = buildSync({
  entryPoints: [fileURLToPath(new URL('../src/player/caps.ts', import.meta.url))],
  bundle: true, format: 'esm', write: false, logLevel: 'silent', external: ['mpegts.js', 'hls.js'],
})
const code = built.outputFiles[0].text
let n = 0

/** The kinds of HEVC a device says yes to. `chip`: what it says of its decoder; `plays`: of its video element */
async function hevc ({ platform, chip, media = () => true, plays = () => false }) {
  const about = { platform, userAgent: platform, mediaCapabilities: chip && { decodingInfo: chip } }
  Object.defineProperty(globalThis, 'navigator', { value: about, configurable: true })
  globalThis.window ??= globalThis
  globalThis.MediaSource = media && { isTypeSupported: media }
  const { clientCaps } = await import(`data:text/javascript,${encodeURIComponent(code)}//${++n}`)
  const video = { canPlayType: (t) => (plays(t) ? 'probably' : '') }
  const first = clientCaps(video).video.filter((v) => /hevc/.test(v))
  await new Promise((r) => setTimeout(r, 5))
  return { first, then: clientCaps(video).video.filter((v) => /hevc/.test(v)) }
}

test('off Apple only a chip counts, once it was asked', async () => {
  const yes = () => new Promise((r) => setTimeout(r, 1, { supported: true, powerEfficient: true }))
  assert.deepEqual(await hevc({ platform: 'Linux armv8l', chip: yes }), { first: [], then: ['hevc', 'hevc-10'] })
  const slowly = async () => ({ supported: true, powerEfficient: false })
  assert.deepEqual((await hevc({ platform: 'Win32', chip: slowly })).then, [], 'the processor would do it')
  const eight = async (q) => ({ supported: /hvc1\.1/.test(q.video.contentType), powerEfficient: true })
  assert.deepEqual((await hevc({ platform: 'Win32', chip: eight })).then, ['hevc'])
  assert.deepEqual((await hevc({ platform: 'Win32', chip: async () => { throw new TypeError() } })).then, [])
  assert.deepEqual((await hevc({ platform: 'Win32' })).then, [], 'a browser too old to be asked')
})

test('an iPhone without Media Source is asked by its video, for ten bits too', async () => {
  const plays = (t) => /hvc1/.test(t)
  assert.deepEqual((await hevc({ platform: 'iPhone', media: null, plays })).first, ['hevc', 'hevc-10'])
})
