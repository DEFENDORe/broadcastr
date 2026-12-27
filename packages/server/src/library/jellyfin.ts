// Jellyfin and Emby, which speak nearly the same language, in the shape client.ts asks for.

import { embySkips, jellyfinSkips, type EmbyChapter, type JellyfinSegment } from '@broadcastr/core/lib/skips'
import type { MediaServer } from '@broadcastr/core/types'
import { VERSION } from '../app'
import type { UpstreamError } from '../net/fetch'
import { base, json, PAGE, extOf, type Client, type Section, type Item } from './client'

interface JfItem {
  Id: string
  Name: string
  ProductionYear?: number
  Overview?: string
  CommunityRating?: number
  OfficialRating?: string
  Genres?: string[]
  DateCreated?: string
  ImageTags?: { Primary?: string }
  BackdropImageTags?: string[]
  ProviderIds?: Record<string, string>
  RunTimeTicks?: number
  Container?: string
  Path?: string
  SeriesId?: string
  ParentIndexNumber?: number
  IndexNumber?: number
  IndexNumberEnd?: number
  CollectionType?: string
  MediaSources?: {
    Container?: string
    Bitrate?: number
    MediaStreams?: {
      Type: string
      Codec?: string
      Width?: number
      Height?: number
      Channels?: number
      Language?: string
      VideoRange?: string
      Index?: number
    }[]
  }[]
}

/**
 * Sign-in headers. Jellyfin wants only the Authorization header (its older ways are switched off in
 * recent versions, and sending several is ambiguous); Emby still uses the X-Emby ones.
 */
export const mbAuth = (type: MediaServer['type'], deviceId: string, token?: string): Record<string, string> => {
  const v = `MediaBrowser Client="broadcastr", Device="broadcastr server", DeviceId="${deviceId}", Version="${VERSION}"${token ? `, Token="${token}"` : ''}`
  return type === 'emby'
    ? { 'X-Emby-Authorization': v, ...(token ? { 'X-Emby-Token': token } : {}) }
    : { Authorization: v }
}

export function jellyfin (s: MediaServer, deviceId: string): Client {
  const b = base(s.url)
  const headers = mbAuth(s.type, deviceId, s.token)
  const emby = s.type === 'emby'
  const get = <T> (path: string) => json<T>(b + path, headers)
  const fields = 'Path,Overview,Genres,ProviderIds,MediaSources,DateCreated,OfficialRating'
  // Emby keeps the user in the path; Jellyfin moved it to a parameter
  const items = emby ? `/Users/${s.userId}/Items?` : `/Items?userId=${s.userId}&`
  const views = async () => {
    if (emby) return get<{ Items?: JfItem[] }>(`/Users/${s.userId}/Views`)
    try {
      return await get<{ Items?: JfItem[] }>(`/UserViews?userId=${s.userId}`)
    } catch (e) {
      if ((e as UpstreamError).status !== 404) throw e
    }
    return get<{ Items?: JfItem[] }>(`/Users/${s.userId}/Views`) // Jellyfin before 10.9
  }
  const page = (sec: Section, type: string, start: number) =>
    get<{ Items?: JfItem[] }>(
      `${items}ParentId=${encodeURIComponent(sec.key)}&Recursive=true&IncludeItemTypes=${type}&Fields=${fields}&SortBy=SortName&StartIndex=${start}&Limit=${PAGE}&EnableTotalRecordCount=false`
    ).then((r) => r.Items ?? [])
  const item = (m: JfItem): Item => {
    const src = m.MediaSources?.[0]
    const v = src?.MediaStreams?.find((x) => x.Type === 'Video')
    const audio = (src?.MediaStreams ?? []).filter((x) => x.Type === 'Audio')
    // "mov,mp4,m4a,3gp": the file's own extension says more than the container family
    const ext = extOf(m.Path) ?? (m.Container ?? src?.Container)?.split(',')[0]
    const secs = m.RunTimeTicks ? m.RunTimeTicks / 10_000_000 : undefined
    return {
      id: m.Id,
      name: m.Name,
      year: m.ProductionYear ? String(m.ProductionYear) : undefined,
      plot: m.Overview || undefined,
      rating: m.CommunityRating,
      genres: m.Genres,
      cert: m.OfficialRating || undefined,
      added: m.DateCreated ? Date.parse(m.DateCreated) || undefined : undefined,
      poster: m.ImageTags?.Primary
        ? `/Items/${m.Id}/Images/Primary?maxWidth=600&quality=90&tag=${m.ImageTags.Primary}`
        : undefined,
      backdrop: m.BackdropImageTags?.length
        ? `/Items/${m.Id}/Images/Backdrop/0?maxWidth=1920&quality=85&tag=${m.BackdropImageTags[0]}`
        : undefined,
      tmdbId: Number(m.ProviderIds?.Tmdb ?? m.ProviderIds?.tmdb) || undefined,
      file: `/Videos/${m.Id}/stream${ext ? '.' + ext : ''}?static=true`,
      ext,
      duration: secs,
      media: v?.Codec
        ? {
          container: ext,
          duration: secs,
          bitrate: src?.Bitrate,
          video: { codec: v.Codec, width: v.Width, height: v.Height, hdr: !!v.VideoRange && v.VideoRange !== 'SDR' },
          audio: audio.map((a, i) => ({ codec: a.Codec ?? '', channels: a.Channels, lang: a.Language, index: i })),
        }
        : undefined,
      seriesId: m.SeriesId,
      season: m.ParentIndexNumber,
      episode: m.IndexNumber,
      last: (m.IndexNumberEnd ?? 0) > (m.IndexNumber ?? 0) ? m.IndexNumberEnd : undefined,
    }
  }
  return {
    info: async () => {
      const r = await get<{ ServerName?: string, Version?: string }>('/System/Info/Public')
      return { name: r.ServerName || (s.type === 'emby' ? 'Emby' : 'Jellyfin'), version: r.Version }
    },
    sections: async () => ((await views()).Items ?? [])
      .filter((v) => v.CollectionType === 'movies' || v.CollectionType === 'tvshows').map((v) => ({
        key: v.Id,
        name: v.Name,
        kind: v.CollectionType === 'movies' ? 'movies' as const : 'tv' as const,
      })),
    movies: async (sec, start) => (await page(sec, 'Movie', start)).map(item),
    shows: async (sec, start) => (await page(sec, 'Series', start)).map(item),
    episodes: async (sec, start) => (await page(sec, 'Episode', start)).map(item),
    skips: async (id, duration) => {
      const item = encodeURIComponent(id)
      if (emby) {
        return embySkips(
          (await get<{ Chapters?: EmbyChapter[] }>(`/Users/${s.userId}/Items/${item}?Fields=Chapters`)).Chapters,
          duration
        )
      }
      // (Jellyfin before 10.10 doesn't have these)
      const r = await get<{ Items?: JellyfinSegment[] }>(`/MediaSegments/${item}`).catch((e) => {
        if ((e as UpstreamError).status === 404) return {}
        throw e
      }) as { Items?: JellyfinSegment[] }
      return jellyfinSkips(r.Items)
    },
    sign: (path) =>
      `${b}${path}${path.includes('?') ? '&' : '?'}${emby ? 'api_key' : 'ApiKey'}=${encodeURIComponent(s.token ?? '')}`,
  }
}
