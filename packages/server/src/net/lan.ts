// This computer's addresses on the home network.

import os from 'node:os'

/** This computer's network addresses, the one phones and TVs can most likely reach first:
 *  home Wi-Fi/Ethernet (192.168.x, 10.x, 172.16–31.x) before VPNs (Tailscale 100.x), virtual
 *  machine and Docker networks; self-assigned 169.254.x addresses are left out. */
export function lanAddresses (): string[] {
  const out: { ip: string, rank: number }[] = []
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue
      const ip = a.address
      const virtual =
        /^(docker|br-|veth|vmnet|vboxnet|bridge|utun|tun|tap|tailscale|zt|ham|vEthernet|VirtualBox|VMware|ZeroTier|Hyper-V)/i.test(name)
      const priv = /^192\.168\./.test(ip) || /^10\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
      const cgnat = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)
      const physical = /^(en|eth|wlan|wl|Wi-?Fi|Ethernet)/i.test(name)
      out.push({
        ip,
        rank: (virtual ? 4 : 0)
          + (cgnat ? 3 : 0)
          + (priv ? 0 : 1)
          + (physical ? 0 : 1)
          + (/^172\.17\./.test(ip) ? 3 : 0),
      })
    }
  }
  return out.sort((a, b) => a.rank - b.rank).map((x) => x.ip)
}
