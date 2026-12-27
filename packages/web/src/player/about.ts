// What is playing, in a line of words and a picture, for whoever shows it outside the page: a phone used
// as the remote, the system's own media controls.

import { numberOf } from '@broadcastr/core/lib/episodeNumbers'
import { fmtTime } from '@broadcastr/core/lib/util'
import { epg, findAt } from '../guide/epg'
import { playingGuide } from './channelGuide'
import { rewoundTo } from './position'
import { playerStore, type PlayItem } from './state'

/** The programme being watched on the channel that plays: what is on now, or was when it was rewound to */
export function programmeNow () {
  const s = playerStore.get()
  const key = playingGuide(s)
  return key ? findAt(epg.get(key), rewoundTo(s) || Date.now()) : undefined
}

/** What goes under its title */
export function itemSub (item: PlayItem): string {
  switch (item.kind) {
    case 'live': {
      const p = programmeNow()
      return p ? `${p.title} · ${fmtTime(p.start)}–${fmtTime(p.stop)}` : 'Live TV'
    }
    case 'movie': return item.movie.year ? String(item.movie.year) : 'Movie'
    case 'episode': return `S${item.episode.season} · E${numberOf(item.episode)}  ${item.episode.title}`
    case 'catchup': return `${item.programme.title} · catch-up`
    case 'recording': return ['Recording', item.recording.channelName].filter(Boolean).join(' · ')
  }
}

/** Its poster, or the channel's logo */
export function itemPicture (item: PlayItem): string | undefined {
  switch (item.kind) {
    case 'live': case 'catchup': return item.channel.logo
    case 'movie': return item.movie.poster
    case 'episode': return item.series.poster ?? item.episode.image
    case 'recording': return undefined
  }
}
