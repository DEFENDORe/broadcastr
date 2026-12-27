// Takes out of a log what is nobody else's business, before it is handed on (data/report.ts): addresses, people,
// providers, and what was watched. Plain text in and out, tested (server/test/report.test.mjs).

export interface Names {
  /** Taken out wherever they are, for what stands beside them: a profile's name → "<profile 1>" */
  exact: [name: string, instead: string][]
  /** Titles of channels, films, series, episodes and recordings */
  titles: Set<string>
}

/** Words of the log's own that are a title too somewhere: they stay */
const OURS = new Set([
  'HLS', 'HTTP', 'HTTPS', 'GET', 'POST', 'PATCH', 'DELETE', 'SDR', 'HDR', 'HEVC', 'AV1', 'TMDB', 'Plex', 'Jellyfin',
  'Emby', 'Error', 'TypeError', 'Mac', 'Android', 'Chrome', 'Safari', 'Firefox', 'Electron', 'Windows', 'Linux',
  'iPhone', 'iPad', 'Xbox', 'Asked', 'Invalid', 'Server', 'Connections', 'Your', 'The', 'MB', 'MPEG-TS', 'Mozilla/5.0',
])
/** What may stand around a title in a line, or belong to it: "(The Long Night (2024))" */
const BEFORE = /^["'(\[<]*/
const AFTER = /["')\]>:;,.]*$/
const FILE = /\.(mkv|mp4|m4v|avi|mov|ts|m2ts|wmv|mpg|mpeg|webm|flv|srt|ass|vtt)\b/gi
/** What a line about a file begins with, in our own words: the rest up to its ending may be its name */
const FILE_LINE = /^(\[\w+\] )?((probe failed for|probe|saving|library|player) )?/

/**
 * Where the log's own lines have a title: between what these begin with and what follows. A channel for one game has
 * gone from the playlist by the next day, and its name can't be looked up any more. (A new line with a title in it
 * belongs here.)
 */
const PLACES = [
  /^((?:\[\w+\] )?tuner (?:opened|closed): )(.+?)( \((?:HTTP|HLS|ffmpeg|transcode|playlist|\d+p\))| after \d+ s \(| — |$)/,
  /^((?:\[\w+\] )?player \(.*?\): )(?!the app )(.+?)( (?:stood still|failed|broke off|lost the|could not|was slow|started again|no smaller|too much|had lost|hit an|is slow)\b)/,
  /^((?:\[\w+\] )?played on .+?: )(.+)(: (?:picture after|no picture after|left without|ended after) )/,
  /^((?:\[\w+\] )?(?:probe failed for|could not look into) )(.+?)(: | ahead of time)/,
  /^((?:\[\w+\] )?ffmpeg \()(.+)( \((?:remux|transcode|audio)[^)]*\)+)/,
  /^((?:\[\w+\] )?(?:recording \w+|saved from catch-up): )(.+)( \(\d+ MB\))/,
  /^((?:\[\w+\] )?saving )(.+?)(: | from catch-up)/,
  /^(channel )(.+)(: (?:connecting|live|reconnecting|error|closing)\b)/,
  /^( +connection: .*? for [\d.]+ \w+ \()(.+)(\))$/,
  /^((?:\[\w+\] )?)(.+?)(: \d+ new episodes?$)/,
  /^((?:\[\w+\] )?)(.+?)( is on at another time: what was booked )/,
  /^((?:\[\w+\] )?)(.+?)(: (?:not recorded|only a part was recorded) \()/,
  /^((?:\[\w+\] )?)(.+?)(: (?:making the HDR picture SDR failed|provider refused the connection, retrying)\b)/,
  /^((?:\[\w+\] )?)(.+?)(: the (?:graphics chip couldn't decode it|hardware encoder failed),)/,
  /(had no stream(?: free)? for )(.+?)( for [\d.]+ s$|\. In use by)/,
  /(In use by: )(?!nobody)(.+)(, for \d+ s)/,
]

/**
 * What an IPTV app asks for a channel or a film at has its username and password in it (api/xtream.ts):
 * "/movie/<user>/<password>/7.mkv". Neither belongs in a log.
 */
const APP_LOGIN = /(^|\s)(\/(?:live|movie|series|timeshift)\/)[^/\s]+\/[^/\s]+(?=\/)/g
/** A request's path as it may be logged (and a line of a log from before that was looked at) */
export const withoutLogin = (path: string) => path.replace(APP_LOGIN, '$1$2<user>/<password>')

/** How a title is looked up */
export const titleKey = (t: string) => t.trim().replace(/\s+/g, ' ')
/** Its first word, whatever stands around it: to know which titles may begin at a place in a line */
const firstWord = (t: string) => t.split(' ', 1)[0].replace(BEFORE, '').replace(AFTER, '')
const worth = (t: string) => t.length > 2 && /[\p{Lu}\p{Lo}\d]/u.test(t) && !/^[\d.:×%-]+$/.test(t) && !OURS.has(t)

const escaped = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The title that these words are, with as little as possible around it; null: none */
function titleIn (raw: string, titles: Set<string>) {
  const before = BEFORE.exec(raw)![0].length
  const after = AFTER.exec(raw)![0].length
  for (let i = 0; i <= before; i++) {
    for (let j = 0; j <= after && i + j < raw.length; j++) {
      const key = raw.slice(i, raw.length - j)
      if (worth(key) && titles.has(key)) return { before: raw.slice(0, i), after: raw.slice(raw.length - j) }
    }
  }
  return null
}

/** `longest`: how many words the longest title has that begins with a word */
function titlesOut (line: string, titles: Set<string>, longest: Map<string, number>) {
  const words = line.split(' ')
  const out: string[] = []
  for (let i = 0; i < words.length; i++) {
    let found = false
    const most = Math.min(longest.get(firstWord(words[i])) ?? 0, words.length - i)
    for (let n = most; n > 0 && !found; n--) {
      const t = titleIn(words.slice(i, i + n).join(' '), titles)
      if (!t) continue
      out.push(t.before + '<title>' + t.after)
      i += n - 1
      found = true
    }
    if (!found) out.push(words[i])
  }
  return out.join(' ')
}

export function mask (text: string, names: Names): string {
  const exact = names.exact.filter(([n]) => n.trim().length > 1).sort((a, b) => b[0].length - a[0].length)
    .map(([n, instead]) => [new RegExp(`(?<![\\p{L}\\p{N}])${escaped(n.trim())}(?![\\p{L}\\p{N}])`, 'gu'), instead] as const)
  const longest = new Map<string, number>()
  for (const t of names.titles) {
    const first = firstWord(t)
    longest.set(first, Math.max(longest.get(first) ?? 0, t.split(' ').length))
  }
  return text.split('\n').map((line) => {
    if (line.startsWith('== ')) return line
    // The time a line begins with stays whatever comes
    const time = /^\d{4}-\d\d-\d\dT[\d:.]+Z /.exec(line)?.[0] ?? ''
    let l = withoutLogin(line.slice(time.length))
      .replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>)]+/gi, (a) => a.startsWith('file:') ? a : '<address>')
      .replace(/([?&][\w-]+=)[^&\s]+/g, '$1<…>')
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
      .replace(/(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ECONNRESET) [\w.:-]+/g, '$1 <address>')
      .replace(/(\/Users\/|\/home\/|[A-Z]:\\Users\\)[^/\\\s:]+/g, '$1<user>')
      .replace(/(\/Volumes\/|\/mnt\/|\/media\/|\/srv\/|[A-Z]:\\(?!Users))[^:"']+/g, '$1<path>')
      // (not a browser's version, which is four numbers too)
      .replace(/(?<![\w./-])\d{1,3}(\.\d{1,3}){3}(?![\w.])/g, '<ip>')
      .replace(/(?<![\w:])(?:[\da-f]{0,4}:){3,7}[\da-f]{0,4}(%\w+)?(?![\w:])/gi, '<ip>')
    for (const [re, instead] of exact) l = l.replace(re, instead)
    // A file is called after what is in it, in as many words as it likes
    const file = /\bat |request failed/.test(l) ? undefined : [...l.matchAll(FILE)].pop()
    if (file) {
      const begin = FILE_LINE.exec(l)![0]
      l = `${begin}<file>.${file[1].toLowerCase()}${l.slice(file.index + file[0].length)}`
    }
    for (const at of PLACES) l = l.replace(at, '$1<title>$3')
    return time + titlesOut(l, names.titles, longest)
  }).join('\n')
}
