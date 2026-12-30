// What makes a search forgiving. A title is found whatever its accents, apostrophes and punctuation, a number
// whether it was typed in digits, in words or in Roman numerals ("Ocean's Eleven" by "oceans 11", "Rocky II" by
// "rocky 2"), a name whether or not its words were joined ("spiderman" is Spider-Man), and a word that was
// mistyped by the nearest word there is ("intersteller"): `meant` says which.

/** As it is compared: lower case, no accents, no apostrophes, everything else that isn't a letter or digit a space */
export function fold (text: string): string {
  return text.toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`´]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

const WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty',
]
const TENS: Record<string, number> = {
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
}
// (not i, v and x: by themselves they are letters far more often than numbers)
const ROMAN = ['', '', 'ii', 'iii', 'iv', '', 'vi', 'vii', 'viii', 'ix', '', 'xi', 'xii', 'xiii']

const numberOf = new Map<string, number>([
  ...WORDS.map((w, n): [string, number] => [w, n]),
  ...Object.entries(TENS),
  ...ROMAN.flatMap((r, n): [string, number][] => (r ? [[r, n]] : [])),
])

/** A number written as a word or in Roman numerals, in digits; any other word as it is */
export const numeral = (word: string) => String(numberOf.get(word) ?? word)

/**
 * The other ways a word of a search may be written in a title. `parts`: found anywhere in a title, as the word
 * itself is. `whole`: only as a word of its own, since "1" is in every year and "ii" in "hawaii".
 */
function otherWays (word: string): { parts: string[], whole: string[] } {
  const n = /^\d{1,2}$/.test(word) ? Number(word) : numberOf.get(word)
  if (n === undefined) return { parts: [], whole: [] }
  const named = WORDS[n] ?? Object.keys(TENS).find((w) => TENS[w] === n)
  const parts = named && named !== word ? [named] : []
  const whole = [String(n), ROMAN[n] ?? ''].filter((w) => w && w !== word)
  return { parts, whole }
}

/** What only stands before a name, and isn't joined to it: "therapist" is no "The Rapist" */
const ARTICLES = new Set(['the', 'an'])
const SPACE = 32

/** Do words of a title that stand next to each other, each of them whole, make this one ("wall e", "s w a t")? */
function joined (name: string, word: string): boolean {
  for (let start = 0; ;) {
    let i = start
    let n = 0
    while (n < word.length && i < name.length) {
      const c = name.charCodeAt(i)
      if (c !== SPACE) {
        if (c !== word.charCodeAt(n)) break
        n++
      }
      i++
    }
    if (n === word.length && (i === name.length || name.charCodeAt(i) === SPACE)) {
      const of = name.slice(start, i).split(' ')
      if (of.length > 1 && !of.some((w) => ARTICLES.has(w))) return true
    }
    start = name.indexOf(' ', start) + 1
    if (!start) return false
  }
}

/** Does a title (folded) have every word of a search (folded and split), one way or another? */
export function hasWords (name: string, words: string[]): boolean {
  let tokens: string[] | undefined
  for (const w of words) {
    if (name.includes(w)) continue
    const { parts, whole } = otherWays(w)
    if (parts.some((p) => name.includes(p))) continue
    if (whole.length) {
      tokens ??= name.split(' ')
      if (whole.some((x) => tokens!.includes(x))) continue
    }
    if (joined(name, w)) continue
    return false
  }
  return true
}

const tight = (text: string) => text.replaceAll(' ', '')

/** How well a title answers a search, the best first: it is that, begins with it, has its words as words, or not */
export function rank (name: string, query: string, words: string[]): number {
  if (name === query) return 0
  const tokens = name.split(' ')
  // (it is that, too, when only the spaces are elsewhere: "spiderman" and "spider man")
  if (tight(name) === tight(query) && ARTICLES.has(tokens[0]) === ARTICLES.has(words[0])) return 0
  if (name.startsWith(query)) return 1
  return words.every((w) => tokens.some((t) => t.startsWith(w)) || joined(name, w)) ? 2 : 3
}

/** How many letters apart two words are (one put in, left out, changed or swapped with its neighbour), up to `most` */
export function apart (a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1
  let before: number[] = []
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    let least = i
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1]
      let d = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (same ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2] + 1)
      next.push(d)
      if (d < least) least = d
    }
    if (least > most) return most + 1
    before = row
    row = next
  }
  return row[b.length]
}

/** A word of this length may be this many letters off: a short one is too easily another word */
const slack = (word: string) => (word.length < 4 ? 0 : word.length < 8 ? 1 : 2)

/**
 * The search as it was probably meant: each word that is in no title, put right by the nearest word that is in
 * one (the more titles have it, the likelier). `known`: is this word, or a way of writing it, in any title?
 * `words`: every word there is, with how many titles have it. Undefined when nothing was put right.
 */
export function meant (
  words: string[], known: (word: string) => boolean, vocabulary: ReadonlyMap<string, number>
): string[] | undefined {
  let changed = false
  const out = words.map((w) => {
    const most = slack(w)
    if (!most || known(w)) return w
    let best: string | undefined
    let bestAt = most + 1
    let bestCount = 0
    for (const [v, count] of vocabulary) {
      if (Math.abs(v.length - w.length) > most) continue
      const d = apart(w, v, most)
      if (d < bestAt || (d === bestAt && count > bestCount)) { best = v; bestAt = d; bestCount = count }
    }
    if (!best || bestAt > most) return w
    changed = true
    return best
  })
  return changed ? out : undefined
}
