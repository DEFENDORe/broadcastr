// The marks providers write names with, read as one: "UK ┃ BBC", "UK： BBC", "【UK】 BBC", "🇬🇧 BBC", "BBC ʳᵃʷ ⁶⁰ᶠᵖˢ" and
// "BBC ⓗⓓ" say what "UK | BBC", "UK: BBC", "[UK] BBC", "BBC raw 60fps" and "BBC hd" say. Whatever reads a name asks
// here first, so that a mark one provider uses is known everywhere at once.

/** What stands for another mark, letter for letter: a place in the text is the same place in the name */
const SAME: Record<string, string> = {}
for (const [plain, others] of [
  ['|', '┃│┆┇┊┋╎╏║▏▎▍▌▐❘❙❚ǀ｜￨¦∣⎮⏐'], [':', '：ː꞉∶﹕'], ['-', '‐‑‒–—―−－'], ['[', '【〔［〖'], [']', '】〕］〗'],
  ['(', '（'], [')', '）'], ['/', '／⁄∕'], ['+', '＋'], [' ', '\u00a0\u2000\u2001\u2002\u2003\u2007\u2009\u202f\u3000'],
]) for (const c of others) SAME[c] = plain
const OTHERS = new RegExp(`[${Object.keys(SAME).join('')}]`, 'g')
/** (most names have none of it, and lists run to 100,000 of them) */
const PLAIN = /^[\x20-\x7e]*$/

/** A name with ordinary bars, colons, dashes, brackets and spaces. As long as the name itself. */
export const plainMarks = (s: string) => (PLAIN.test(s) ? s : s.replace(OTHERS, (c) => SAME[c]))

/** Small raised letters and digits, and those in circles and squares: always a tag, never part of the name */
export const RAISED = /[ʰ-ʸˠ-ˤᴬ-ᵪᵸᶛ-ᶿ⁰-₟ⱽꟲ-ꟴ²³¹Ⓐ-ⓩ]+/g
/** "BBC ᴿᴬᵂ ⁶⁰ᶠᵖˢ" → "BBC raw  60fps", in small letters */
export const lowered = (s: string) =>
  (PLAIN.test(s) ? s : s.replace(RAISED, (r) => ` ${r.normalize('NFKC')} `)).toLowerCase()

/** Signs that decorate: stars, circles, arrows, lines, emoji. (Not ™ and °, which are part of a name) */
export const SIGN = '[\\u2022\\u2190-\\u23ff\\u2500-\\u2bff\\u{1f300}-\\u{1faff}\\u{1f100}-\\u{1f1e5}\\u{1f200}-\\u{1f2ff}\\ufe0f\\u200b-\\u200f]'
const SIGNS = new RegExp(`${SIGN}+`, 'gu')
export const withoutSigns = (s: string) => (PLAIN.test(s) ? s : s.replace(SIGNS, ' '))

/** A flag in front of a name, with the mark behind it: "🇬🇧 ", "🇬🇧| " */
const FLAG = /^\s*([\u{1f1e6}-\u{1f1ff}])([\u{1f1e6}-\u{1f1ff}])\s*(?:[|:-]\s*)?/u
/** The country of the flag a name begins with ("GB"), and how long that is */
export function flagOf (s: string): { country: string, length: number } | undefined {
  if (PLAIN.test(s)) return undefined
  const m = FLAG.exec(plainMarks(s))
  if (!m) return undefined
  const country = String.fromCharCode(...[m[1], m[2]].map((c) => c.codePointAt(0)! - 0x1f1e6 + 65))
  return { country, length: m[0].length }
}
/** A name with letters in place of its flags: "🇬🇧 BBC" and "🇺🇸 BBC" are two */
export const withoutFlags = (s: string) =>
  PLAIN.test(s) ? s : s.replace(/[\u{1f1e6}-\u{1f1ff}]/gu, (c) => String.fromCharCode(c.codePointAt(0)! - 0x1f1e6 + 97))
