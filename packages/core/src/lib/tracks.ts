// Which sound track and which subtitles a movie or an episode starts with, when somebody has said which languages
// they want. Only what a file says of itself is gone by: a track that doesn't name its language is nobody's.

/** The languages that can be asked for, by their two letters */
export const LANGUAGES: [code: string, name: string][] = [
  ['en', 'English'],
  ['fr', 'French'],
  ['es', 'Spanish'],
  ['de', 'German'],
  ['it', 'Italian'],
  ['pt', 'Portuguese'],
  ['nl', 'Dutch'],
  ['ar', 'Arabic'],
  ['tr', 'Turkish'],
  ['pl', 'Polish'],
  ['ru', 'Russian'],
  ['hi', 'Hindi'],
]

/** Files name a language with three letters, and some of them in two ways ("fre" and "fra") */
const THREE: Record<string, string> = {
  eng: 'en', fre: 'fr', fra: 'fr', spa: 'es', ger: 'de', deu: 'de', ita: 'it', por: 'pt', dut: 'nl', nld: 'nl',
  ara: 'ar', tur: 'tr', pol: 'pl', rus: 'ru', hin: 'hi',
}

/** A language as it is compared: "fre", "fra", "FR" and "fr-CA" are all "fr". '' when none is named. */
export function langOf (code?: string): string {
  const c = (code ?? '').trim().toLowerCase().split(/[-_]/)[0]
  return c === 'und' ? '' : THREE[c] ?? c
}

export interface TrackWishes {
  /** The sound track to start with ('': the file's first) */
  audioLang: string
  /** Subtitles: never by themselves, when the sound is in another language, or always */
  subtitles: 'off' | 'foreign' | 'on'
  /** The language to read them in */
  subLang: string
}

/** The sound track to start with: the first in the language asked for, else the file's first */
export function pickAudio (tracks: { lang?: string }[], want: string): number {
  const lang = langOf(want)
  const found = lang ? tracks.findIndex((t) => langOf(t.lang) === lang) : -1
  return found < 0 ? 0 : found
}

/**
 * The subtitles to start with (-1: none), with the sound track that plays. "When the sound is in another language"
 * shows none when the sound doesn't say what it is in, but for the lines that are forced: those are for what is
 * said in another language in a film that is otherwise in yours.
 */
export function pickSubtitle (
  subs: { lang?: string, forced?: boolean }[], soundLang: string | undefined, wishes: TrackWishes
): number {
  const lang = langOf(wishes.subLang)
  if (wishes.subtitles === 'off' || !lang) return -1
  const mine = (forced: boolean) => subs.findIndex((s) => langOf(s.lang) === lang && !!s.forced === forced)
  const sound = langOf(soundLang)
  if (wishes.subtitles === 'on' || (sound && sound !== lang)) return mine(false)
  return mine(true)
}
