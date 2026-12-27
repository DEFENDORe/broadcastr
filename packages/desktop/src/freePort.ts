// Which port the server gets: the first of the usual ones that nothing else has, so other devices find it at the same
// address each time.

import net from 'node:net'

/** Can this port be had there? The port itself (0 asks for any), or null */
const tryAt = (port: number, host: string) => new Promise<number | null>((resolve) => {
  const s = net.createServer()
  s.once('error', () => resolve(null))
  s.listen(port, host, () => { const got = (s.address() as net.AddressInfo).port; s.close(() => resolve(got)) })
})

/**
 * The first of these ports that is free, else any free one. Free for this computer alone and for the whole network,
 * as the server may want either: a Mac and Windows hand out the second also when another program has the first.
 */
export async function freePort (ports: number[]) {
  for (const p of ports) if (await tryAt(p, '127.0.0.1') && await tryAt(p, '0.0.0.0')) return p
  return (await tryAt(0, '0.0.0.0')) ?? 0
}
