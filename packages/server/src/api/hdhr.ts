// broadcastr as an HDHomeRun tuner, for Plex, Jellyfin and Emby: /discover.json, /lineup.json, /auto/v<n>
// (and the same under /hdhr/), and being found on the network. Off until an admin turns it on.

import { createHash, randomUUID } from 'node:crypto'
import dgram from 'node:dgram'
import os from 'node:os'
import { crc32 } from 'node:zlib'
import type { Channel, User } from '@broadcastr/core/types'
import type { App } from '../app'
import { HttpError, type Ctx } from '../http/router'
import type { Outputs, OutputServices } from './outputs'
import { open, xmlEsc } from './format'

export class HdHomeRun {
  constructor (private app: App, private s: OutputServices, private out: Outputs) {}

  /** Whose channels the tuner has: it can't ask who is there, so an admin picks */
  private user (): User | null {
    const st = this.app.settings
    if (!st.hdhrEnabled) return null
    return (st.hdhrUserId && this.app.auth.user(st.hdhrUserId))
      || this.app.auth.users().find((u) => u.role === 'admin')
      || null
  }

  deviceId () {
    let id = this.app.db.kvGet<string>('hdhrDeviceId')
    if (!id) {
      id = createHash('sha1').update(randomUUID()).digest('hex').slice(0, 8).toUpperCase()
      this.app.db.kvSet('hdhrDeviceId', id)
    }
    return id
  }

  /** One of the addresses an HDHomeRun tuner answers at */
  async serve (ctx: Ctx, p: string) {
    const user = this.user()
    if (!user) throw new HttpError(404, 'The HDHomeRun tuner is turned off (Settings → Devices & apps).')
    const base = this.out.base(ctx) + '/hdhr'
    const viewer = this.s.userdata.viewer(user)
    const tuners = this.app.settings.hdhrTuners || 4
    if (p === '/discover.json') {
      return ctx.json({
        FriendlyName: 'Broadcastr',
        Manufacturer: 'Silicondust',
        ManufacturerURL: 'https://github.com/',
        ModelNumber: 'HDTC-2US',
        FirmwareName: 'hdhomeruntc_atsc',
        FirmwareVersion: '20240101',
        DeviceID: this.deviceId(),
        DeviceAuth: 'broadcastr',
        BaseURL: base,
        LineupURL: `${base}/lineup.json`,
        TunerCount: tuners,
      })
    }
    if (p === '/lineup_status.json') {
      return ctx.json({ ScanInProgress: 0, ScanPossible: 1, Source: 'Cable', SourceList: ['Cable'] })
    }
    if (p === '/lineup.post') {
      ctx.res.writeHead(200)
      ctx.res.end()
      return
    }
    if (p === '/device.xml') {
      ctx.res.writeHead(200, { 'content-type': 'application/xml' })
      ctx.res.end(`<?xml version="1.0" encoding="UTF-8"?><root xmlns="urn:schemas-upnp-org:device-1-0"><specVersion><major>1</major><minor>0</minor></specVersion><URLBase>${xmlEsc(base)}</URLBase><device><deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType><friendlyName>broadcastr</friendlyName><manufacturer>Silicondust</manufacturer><modelName>HDTC-2US</modelName><modelNumber>HDTC-2US</modelNumber><serialNumber></serialNumber><UDN>uuid:${this.deviceId()}</UDN></device></root>`)
      return
    }
    const list = open(await this.s.queries.channelsFor(viewer, this.app.settings.hdhrFavoritesOnly ? 'fav' : 'all'))
    this.out.numberAll(list.map((c) => c.id))
    // (every playlist counts from 1, and an app takes two channels with one number for the same one)
    const numbers = new Map<string, number>()
    const taken = new Set<number>()
    const give = (c: Channel, n: number) => { taken.add(n); numbers.set(c.id, n) }
    for (const c of list) if (c.num !== undefined && !taken.has(c.num)) give(c, c.num)
    for (const c of list) {
      if (numbers.has(c.id)) continue
      let n = this.out.num(c.id)
      while (taken.has(n)) n += 10_000
      give(c, n)
    }
    const guideNumber = (c: Channel) => String(numbers.get(c.id))
    if (p === '/lineup.json') {
      return ctx.json(list.map((c) => ({
        GuideNumber: guideNumber(c),
        GuideName: c.name,
        URL: `${base}/auto/v${this.out.num(c.id)}`,
        HD: /\bHD|FHD|UHD|4K\b/i.test(c.name) ? 1 : 0,
      })))
    }
    if (p === '/guide.xml') return this.out.lists.xmltv(ctx, list, guideNumber)
    const m = /^\/auto\/v([\d.]+)$/.exec(p)
    if (m) {
      const id = this.out.idOf(Number(m[1]))
      if (!id) throw new HttpError(404, 'No such channel')
      this.out.allowed(this.s.userdata.viewer(user), 'live', id)
      return this.out.liveStream(ctx, id, user, 'HDHomeRun client')
    }
    throw new HttpError(404, 'Not found')
  }

  /**
   * HDHomeRun network discovery (UDP 65001), so Plex / Jellyfin / Emby find the tuner by themselves.
   * Binary protocol: [type][length][tag-length-value…][crc32]. Only while the tuner is on and other
   * devices may connect.
   */
  private udp: dgram.Socket | null = null
  discovery (on: boolean, port: number) {
    if (!on) {
      try { this.udp?.close() } catch { /* ignore */ }
      this.udp = null
      return
    }
    if (this.udp) return
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    sock.on('error', (e) => {
      this.app.log(
        'warn',
        `HDHomeRun discovery (UDP 65001) is off: ${e.message}. Add the tuner in Plex by its address instead.`
      )
      try { sock.close() } catch { /* ignore */ }
      if (this.udp === sock) this.udp = null
    })
    sock.on('message', (msg, rinfo) => {
      if (msg.length < 8 || msg.readUInt16BE(0) !== 0x0002) return // discover request
      const ip = this.addressFor(rinfo.address)
      const base = `http://${ip}:${port}/hdhr`
      const tlv = (tag: number, value: Buffer) => {
        const len = value.length
        const l = len < 128 ? Buffer.from([len]) : Buffer.from([(len & 0x7f) | 0x80, len >> 7])
        return Buffer.concat([Buffer.from([tag]), l, value])
      }
      const u32 = (n: number) => {
        const b = Buffer.alloc(4)
        b.writeUInt32BE(n >>> 0)
        return b
      }
      const payload = Buffer.concat([
        tlv(0x01, u32(1)), // device type: tuner
        tlv(0x02, u32(parseInt(this.deviceId(), 16))),
        tlv(0x10, Buffer.from([this.app.settings.hdhrTuners || 4])),
        tlv(0x2a, Buffer.from(base)),
        tlv(0x27, Buffer.from(base + '/lineup.json')),
        tlv(0x2b, Buffer.from('broadcastr')),
      ])
      const head = Buffer.alloc(4); head.writeUInt16BE(0x0003, 0); head.writeUInt16BE(payload.length, 2)
      const body = Buffer.concat([head, payload])
      const crc = Buffer.alloc(4); crc.writeUInt32LE(crc32(body) >>> 0)
      sock.send(Buffer.concat([body, crc]), rinfo.port, rinfo.address)
    })
    sock.bind(65001)
    this.udp = sock
  }

  /** This computer's address on the same network as `peer` */
  private addressFor (peer: string) {
    const list = Object.values(os.networkInterfaces())
      .flat()
      .filter((a): a is os.NetworkInterfaceInfo => !!a && a.family === 'IPv4' && !a.internal)
    const toInt = (ip: string) => ip.split('.').reduce((n, o) => (n << 8) + Number(o), 0) >>> 0
    const hit = list.find((a) =>
      a.netmask && ((toInt(a.address) & toInt(a.netmask)) >>> 0) === ((toInt(peer) & toInt(a.netmask)) >>> 0))
    return (hit ?? list[0])?.address ?? '127.0.0.1'
  }
}
