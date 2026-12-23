// What this browser can play, for the server to decide how to send it.

import type { ClientCaps } from '@broadcastr/core/play'
import { hasMse, nativeHlsOnly } from './engines'

const mseSupports = (type: string) => {
  try {
    return !!((globalThis as any).ManagedMediaSource ?? (globalThis as any).MediaSource)?.isTypeSupported?.(type)
  } catch {
    return false
  }
}

/** What this browser can decode (the server converts anything else) */
export function clientCaps (video: HTMLVideoElement): ClientCaps {
  const ms = (t: string) => mseSupports(t)
  const can = (t: string) => { try { return video.canPlayType(t) !== '' } catch { return false } }
  const vids = ['h264']
  // Many browsers say yes to HEVC and then show no picture without a hardware decoder; trust it on Apple devices only
  const apple = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
  if (apple && (ms('video/mp4; codecs="hvc1.1.6.L93.B0"') || can('video/mp4; codecs="hvc1.1.6.L93.B0"'))) {
    vids.push('hevc')
  }
  // Ten bits a colour: what it says of these is all there is to go by (if it was wrong, the player finds another way)
  if (vids.includes('hevc') && ms('video/mp4; codecs="hvc1.2.4.L120.B0"')) vids.push('hevc-10')
  if (ms('video/mp4; codecs="avc1.6E0028"')) vids.push('h264-10')
  if (ms('video/mp4; codecs="av01.0.05M.08"')) vids.push('av1')
  if (ms('video/webm; codecs="vp9"') || can('video/webm; codecs="vp9"')) vids.push('vp9')
  if (ms('video/webm; codecs="vp8"')) vids.push('vp8')
  const auds = ['aac', 'mp3']
  if (ms('audio/mp4; codecs="opus"') || can('audio/webm; codecs="opus"')) auds.push('opus')
  if (ms('audio/mp4; codecs="flac"') || can('audio/flac')) auds.push('flac')
  if (ms('audio/mp4; codecs="ac-3"') || can('audio/mp4; codecs="ac-3"')) auds.push('ac3')
  if (ms('audio/mp4; codecs="ec-3"') || can('audio/mp4; codecs="ec-3"')) auds.push('eac3')
  if (can('audio/ogg; codecs="vorbis"')) auds.push('vorbis')
  const cont = ['mp4']
  if (can('video/webm')) cont.push('webm')
  // Chromium (Chrome, Edge, Electron) plays Matroska with supported codecs
  if (/Chrome|Electron/.test(navigator.userAgent)) cont.push('mkv')
  return { video: vids, audio: auds, containers: cont, mse: hasMse(), ts: hasMse(), hls: nativeHlsOnly() }
}
