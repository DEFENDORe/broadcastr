// The licenses of what is built into broadcastr: other people's code that ends up in the web client, the server and
// the desktop app, with the text each asks to be passed on. The server's build puts it beside the server.

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))

/** Where a package is, as seen from the one that needs it */
function find (name, from) {
  for (let dir = from; ; dir = dirname(dir)) {
    const at = join(dir, 'node_modules', name)
    if (existsSync(join(at, 'package.json'))) return at
    if (dir === dirname(dir)) throw new Error(`${name} is not installed (npm install)`)
  }
}

export function notices () {
  const seen = new Map()
  const add = (name, from) => {
    const dir = find(name, from)
    const p = read(dir)
    const key = `${p.name} ${p.version}`
    if (seen.has(key)) return
    const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f))
    const text = file ? readFileSync(join(dir, file), 'utf8').trim() : `License: ${p.license}`
    if (!p.name.startsWith('@broadcastr/')) seen.set(key, `${key} (${p.license})\n\n${text}`)
    for (const dep of Object.keys(p.dependencies ?? {})) add(dep, dir)
  }
  for (const p of ['core', 'web', 'server']) {
    const dir = join(root, 'packages', p)
    for (const dep of Object.keys(read(dir).dependencies ?? {})) if (!dep.startsWith('@broadcastr/')) add(dep, dir)
  }
  add('electron-updater', join(root, 'packages', 'desktop'))
  const line = '\n\n' + '-'.repeat(80) + '\n\n'
  return 'broadcastr is made with the work of others. These parts of it are under licenses of their own.'
    + line + [...seen].sort(([a], [b]) => a.localeCompare(b)).map(([, text]) => text).join(line) + '\n'
}
