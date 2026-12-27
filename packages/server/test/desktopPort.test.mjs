// Which port the desktop app gives its server (packages/desktop/src/freePort.ts): one that another program has for this
// computer alone is taken as well.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const dir = mkdtempSync(join(tmpdir(), 'broadcastr-port-'))
const outfile = join(dir, 'freePort.mjs')
buildSync({
  entryPoints: [join(root, 'packages/desktop/src/freePort.ts')],
  bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
})
const { freePort } = await import(pathToFileURL(outfile).href)
rmSync(dir, { recursive: true, force: true })

const listen = (host) => new Promise((resolve, reject) => {
  const s = net.createServer()
  s.once('error', reject)
  s.listen(0, host, () => resolve(s))
})

for (const host of ['127.0.0.1', '0.0.0.0']) {
  test(`a port somebody has on ${host} is passed over, and the order is kept`, async () => {
    const taken = await listen(host)
    const spare = await listen('127.0.0.1')
    const [busy, free] = [taken.address().port, spare.address().port]
    await new Promise((resolve) => spare.close(resolve))
    try {
      assert.equal(await freePort([busy, free]), free)
      assert.equal(await freePort([free, busy]), free)
      const any = await freePort([busy])
      assert.ok(any > 0 && any !== busy)
    } finally { taken.close() }
  })
}
