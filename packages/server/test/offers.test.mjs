// Unit tests for reading what a provider offers (core/src/import/offers.ts): the many ways panels
// write the same thing, and nothing made up where they say nothing.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const out = join(mkdtempSync(join(tmpdir(), 'bcr-offers-')), 'offers.mjs')
buildSync({
  entryPoints: [join(here, '..', '..', 'core', 'src', 'import', 'offers.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
})
const { liveOffers, formatsOf, accountOf } = await import(pathToFileURL(out).href)

test('catch-up: counted where the channel says how far back it goes', () => {
  const list = [
    { stream_id: 1, name: 'One', tv_archive: 1, tv_archive_duration: '7', epg_channel_id: 'one.us' },
    { stream_id: 2, name: 'Two', tv_archive: '1', tv_archive_duration: 3, epg_channel_id: '' },
    { stream_id: 3, name: 'Three', tv_archive: 0, tv_archive_duration: 5, epg_channel_id: null },
    { stream_id: 4, name: 'Four', tv_archive: 1, tv_archive_duration: 0 },
    { stream_id: 1, name: 'One, in a second group', tv_archive: 1, tv_archive_duration: 7, epg_channel_id: 'one.us' },
    { stream_id: 5, name: '##### SPORTS #####' },
    null,
  ]
  const expected = { channels: 4, guide: 1, catchup: 2, catchupDays: 7 }
  assert.deepEqual(liveOffers(list), expected)
  assert.deepEqual(liveOffers(Object.fromEntries(list.entries())), expected, 'some panels send an object, not a list')
  for (const odd of ['nothing', null, { user_info: { auth: 0 }, server_info: {} }]) {
    assert.deepEqual(liveOffers(odd), { channels: 0, guide: 0, catchup: 0, catchupDays: 0 })
  }
})

test('formats: only ones there are, and "it does not say" is not "none"', () => {
  const formats = (allowed_output_formats) => formatsOf({ user_info: { allowed_output_formats } })
  assert.deepEqual(formats(['M3U8', 'ts', '<b>']), ['ts', 'm3u8'])
  assert.deepEqual(formats({ 0: 'rtmp' }), ['rtmp'])
  assert.equal(formats([]), undefined)
  assert.equal(formats(undefined), undefined)
})

test('the account: end date, streams and trial', () => {
  assert.deepEqual(accountOf({
    user_info: { status: 'Active', exp_date: '1800000000', max_connections: '2', active_cons: '0', is_trial: '1' },
  }),
    { status: 'Active', expires: 1800000000000, maxConnections: 2, activeConnections: 0, trial: true })
  assert.equal(accountOf({ user_info: { exp_date: null, is_trial: '0' } }).expires, undefined)
  assert.ok(!('trial' in accountOf({ user_info: { is_trial: '0' } })))
})
