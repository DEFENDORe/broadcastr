// Playlists (M3U) and guides (XMLTV) for other apps.

import type { Channel, Movie, Programme, User } from '@broadcastr/core/types'
import { drained, type Ctx } from '../http/router'
import type { Outputs, OutputServices } from './outputs'
import { attr, oneLine, open, xmlEsc, xmltvTime } from './format'

export class Lists {
  constructor (private s: OutputServices, private out: Outputs) {}

  /** M3U of a profile's channels (and, for Xtream apps that ask, its movies and episodes) */
  async m3u (ctx: Ctx, user: User, withVod = false) {
    const viewer = this.s.userdata.viewer(user)
    const base = this.out.base(ctx)
    const u = encodeURIComponent(this.out.appUsername(user)), pw = encodeURIComponent(this.out.appPassword(user.id))
    const list = open(await this.s.queries.channelsFor(viewer, 'all'))
    this.out.numberAll(list.map((c) => c.id))
    const out = [
      `#EXTM3U url-tvg="${base}/xmltv.php?username=${u}&password=${pw}" x-tvg-url="${base}/xmltv.php?username=${u}&password=${pw}"`,
    ]
    for (const c of list) {
      const n = this.out.num(c.id)
      out.push(
        `#EXTINF:-1 tvg-id="bcr${n}" tvg-chno="${c.num ?? n}" tvg-name="${attr(c.name)}" tvg-logo="${attr(c.logo)}" group-title="${attr(c.group)}",${oneLine(c.name)}`,
        `${base}/live/${u}/${pw}/${n}.ts`
      )
    }
    if (withVod && ctx.query.get('output') !== 'live') {
      const movies = open(await this.s.queries.vodFor(viewer, 'movie', 'all')) as Movie[]
      this.out.numberAll(movies.map((m) => m.id))
      for (const m of movies) {
        out.push(
          `#EXTINF:-1 tvg-name="${attr(m.name)}" tvg-logo="${attr(m.poster)}" group-title="${attr('Movies: ' + m.group)}",${oneLine(m.name)}`,
          `${base}/movie/${u}/${pw}/${this.out.num(m.id)}.${m.ext || 'mp4'}`
        )
      }
    }
    ctx.res.writeHead(200, {
      'content-type': 'audio/x-mpegurl; charset=utf-8',
      'content-disposition': 'inline; filename="broadcastr.m3u"',
      'cache-control': 'no-store',
    })
    ctx.res.end(out.join('\n') + '\n')
  }

  /** XMLTV guide for a list of channels (ids chosen by the caller so they match its playlist) */
  async xmltv (ctx: Ctx, channels: Channel[], chId: (c: Channel) => string, days = 3) {
    const withGuide = this.s.queries.withGuide(channels)
    const now = Date.now()
    ctx.res.writeHead(200, { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'no-store' })
    ctx.res.write('<?xml version="1.0" encoding="UTF-8"?>\n<tv generator-info-name="broadcastr">\n')
    let head = ''
    for (const c of withGuide) {
      head += `  <channel id="${xmlEsc(chId(c))}"><display-name>${xmlEsc(c.name)}</display-name>${c.num !== undefined ? `<display-name>${c.num}</display-name>` : ''}${c.logo ? `<icon src="${xmlEsc(c.logo)}"/>` : ''}</channel>\n`
    }
    ctx.res.write(head)
    // Programmes a batch of channels at a time: a big lineup's guide doesn't have to fit in memory
    for (let i = 0; i < withGuide.length && !ctx.res.destroyed; i += 100) {
      const batch = withGuide.slice(i, i + 100)
      const keys = [...new Set(batch.map((c) => c.epgKey).filter(Boolean) as string[])]
      const progs = keys.length ? this.s.queries.programmes(keys, now - 6 * 3600_000, now + days * 86400_000) : {}
      let chunk = ''
      for (const c of batch) {
        const list: Programme[] = c.epgKey ? progs[c.epgKey] ?? [] : []
        for (const p of list) {
          chunk += `  <programme start="${xmltvTime(p.start)}" stop="${xmltvTime(p.stop)}" channel="${xmlEsc(chId(c))}"><title>${xmlEsc(p.title)}</title>${p.sub ? `<sub-title>${xmlEsc(p.sub)}</sub-title>` : ''}${p.desc ? `<desc>${xmlEsc(p.desc)}</desc>` : ''}${p.cat ? `<category>${xmlEsc(p.cat)}</category>` : ''}${p.ep ? `<episode-num system="onscreen">${xmlEsc(p.ep)}</episode-num>` : ''}${p.icon ? `<icon src="${xmlEsc(p.icon)}"/>` : ''}${p.isNew ? '<new/>' : ''}</programme>\n`
        }
      }
      if (chunk && !ctx.res.write(chunk)) await drained(ctx.res)
      await new Promise((r) => setImmediate(r)) // let live streams breathe between batches
    }
    ctx.res.end('</tv>\n')
  }
}
