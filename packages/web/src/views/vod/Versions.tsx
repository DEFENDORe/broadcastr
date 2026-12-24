// A movie's or show's page: where each copy comes from (Local folders, Plex, Jellyfin, Emby or an
// IPTV provider) and what it is (resolution, HDR, codec, sound, size, language). With several
// copies, picking one picks what Play plays (and, for a show, whose episodes are listed).

import type { Movie, Series, MediaProbe, Source } from '@broadcastr/core/types'
import { useApp } from '../../app/state'
import { detailContext } from '../../app/nav'
import { useStore } from '../../lib/store'
import { qualityOf } from '@broadcastr/core/lib/variants'
import { langOf, versionLabel } from '@broadcastr/core/lib/vodVersions'
import { Icon } from '../../ui/Icon'
import { nameOf, usePlaces } from './files'

interface Origin { icon: string, kind: string, name: string, cls: string }

/** Where a copy comes from, in words */
function originOf (sourceId: string, sources: Source[]): Origin {
  const s = sources.find((x) => x.id === sourceId)
  if (sourceId.startsWith('lib:') || s?.type === 'library') {
    return { icon: 'folder', kind: 'Local', name: s?.name ?? 'Library', cls: 'lib' }
  }
  if (sourceId.startsWith('srv:') || s?.type === 'media') {
    const k = s?.mediaKind
    return {
      icon: 'server',
      kind: k === 'plex' ? 'Plex' : k === 'jellyfin' ? 'Jellyfin' : k === 'emby' ? 'Emby' : 'Media server',
      name: s?.name ?? '',
      cls: k ?? 'srv',
    }
  }
  return { icon: 'live', kind: 'IPTV', name: s?.name ?? 'Provider', cls: 'iptv' }
}

const CODEC: Record<string, string> = {
  h264: 'H.264',
  avc: 'H.264',
  hevc: 'HEVC',
  h265: 'HEVC',
  av1: 'AV1',
  vp9: 'VP9',
  mpeg2video: 'MPEG-2',
  mpeg4: 'MPEG-4',
  vc1: 'VC-1',
}
const AUDIO: Record<string, string> = {
  aac: 'AAC',
  ac3: 'Dolby Digital',
  eac3: 'Dolby Digital+',
  truehd: 'Dolby TrueHD',
  dts: 'DTS',
  'dts-hd': 'DTS-HD',
  flac: 'FLAC',
  mp3: 'MP3',
  opus: 'Opus',
  pcm_s16le: 'PCM',
  pcm_s24le: 'PCM',
}
const LANG: Record<string, string> = {
  en: 'English',
  fr: 'French',
  es: 'Spanish',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese',
  nl: 'Dutch',
  ar: 'Arabic',
  tr: 'Turkish',
  ru: 'Russian',
  pl: 'Polish',
  hi: 'Hindi',
  eng: 'English',
  fre: 'French',
  fra: 'French',
  spa: 'Spanish',
  ger: 'German',
  deu: 'German',
  ita: 'Italian',
  por: 'Portuguese',
}

/** What a copy is: from the file itself where known (Local folders, Plex, Jellyfin, Emby), else from its name */
function qualityParts (item: Movie | Series): { label: string, strong?: boolean, title?: string }[] {
  const m = (item as Movie).media as MediaProbe | undefined
  const out: { label: string, strong?: boolean, title?: string }[] = []
  const v = m?.video
  if (v?.height || v?.width) {
    const h = v.height ?? 0, w = v.width ?? 0
    out.push({
      label: h >= 1600 || w >= 3200 ? '4K'
        : h >= 1000 || w >= 1800 ? '1080p'
        : h >= 700 || w >= 1200 ? '720p'
        : h ? `${h}p`
        : 'SD',
      strong: true,
      title: `${w}×${h}`,
    })
  } else {
    const q = qualityOf(item.name)
    if (q.label !== 'Default') out.push({ label: q.label, strong: true, title: 'From the name in the playlist' })
  }
  if (v?.hdr || /\b(hdr10\+?|hdr|dolby ?vision|dv)\b/i.test(item.name)) {
    out.push({ label: /dolby ?vision|\bdv\b/i.test(item.name) ? 'Dolby Vision' : 'HDR', strong: true })
  }
  if (v?.codec) out.push({ label: CODEC[v.codec.toLowerCase()] ?? v.codec.toUpperCase() })
  const a = m?.audio?.[0]
  if (a?.codec) {
    const ch = a.channels === 8 ? '7.1'
      : a.channels === 6 ? '5.1'
      : a.channels === 2 ? 'Stereo'
      : a.channels === 1 ? 'Mono'
      : a.channels ? `${a.channels} ch`
      : ''
    out.push({ label: [AUDIO[a.codec.toLowerCase()] ?? a.codec.toUpperCase(), ch].filter(Boolean).join(' ') })
  }
  const langs = [
    ...new Set((m?.audio ?? []).map((x) => x.lang?.toLowerCase()).filter((x): x is string => !!x && x !== 'und')),
  ]
  const tag = langOf(item.name)
  if (langs.length > 1) {
    out.push({ label: `${langs.length} languages`, title: langs.map((l) => LANG[l] ?? l).join(', ') })
  } else if (langs[0] || tag) out.push({ label: LANG[langs[0] ?? tag!] ?? (langs[0] ?? tag!).toUpperCase() })
  if (/multi[- ]?sub/i.test(item.name) || (m?.subs?.length ?? 0) > 1) out.push({ label: 'Subtitles' })
  if (m?.bitrate && (m.duration ?? (item as Movie).duration)) {
    const bytes = m.bitrate / 8 * (m.duration ?? (item as Movie).duration ?? 0)
    out.push({
      label: bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`,
      title: `${(m.bitrate / 1e6).toFixed(1)} Mbit/s`,
    })
  }
  const ext = (item as Movie).ext ?? m?.container?.split(',')[0]
  if (ext) out.push({ label: ext.toUpperCase().replace('MATROSKA', 'MKV') })
  return out
}

/** One copy: where it's from and what it is. With several, a list to pick from. */
export function Versions ({ kind, item, list, onPick }: {
  kind: 'movie' | 'series'
  item: Movie | Series
  list: (Movie | Series)[]
  onPick: (id: string) => void
}) {
  const sources = useApp((s) => s.sources)
  // Two files of your own may be alike in everything but their names (an admin is shown those)
  const places = usePlaces(kind, list.length > 1 ? list : [])
  const ctx = useStore(detailContext, (s) => s.from)
  // Opened from a category: its own copies first, the others greyed out ("not in Action").
  // (Only if this page is about a title from it: going back to an older page drops the hint.)
  const from = ctx && [item, ...list].some((v) => ctx.ids.includes(v.id)) ? ctx : null
  const inside = (v: Movie | Series) => !from || from.ids.includes(v.id)
  const all = (list.length ? list : [item]).slice().sort((a, b) => Number(inside(b)) - Number(inside(a)))
  const many = all.length > 1
  const outside = all.filter((v) => !inside(v)).length
  return (
    <section className="vers" aria-label={many ? `${all.length} versions` : 'Source'}>
      <div className="vers-head">
        {many
          ? (
            <>
              <b>{all.length} versions</b>
              <span className="muted small">{outside ? `${outside} not in ${from!.name}` : 'Pick one to play'}</span>
            </>
          )
          : <b>Source</b>}
      </div>
      <div className="vers-list" role={many ? 'radiogroup' : undefined} data-nav-group="versions">
        {all.map((v) => {
          const o = originOf(v.sourceId, sources)
          const on = v.id === item.id
          const away = !inside(v)
          const parts = qualityParts(v)
          const body = (
            <>
              <span className={'vers-ico ' + o.cls}><Icon name={o.icon} size={18} /></span>
              <span className="vers-main">
                <span className="vers-src">
                  <b>{o.kind}</b>
                  {o.name && <span className="muted"> · {o.name}</span>}
                  {v.group && o.cls === 'iptv' && <span className="muted"> · {v.group}</span>}
                  {places[v.id] && (
                    <span className="muted" title={places[v.id]}>
                      {' · '}<code className="vers-file">{nameOf(places[v.id])}</code>
                    </span>
                  )}
                </span>
                <span className="vers-q">
                  {parts.length
                    ? parts.map((p) => (
                      <span key={p.label} className={'vq' + (p.strong ? ' strong' : '')} title={p.title}>
                        {p.label}
                      </span>
                    ))
                    : <span className="muted small">{many ? versionLabel(v, all) : 'No quality details'}</span>}
                </span>
              </span>
              {many && (
                <span className={'vers-check' + (on ? ' on' : '')} aria-hidden><Icon name="check" size={14} /></span>
              )}
            </>
          )
          return many
            ? (
              <button
                key={v.id}
                role="radio"
                aria-checked={on}
                className={'vers-row' + (on ? ' on' : '') + (away && !on ? ' away' : '')}
                title={away ? `${v.name} (not in ${from!.name})` : v.name}
                onClick={() => { if (!on) onPick(v.id) }}
              >
                {body}
              </button>
            )
            : <div key={v.id} className="vers-row single" title={v.name}>{body}</div>
        })}
      </div>
    </section>
  )
}
