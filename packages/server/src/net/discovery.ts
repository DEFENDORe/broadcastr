// Answers "is there a broadcastr server here?" from apps on the home network (the TV apps look for one that way).

import dgram from 'node:dgram'
import os from 'node:os'
import { VERSION, type App } from '../app'

/** Apps on the local network find servers by broadcasting this on UDP DISCOVERY_PORT. */
const DISCOVERY_PORT = 7709
const DISCOVERY_HELLO = 'broadcastr?'

/** Turns it on or off: on while other devices may connect. `port`: where the server listens. */
export function networkDiscovery (app: App, port: number) {
  let udp: dgram.Socket | null = null
  return (on: boolean) => {
    if (!on) {
      udp?.close()
      udp = null
      return
    }
    if (udp) return
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    sock.on('error', (e) => {
      app.log('warn', `network discovery off: ${e.message}`)
      try { sock.close() } catch {}
      if (udp === sock) udp = null
    })
    sock.on('message', (msg, rinfo) => {
      if (msg.toString().trim() !== DISCOVERY_HELLO) return
      const reply = JSON.stringify({
        broadcastr: VERSION,
        name: os.hostname(),
        port,
        needsSetup: !app.auth.hasUsers,
      })
      sock.send(reply, rinfo.port, rinfo.address)
    })
    sock.bind(DISCOVERY_PORT)
    udp = sock
  }
}
