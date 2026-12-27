// The subtitles a film or an episode can be played with, in the order the player lists them: the text tracks in
// the file, then the files that lie beside it in a library folder ("Film.en.srt"), then the tracks that are
// pictures (Blu-ray, DVD, broadcast), which can only be shown by drawing them into the picture.

import { readdirSync } from 'node:fs'
import { Transform } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { basename, dirname, extname, join } from 'node:path'
import type { MediaProbe } from '@broadcastr/core/types'
import { langCode } from './vodInfo'

/** Subtitle files a browser can be given as text (through ffmpeg) */
const TEXT_FILES = new Set(['srt', 'ass', 'ssa', 'vtt'])
/** Languages by the words people put in a file's name */
const NAMED: Record<string, string> = {
  english: 'en', french: 'fr', francais: 'fr', spanish: 'es', espanol: 'es', german: 'de', deutsch: 'de',
  italian: 'it', portuguese: 'pt', dutch: 'nl', arabic: 'ar', turkish: 'tr', polish: 'pl', russian: 'ru',
  hindi: 'hi',
}
/** Subtitles that are pictures, by what ffprobe calls them */
const PICTURES = new Set(['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub'])

export interface Sub {
  lang?: string
  title?: string
  forced?: boolean
  /** For the hard of hearing: sounds are written out too */
  sdh?: boolean
  /** A track of the file, by ffmpeg's number for it … */
  index?: number
  /** … or a file of its own, beside the film */
  file?: string
  /** It is pictures: shown by drawing it into the picture, which converts the film */
  picture?: boolean
}

/**
 * Which of the files in a folder are subtitles of this film, and what their names say of them: "Film.srt",
 * "Film.en.srt", "Film.eng.forced.srt", "Film.English.sdh.ass". The film's own name has to come first, whole.
 */
export function sidecars (film: string, names: string[]): Sub[] {
  const stem = basename(film, extname(film)).toLowerCase()
  const out: Sub[] = []
  for (const name of [...names].sort()) {
    const ext = extname(name).slice(1).toLowerCase()
    const lower = name.toLowerCase()
    if (!TEXT_FILES.has(ext) || !lower.startsWith(stem + '.')) continue
    const tags = lower.slice(stem.length + 1, -(ext.length + 1)).split(/[.\s_-]+/).filter(Boolean)
    let lang: string | undefined
    let forced = false
    let sdh = false
    for (const tag of tags) {
      if (tag === 'forced') forced = true
      // ("hi" is Hindi, unless a language was named before it: then it is "hearing impaired")
      else if (tag === 'sdh' || tag === 'cc' || (tag === 'hi' && lang)) sdh = true
      else if (!lang) {
        // (letters that are no language's are part of somebody's naming: nothing is made of them)
        lang = NAMED[tag] ?? langCode(tag)
      }
    }
    out.push({ file: name, lang, forced, sdh })
  }
  return out
}

/** The subtitle files beside a film that is a file here (none for anything else, or a folder that can't be read) */
export function filesBeside (film: string): Sub[] {
  try {
    const dir = dirname(film)
    return sidecars(film, readdirSync(dir)).map((s) => ({ ...s, file: join(dir, s.file!) }))
  } catch { return [] }
}

/** How the languages were written before everybody used UTF-8. All the others: as in Western Europe. */
const PAGES: Record<string, string> = {
  ru: 'windows-1251', uk: 'windows-1251', bg: 'windows-1251', sr: 'windows-1251', mk: 'windows-1251',
  pl: 'windows-1250', cs: 'windows-1250', sk: 'windows-1250', hu: 'windows-1250', ro: 'windows-1250',
  hr: 'windows-1250', sl: 'windows-1250', bs: 'windows-1250', el: 'windows-1253', tr: 'windows-1254',
  he: 'windows-1255', ar: 'windows-1256', fa: 'windows-1256', lt: 'windows-1257', lv: 'windows-1257',
  et: 'windows-1257', vi: 'windows-1258', th: 'windows-874', ja: 'shift_jis', ko: 'euc-kr', zh: 'gb18030',
}

/**
 * The text of a subtitle file that isn't written in UTF-8, as many older ones aren't, by its language. ffmpeg leaves
 * out every line of those with a letter it can't read: a French film was without all that had an accent. Undefined:
 * ffmpeg reads the file by itself (UTF-8, or UTF-16 that says so).
 */
export function oldText (file: Uint8Array, lang?: string): string | undefined {
  if ((file[0] === 0xff && file[1] === 0xfe) || (file[0] === 0xfe && file[1] === 0xff)) return undefined
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(file)
    return undefined
  } catch {
    return new TextDecoder(PAGES[lang ?? ''] ?? 'windows-1252').decode(file)
  }
}

/** Every way a film can be given subtitles: its text tracks, the files beside it, then its picture tracks */
export function subsOf (media: MediaProbe | undefined, beside: Sub[]): Sub[] {
  const tracks = media?.subs ?? []
  const of = (s: NonNullable<MediaProbe['subs']>[number]): Sub =>
    ({ index: s.index, lang: s.lang, title: s.title, forced: s.forced, sdh: /\b(sdh|cc)\b/i.test(s.title ?? '') })
  return [
    ...tracks.filter((s) => s.text).map(of),
    ...beside,
    ...tracks.filter((s) => !s.text && PICTURES.has(s.codec)).map((s) => ({ ...of(s), picture: true })),
  ]
}

// ---------------------------------------------------------------- Counted from where a converted film begins
//
// A film that is converted from a place on has a clock of its own, which begins there. ffmpeg is asked for the
// subtitles' own times (-copyts) and they are moved here: left to ffmpeg, a line that was on the screen at that
// place began at nought, and every line after it came as much too late as that one had been showing.

const TIME = /(\d+:)?(\d{2}):(\d{2})\.(\d{3})/g
const stamp = (s: number) => {
  const ms = Math.round(s * 1000)
  const two = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(ms / 3600_000)
  return `${h ? two(h) + ':' : ''}${two(Math.floor(ms / 60_000) % 60)}:${two(Math.floor(ms / 1000) % 60)}`
    + `.${String(ms % 1000).padStart(3, '0')}`
}

/**
 * Moves the cues of a WebVTT text `by` seconds earlier, a line at a time (call it with each line; null: left out).
 * A cue that is over by then is left out whole; one that is showing begins at nought.
 */
export function cuesFrom (by: number): (line: string) => string | null {
  let dropping = false
  return (line) => {
    if (!line.trim()) { const was = dropping; dropping = false; return was ? null : line }
    if (dropping) return null
    if (!line.includes('-->')) return line
    const times = [...line.matchAll(TIME)].map((m) =>
      Number(m[1]?.slice(0, -1) ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000 - by)
    if (times.length < 2) return line
    if (times[1] <= 0) { dropping = true; return null }
    return `${stamp(Math.max(0, times[0]))} --> ${stamp(times[1])}`
  }
}

/** The same for what ffmpeg writes, as it comes */
export function vttFrom (by: number): Transform {
  const move = cuesFrom(by)
  let rest = ''
  // (a letter of more than one byte may come in two halves)
  const letters = new StringDecoder('utf8')
  const lines = (text: string) => text.split('\n').map(move).filter((l): l is string => l !== null)
  return new Transform({
    transform (chunk: Buffer, _enc, done) {
      const all = (rest + letters.write(chunk)).split('\n')
      rest = all.pop() ?? ''
      const out = lines(all.join('\n'))
      done(null, all.length ? out.join('\n') + '\n' : '')
    },
    flush (done) { done(null, lines(rest).join('\n')) },
  })
}
