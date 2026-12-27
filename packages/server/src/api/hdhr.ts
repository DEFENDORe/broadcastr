// broadcastr as an HDHomeRun tuner, for Plex, Jellyfin and Emby: /discover.json, /lineup.json, /auto/v<n>
// (and the same under /hdhr/), and being found on the network. Off until an admin turns it on.

import { createHash, randomUUID } from 'node:crypto'
import dgram from 'node:dgram'
import os from 'node:os'
import { crc32 } from 'node:zlib'
import type { Channel, User } from '@broadcastr/core/types'
import type { App } from '../app'
import type { Viewer } from '../data/queries'
import { HttpError, type Ctx } from '../http/router'
import { numberChannels, type OldTuner } from './channelNumbers'
import type { Outputs, OutputServices } from './outputs'
import { open, xmlEsc } from './format'
import { onlyHead } from './longAnswer'

export class HdHomeRun {
  constructor (private app: App, private s: OutputServices, private out: Outputs) {}

  /**
   * The tuner has the server's lineup, every channel of it: it can't ask who is there, so it is nobody's own
   * (no favourites, no profile's limits), and what plays is in nobody's history. The first admin answers for it:
   * is asked before a recording takes its stream.
   */
  private user (): User | null {
    if (!this.app.settings.hdhrEnabled) return null
    return this.app.auth.users().find((u) => u.role === 'admin') ?? null
  }

  /** The lineup as nobody's own: what is locked or left out of it stays away, and nothing else */
  private viewer (user: User): Viewer {
    const v = this.s.userdata.viewer(user)
    return { ...v, kids: false, maxRating: undefined, allowUnrated: true, prefs: { ...v.prefs, hideAdult: false } }
  }

  /** The number each channel was once given (it stays: channelNumbers.ts) */
  private numbers?: Map<string, number>
  private async numbered (list: Channel[], user: User) {
    const { db } = this.app
    const own = (id: string) => this.out.num(id)
    let first: Channel[] = []
    if (!this.numbers) {
      const kept = db.kvGet<Record<string, number>>('hdhrNumbers')
      // The first time they stay what other apps know, and those were given to what the tuner had until then: a
      // profile's channels (the first admin's, if none was chosen), or its favourites
      if (!kept) {
        const was = db.kvGet<OldTuner>('hdhrWas')
        const mine = this.s.userdata.viewer((was?.userId && this.app.auth.user(was.userId)) || user)
        first = open(await this.s.queries.channelsFor(mine, was?.favorites ? 'fav' : 'all'))
      }
      // (somebody else may have asked meanwhile)
      this.numbers ??= new Map(Object.entries(kept ?? {}))
    }
    const given = this.numbers
    const changed = [first, list].filter((l) => numberChannels(l, given, own)).length > 0
    // Channels come and go by the thousand (one for each game): once most are gone, those give their numbers back
    if (changed && given.size > 2 * list.length + 5000) {
      const there = new Set(db.all<{ id: string }>('SELECT id FROM channels').map((r) => r.id))
      for (const id of given.keys()) if (!there.has(id)) given.delete(id)
    }
    if (changed) {
      db.kvSet('hdhrNumbers', Object.fromEntries(given))
      db.run("DELETE FROM kv WHERE key = 'hdhrWas'")
    }
    return given
  }

  /** The first numbers are given as the server starts: a playlist that is read again may count its channels anew */
  async begin () {
    const user = this.user()
    if (!user || this.app.db.kvGet('hdhrNumbers')) return
    const list = open(await this.s.queries.channelsFor(this.viewer(user), 'all'))
    await this.out.numberAll(list.map((c) => c.id))
    await this.numbered(list, user)
  }

  /** How many channels it has, while it is on (some apps can't take very many) */
  async size (): Promise<number | undefined> {
    const user = this.user()
    return user ? open(await this.s.queries.channelsFor(this.viewer(user), 'all')).length : undefined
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
    // A tuner has no sign-in: it is for the home network, and there is no setting that makes it otherwise
    if (ctx.outside) throw new HttpError(403, 'The HDHomeRun tuner only answers on the home network.', 'off')
    const user = this.user()
    if (!user) throw new HttpError(404, 'The HDHomeRun tuner is turned off (Settings → Devices & apps).')
    const base = this.out.base(ctx) + '/hdhr'
    const viewer = this.viewer(user)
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
    const m = /^\/auto\/v([\d.]+)$/.exec(p)
    if (m) {
      const id = this.out.idOf(Number(m[1]))
      if (!id) throw new HttpError(404, 'No such channel')
      this.out.allowed(viewer, 'live', id)
      return this.out.liveStream(ctx, id, user, 'HDHomeRun client', true)
    }
    if (p === '/guide.xml' && onlyHead(ctx, 'application/xml; charset=utf-8')) return
    const list = open(await this.s.queries.channelsFor(viewer, 'all'))
    await this.out.numberAll(list.map((c) => c.id))
    const numbers = await this.numbered(list, user)
    const guideNumber = (c: Channel) => String(numbers.get(c.id))
    if (p === '/lineup.json') {
      return ctx.json(list.map((c) => ({
        GuideNumber: guideNumber(c),
        GuideName: c.name,
        URL: `${base}/auto/v${this.out.num(c.id)}`,
        HD: /\bHD|FHD|UHD|4K\b/i.test(c.name) ? 1 : 0,
      })))
    }
    // (with the number the tuner gives it: its provider's own may be another channel's here)
    if (p === '/guide.xml') return this.out.lists.xmltv(ctx, list, guideNumber, (c) => numbers.get(c.id))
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
