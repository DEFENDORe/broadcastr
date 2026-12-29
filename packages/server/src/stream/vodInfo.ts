// What is known about a movie or episode before it plays: its container, what players call that, languages in words.

import type { MediaProbe } from '@broadcastr/core/types'
import type { Ctx } from '../http/router'
import { isLimitStatus } from '../net/limiter'

export const MIME: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  ts: 'video/mp2t',
  m2ts: 'video/mp2t',
  mts: 'video/mp2t',
  mpg: 'video/mpeg',
  mpeg: 'video/mpeg',
  wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv',
  ogv: 'video/ogg',
}

export const normVideo = (c?: string) =>
  c === 'h264' ? 'h264'
    : c === 'hevc' || c === 'h265' ? 'hevc'
    : c === 'av1' ? 'av1'
    : c === 'vp9' ? 'vp9'
    : c === 'vp8' ? 'vp8'
    : c ?? ''
/**
 * A codec's name is not all there is to it. Nearly every H.264 picture has 8 bits and colour for every
 * fourth point; some (anime, much of it) have 10 bits, or full colour, and few devices can show those.
 */
export const plainColours = (codec: string, pixFmt: string | undefined, can: string[]) => {
  if (!pixFmt) return true
  if (!/420|^nv12$|^p010/.test(pixFmt)) return false
  const deep = /1[0-6](le|be)?$|^p01/.test(pixFmt)
  return !deep || codec === 'av1' || codec === 'vp9' || can.includes(codec + '-10')
}

/** What probe.ts adds to a picture's details: see there */
export interface Dolby { dolby5?: boolean }
type Picture = MediaProbe['video'] & Dolby
/** Dolby Vision with no ordinary picture underneath: what plays it like any other shows it green and purple */
export const isDolby5 = (video: MediaProbe['video']) => !!(video as Picture)?.dolby5
/** May it be that, and nobody has looked? (Its pictures have 10 bits.) */
export const mayBeDolby5 = (video: MediaProbe['video']) =>
  normVideo(video?.codec) === 'hevc' && /10/.test(video?.pixFmt ?? '') && (video as Picture)?.dolby5 === undefined

export const containerOf = (fmt?: string, ext?: string) => {
  const f = fmt ?? ''
  if (/mp4|mov/.test(f)) return 'mp4'
  if (/matroska|webm/.test(f)) return ext === 'webm' ? 'webm' : 'mkv'
  if (/mpegts/.test(f)) return 'ts'
  return ext || f.split(',')[0]
}

/** ffmpeg says that there is no such file at the provider */
export const notThere = (err: string) => /404 Not Found/i.test(err)

/**
 * Why a film didn't come from a media server of your own (Plex, Jellyfin, Emby), by its name. It answered `status`,
 * or not at all. No other way of playing gets the film from there either, so the player is told to stop there.
 */
export function serverSays (name: string, status?: number): string {
  if (status === 404 || status === 410) {
    return `${name} doesn't have this file any more. Its library is being read again: look for it there in a moment.`
  }
  if (status === 401 || status === 403) {
    return `${name} no longer accepts the sign-in broadcastr has for it. Connect it again in Settings → Media library.`
  }
  if (status) return `${name} couldn't send this file (it answered ${status}).`
  return `${name} isn't answering. Is it switched on, and still at the same address?`
}

/** The same from ffmpeg's last words. Undefined: they aren't about getting hold of the file. */
export function serverSaysOf (name: string, err: string): string | undefined {
  const said = /Server returned (\d)(\d\d|XX)/.exec(err)
  if (said) return serverSays(name, said[2] === 'XX' ? Number(said[1]) * 100 : Number(said[1] + said[2]))
  return /Connection refused|Connection reset|End of file|timed out|unreachable|No route to host/i.test(err)
    ? serverSays(name)
    : undefined
}

/** Why a provider wouldn't hand out a film, in words */
export const FULL = 'Your provider says all its streams are in use. If nothing else is playing, give it two minutes before you ' +
  'try again: it may not have noticed yet that the last one ended.'
/** Nobody was there when it was asked for */
export const SILENCE = "Your provider didn't answer."
export const STOPPED = 'Your provider stopped sending this film. Try again in a few minutes.'
export const refusedFile = (status: number) =>
  isLimitStatus(status) ? FULL
    : status === 404 || status === 410 ? "Your provider lists this, but doesn't have the file."
      : status >= 500 ? `Your provider has trouble with this file (it answered ${status}).`
        : `Your provider refused the file (it answered ${status}).`

/** ffmpeg's last words about a file on this computer that no other way of playing will get either */
export const hopeless = (err: string) =>
  /No such file|Permission denied|not permitted|Input\/output error|Device not configured|Stale file/i.test(err)
    || /Invalid data|moov atom not found|EBML header/i.test(err)

/** ffmpeg's last words, for people */
export function inWords (err: string): string {
  if (/No such file/i.test(err)) {
    return "The file isn't where it was. If it is on a drive that isn't connected, connect it; if it was moved or " +
      'deleted, scan the library again.'
  }
  if (/Permission denied|Operation not permitted/i.test(err)) return "The server isn't allowed to read this file."
  if (/Input\/output error|Device not configured|Stale file/i.test(err)) {
    return "The drive this file is on can't be read. Is it connected?"
  }
  if (notThere(err)) return "Your provider lists this, but doesn't have the file."
  if (/4XX|40[134]|458|429/.test(err)) return 'Your provider refused the file.'
  if (/Invalid data|moov atom not found|EBML header/i.test(err)) return 'The file is damaged or incomplete.'
  return 'The server could not convert this file. Activity → Logs says why.'
}

const LANGS: Record<string, string> = {
  eng: 'English',
  en: 'English',
  fre: 'French',
  fra: 'French',
  fr: 'French',
  spa: 'Spanish',
  es: 'Spanish',
  ger: 'German',
  deu: 'German',
  de: 'German',
  ita: 'Italian',
  it: 'Italian',
  por: 'Portuguese',
  pt: 'Portuguese',
  jpn: 'Japanese',
  ja: 'Japanese',
  kor: 'Korean',
  chi: 'Chinese',
  zho: 'Chinese',
  rus: 'Russian',
  ara: 'Arabic',
  hin: 'Hindi',
  dut: 'Dutch',
  nld: 'Dutch',
  swe: 'Swedish',
  nor: 'Norwegian',
  dan: 'Danish',
  fin: 'Finnish',
  pol: 'Polish',
  tur: 'Turkish',
  und: '',
}
const NAMES = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })
/** The language of a code of two or three letters, as the computer knows it. Undefined: there is none. */
const nameOf = (code: string) => { try { return NAMES.of(code) } catch { return undefined /* no code at all */ } }
export const langName = (l?: string) => (l ? LANGS[l.toLowerCase()] ?? nameOf(l) ?? l.toUpperCase() : '')

const BY_NAME = new Map(Object.entries(LANGS).map(([code, name]) => [name.toLowerCase(), code]))
/**
 * The language a word in a file's name stands for, by its two letters: "swe", "sv" and "swedish" are all "sv". Only
 * the languages with a code of two letters: of the others, too many are the ordinary words "new" and "mad".
 */
export function langCode (word: string): string | undefined {
  const code = BY_NAME.get(word) ?? word
  if (!/^[a-z]{2,3}$/.test(code)) return undefined
  const short = new Intl.Locale(code).language
  return short.length === 2 && nameOf(short) ? short : undefined
}

/** A short name for what's playing: "Chrome", "desktop app", "TiviMate", "VLC" … */
export const clientName = (ctx: Ctx) => {
  const ua = String(ctx.req.headers['user-agent'] || '')
  if (/Electron/.test(ua)) return 'desktop app'
  // (a Chromecast, by the name it was given: api/routes/cast.ts)
  if (ctx.device?.startsWith('cast:')) return ua
  const app = /(TiviMate|IPTVSmarters|Smarters|OTT ?Navigator|Kodi|VLC|mpv|Plex|Jellyfin|Emby|Channels|Infuse|GSE|Perfect ?Player|Televizo|Sparkle|iMPlayer|UHF)/i.exec(ua)
  if (app) return app[1]
  if (/ffmpeg|Lavf/i.test(ua)) return 'ffmpeg'
  if (/iPhone|iPad|Android/.test(ua)) return /iPhone|iPad/.test(ua) ? 'iOS browser' : 'Android browser'
  return /Firefox/.test(ua) ? 'Firefox'
    : /Edg\//.test(ua) ? 'Edge'
    : /Chrome/.test(ua) ? 'Chrome'
    : /Safari/.test(ua) ? 'Safari'
    : 'browser'
}
