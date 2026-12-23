// What's actually inside the stream that's playing (shown in the player's info panel)

export interface MediaDetails {
  /** Audio as the browser receives it (after any conversion) */
  audioCodec?: string
  audioChannels?: number
  audioRate?: number
  /** Name/language of the selected audio track and how many there are (HLS) */
  audioTrack?: string
  audioTracks?: number
  videoCodec?: string
  fps?: number
}

/** "mp4a.40.2" → "AAC", "avc1.64001f" → "H.264" … */
export function codecName (c?: string): string {
  if (!c) return ''
  const s = c.toLowerCase()
  if (s.startsWith('mp4a.40.5') || s.startsWith('mp4a.40.29')) return 'HE-AAC'
  if (s.startsWith('mp4a.40.34') || s.startsWith('mp4a.69') || s.startsWith('mp4a.6b') || s === 'mp3') return 'MP3'
  if (s.startsWith('mp4a') || s === 'aac') return 'AAC'
  if (s.startsWith('ac-3') || s === 'ac3') return 'Dolby Digital (AC-3)'
  if (s.startsWith('ec-3') || s === 'eac3') return 'Dolby Digital Plus (E-AC-3)'
  if (s.startsWith('dts')) return 'DTS'
  if (s.startsWith('opus')) return 'Opus'
  if (s.startsWith('vorbis')) return 'Vorbis'
  if (s.startsWith('flac')) return 'FLAC'
  if (s.startsWith('avc') || s === 'h264') return 'H.264'
  if (s.startsWith('hvc') || s.startsWith('hev') || s === 'hevc' || s === 'h265') return 'HEVC (H.265)'
  if (s.startsWith('av01')) return 'AV1'
  if (s.startsWith('vp09') || s === 'vp9') return 'VP9'
  if (s.startsWith('mp2') || s === 'mp4a.40.33') return 'MPEG audio'
  return c
}

export function channelName (n?: number): string {
  if (!n) return ''
  return n === 1 ? 'mono' : n === 2 ? 'stereo' : n === 6 ? '5.1' : n === 8 ? '7.1' : n + ' channels'
}

export const rateName = (hz?: number) => hz ? `${+(hz / 1000).toFixed(1)} kHz` : ''

/** From an mpegts.js MEDIA_INFO event */
export function fromMpegts (mi: any): MediaDetails {
  return {
    audioCodec: mi?.audioCodec || undefined,
    audioChannels: mi?.audioChannelCount || undefined,
    audioRate: mi?.audioSampleRate || undefined,
    videoCodec: mi?.videoCodec || undefined,
    fps: typeof mi?.fps === 'number' && mi.fps > 0 && mi.fps < 240 ? Math.round(mi.fps * 100) / 100 : undefined,
  }
}

/** Surround formats browsers can't decode; the server converts them to AAC */
export type FixCodecName = 'ac3' | 'eac3' | 'dts'
export const CODEC_LABEL: Record<FixCodecName, string> = {
  ac3: 'Dolby Digital (AC-3)',
  eac3: 'Dolby Digital Plus (E-AC-3)',
  dts: 'DTS',
}
/** Shown in the player: the sound was converted (by the server) */
export interface AudioFixInfo {
  codec: FixCodecName
  action: 'convert' | 'native'
  channels?: number
  sampleRate?: number
}
