// Playlists (M3U) and guides (XMLTV) for other apps.

import type { Channel, Movie, Programme, User } from '@broadcastr/core/types'
import { MY_GROUP } from '@broadcastr/core/prefs'
import type { App } from '../app'
import type { Ctx } from '../http/router'
import type { Outputs, OutputServices } from './outputs'
import { attr, oneLine, open, xmlEsc, xmltvTime } from './format'
import type { Kind } from '@broadcastr/core/lib/genre'
import { breathe, longAnswer, onlyHead } from './longAnswer'

const M3U = ['audio/x-mpegurl; charset=utf-8', { 'content-disposition': 'inline; filename="broadcastr.m3u"' }] as const
/** Lines of a playlist written at once */
const LINES = 2000
/** Channels whose programmes are read at once: some ten thousand programmes, where they are short */
const CHANNELS = 20

/** What other apps call the kinds of programme there are: recording rules, colours and "is it sport" go by these */
const PLAIN: Record<Kind, string> = {
  sports: 'Sports', movie: 'Movie', news: 'News', kids: 'Kids', series: 'Series', docs: 'Documentary', music: 'Music',
}
/** Its own category, and a plain one with it: many a guide's own is one no other app knows ("Ligue 1", "Krimi") */
function categories (p: Programme) {
  const plain = PLAIN[p.genre as Kind] as string | undefined
  const all = plain && plain.toLowerCase() !== p.cat?.trim().toLowerCase() ? [p.cat, plain] : [p.cat]
  return all.filter(Boolean).map((c) => `<category>${xmlEsc(c!)}</category>`).join('')
}

/** "S2E5" both ways: as it is read, and counted from 0 (xmltv_ns), which is the only one Jellyfin looks at */
function episodeNums (ep: string | undefined) {
  if (!ep) return ''
  const m = /^(?:S(\d+))?E(\d+)$/.exec(ep)
  // (specials are season 0, and there is no number for that)
  const ns = m && Number(m[2]) > 0 ? `${Number(m[1]) > 0 ? Number(m[1]) - 1 : ''}.${Number(m[2]) - 1}.` : ''
  return (ns && m?.[1] !== '0' ? `<episode-num system="xmltv_ns">${ns}</episode-num>` : '')
    + `<episode-num system="onscreen">${xmlEsc(ep)}</episode-num>`
}

export class Lists {
  constructor (private app: App, private s: OutputServices, private out: Outputs) {}

  /** M3U of a profile's channels (and, for Xtream apps that ask, its movies) */
  async m3u (ctx: Ctx, user: User, withVod = false) {
    if (onlyHead(ctx, ...M3U)) return
    const viewer = this.s.userdata.viewer(user)
    const base = this.out.base(ctx)
    const u = encodeURIComponent(this.out.appUsername(user)), pw = encodeURIComponent(this.out.appPassword(user.id))
    const list = open(await this.s.queries.channelsFor(viewer, 'all'))
    await this.out.numberAll(list.map((c) => c.id))
    const out = [
      `#EXTM3U url-tvg="${base}/xmltv.php?username=${u}&password=${pw}" x-tvg-url="${base}/xmltv.php?username=${u}&password=${pw}"`,
    ]
    const line = (c: Channel, group: string) => {
      const n = this.out.num(c.id)
      out.push(
        `#EXTINF:-1 tvg-id="bcr${n}" tvg-chno="${c.num ?? n}" tvg-name="${attr(c.name)}" tvg-logo="${attr(c.logo)}" group-title="${attr(group)}",${oneLine(c.name)}`,
        `${base}/live/${u}/${pw}/${n}.ts`
      )
    }
    const answer = longAnswer(ctx, ...M3U)
    const flush = async () => {
      await answer.write(out.join('\n') + '\n')
      out.length = 0
      await breathe()
    }
    // The groups an admin made come first, as in the group lists: a playlist has a channel once for each group
    // it is in, and what plays is the same channel
    const have = new Set(list.map((c) => c.id))
    for (const g of this.s.queries.groupsFor(viewer, 'live', true)) {
      if (!g.key.startsWith(MY_GROUP) || g.heading) continue
      for (const c of open(await this.s.queries.channelsFor(viewer, g.key))) {
        if (have.has(c.id)) line(c, g.name)
      }
    }
    for (const c of list) {
      line(c, c.group)
      if (out.length >= LINES) await flush()
      if (answer.gone) return
    }
    if (withVod && ctx.query.get('output') !== 'live') {
      const movies = open(await this.s.queries.vodFor(viewer, 'movie', 'all')) as Movie[]
      await this.out.numberAll(movies.map((m) => m.id))
      for (const m of movies) {
        if (out.length >= LINES) await flush()
        if (answer.gone) return
        out.push(
          `#EXTINF:-1 tvg-name="${attr(m.name)}" tvg-logo="${attr(m.poster)}" group-title="${attr('Movies: ' + m.group)}",${oneLine(m.name)}`,
          `${base}/movie/${u}/${pw}/${this.out.num(m.id)}.${/^[a-z0-9]{1,5}$/i.test(m.ext ?? '') ? m.ext : 'mp4'}`
        )
      }
    }
    if (out.length) await flush()
    answer.end()
  }

  /**
   * XMLTV guide for a list of channels (ids chosen by the caller so they match its playlist), as far ahead as the
   * server keeps it: an app can only book what it knows of
   */
  async xmltv (ctx: Ctx, channels: Channel[], chId: (c: Channel) => string, number = (c: Channel) => c.num) {
    const withGuide = this.s.queries.guides.withGuide(channels)
    const now = Date.now()
    const until = now + this.app.settings.guideDays * 86400_000
    const answer = longAnswer(ctx, 'application/xml; charset=utf-8')
    await answer.write('<?xml version="1.0" encoding="UTF-8"?>\n<tv generator-info-name="broadcastr">\n')
    let head = ''
    for (const c of withGuide) {
      if (head.length > 200_000) { await answer.write(head); head = ''; await breathe() }
      if (answer.gone) return
      const n = number(c)
      head += `  <channel id="${xmlEsc(chId(c))}"><display-name>${xmlEsc(c.name)}</display-name>${n !== undefined ? `<display-name>${n}</display-name>` : ''}${c.logo ? `<icon src="${xmlEsc(c.logo)}"/>` : ''}</channel>\n`
    }
    await answer.write(head)
    // Programmes a batch of channels at a time: a big lineup's guide doesn't have to fit in memory
    for (let i = 0; i < withGuide.length && !answer.gone; i += CHANNELS) {
      const batch = withGuide.slice(i, i + CHANNELS)
      const keys = [...new Set(batch.map((c) => c.epgKey).filter(Boolean) as string[])]
      const progs = keys.length ? this.s.queries.programmes.programmes(keys, now - 6 * 3600_000, until) : {}
      let chunk = ''
      for (const c of batch) {
        const list: Programme[] = c.epgKey ? progs[c.epgKey] ?? [] : []
        for (const p of list) {
          chunk += `  <programme start="${xmltvTime(p.start)}" stop="${xmltvTime(p.stop)}" channel="${xmlEsc(chId(c))}"><title>${xmlEsc(p.title)}</title>${p.sub ? `<sub-title>${xmlEsc(p.sub)}</sub-title>` : ''}${p.desc ? `<desc>${xmlEsc(p.desc)}</desc>` : ''}${categories(p)}${p.icon ? `<icon src="${xmlEsc(p.icon)}"/>` : ''}${episodeNums(p.ep)}${p.repeat ? '<previously-shown/>' : ''}${p.isNew ? '<new/>' : ''}</programme>\n`
        }
      }
      await answer.write(chunk)
      await breathe()
    }
    await answer.write('</tv>\n')
    answer.end()
  }
}
