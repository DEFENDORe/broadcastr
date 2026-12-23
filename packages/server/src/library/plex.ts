// Plex: its libraries, titles and markers, in the shape client.ts asks for.

import { plexSkips, type PlexMarker } from '@broadcastr/core/lib/skips'
import type { MediaServer } from '@broadcastr/core/types'
import { VERSION } from '../app'
import { base, json, PAGE, extOf, type Client, type Section, type Item } from './client'

interface PlexMeta {
  ratingKey: string
  title: string
  year?: number
  summary?: string
  rating?: number
  audienceRating?: number
  thumb?: string
  art?: string
  contentRating?: string
  duration?: number
  addedAt?: number
  Genre?: { tag: string }[]
  Guid?: { id: string }[]
  grandparentRatingKey?: string
  parentIndex?: number
  index?: number
  Media?: {
    container?: string
    videoCodec?: string
    audioCodec?: string
    audioChannels?: number
    width?: number
    height?: number
    bitrate?: number
    videoDynamicRange?: string
    Part?: { key?: string, file?: string, container?: string }[]
  }[]
}

export function plex (s: MediaServer, clientId: string): Client {
  const b = base(s.url)
  const headers = {
    'X-Plex-Token': s.token ?? '',
    'X-Plex-Client-Identifier': clientId,
    'X-Plex-Product': 'broadcastr',
    'X-Plex-Version': VERSION,
  }
  const get = <T> (path: string, extra: Record<string, string> = {}) =>
    json<{ MediaContainer: T }>(b + path, { ...headers, ...extra }).then((r) => r.MediaContainer)
  const page = (sec: Section, type: number, start: number) =>
    get<{ Metadata?: PlexMeta[] }>(
      `/library/sections/${encodeURIComponent(sec.key)}/all?type=${type}&includeGuids=1`,
      { 'X-Plex-Container-Start': String(start), 'X-Plex-Container-Size': String(PAGE) }
    ).then((r) => r.Metadata ?? [])
  const item = (m: PlexMeta): Item => {
    const med = m.Media?.[0]
    const part = med?.Part?.[0]
    const tmdb = m.Guid?.map((g) => /^tmdb:\/\/(\d+)/.exec(g.id)?.[1]).find(Boolean)
    return {
      id: m.ratingKey,
      name: m.title,
      year: m.year ? String(m.year) : undefined,
      plot: m.summary || undefined,
      rating: m.audienceRating ?? m.rating,
      genres: m.Genre?.map((g) => g.tag),
      cert: m.contentRating || undefined,
      added: m.addedAt ? m.addedAt * 1000 : undefined,
      poster: m.thumb,
      backdrop: m.art,
      tmdbId: tmdb ? Number(tmdb) : undefined,
      file: part?.key,
      ext: extOf(part?.key) ?? extOf(part?.file) ?? part?.container ?? med?.container,
      duration: m.duration ? m.duration / 1000 : undefined,
      media: med?.videoCodec
        ? {
          container: med.container,
          duration: m.duration ? m.duration / 1000 : undefined,
          bitrate: med.bitrate ? med.bitrate * 1000 : undefined,
          video: {
            codec: med.videoCodec === 'mpeg4' ? 'mpeg4' : med.videoCodec,
            width: med.width,
            height: med.height,
            hdr: !!med.videoDynamicRange && med.videoDynamicRange !== 'SDR',
          },
          audio: med.audioCodec ? [{ codec: med.audioCodec, channels: med.audioChannels, index: 0 }] : [],
        }
        : undefined,
      seriesId: m.grandparentRatingKey,
      season: m.parentIndex,
      episode: m.index,
    }
  }
  return {
    info: async () => {
      const r = await get<{ friendlyName?: string, version?: string }>('/')
      return { name: r.friendlyName || 'Plex', version: r.version }
    },
    sections: async () =>
      ((await get<{ Directory?: { key: string, type: string, title: string }[] }>('/library/sections')).Directory ?? [])
        .filter((d) => d.type === 'movie' || d.type === 'show').map((d) => ({
          key: d.key,
          name: d.title,
          kind: d.type === 'movie' ? 'movies' as const : 'tv' as const,
        })),
    movies: async (sec, start) => (await page(sec, 1, start)).map(item),
    shows: async (sec, start) => (await page(sec, 2, start)).map(item),
    episodes: async (sec, start) => (await page(sec, 4, start)).map(item),
    skips: async (id) =>
      plexSkips((await get<{ Metadata?: { Marker?: PlexMarker[] }[] }>(
        `/library/metadata/${encodeURIComponent(id)}?includeMarkers=1`
      )).Metadata?.[0]?.Marker),
    sign: (path) => `${b}${path}${path.includes('?') ? '&' : '?'}X-Plex-Token=${encodeURIComponent(s.token ?? '')}`,
  }
}
