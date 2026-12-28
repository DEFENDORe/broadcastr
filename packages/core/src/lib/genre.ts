// What kind of programme something is: the colour of its bar in the guide, and what counts as sport. A guide's own
// categories say it best; then what the other guides call the same title (server: import/kinds.ts), then the title
// itself, then TMDB.

export type Kind = 'sports' | 'news' | 'kids' | 'movie' | 'docs' | 'music' | 'series'

/** In the order they are explained in, with the words for them (the colours are in the web client's styles) */
export const KINDS: [Kind, string][] = [
  ['series', 'Series & shows'], ['movie', 'Movies'], ['sports', 'Sports'], ['news', 'News'], ['kids', 'Kids'],
  ['docs', 'Documentaries'], ['music', 'Music'],
]

/** (what comes before is matched along with it: Safari before 16.4 can't look back, and the app didn't start there) */
const words = (list: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(${list})(?![\\p{L}\\p{N}])`, 'iu')

const MOVIE = words('(tv |feature )?(movies?|films?)|cin[eé]ma|(spiel|speel)film|pel[ií]culas?'
  + '|filme?s?|filmy|filmi|фильмы?|кино|ταιν[ίι]α|فيلم|أفلام')
const SPORT = words('sports?|sporting event|sports event|football|soccer|hockey|basketball|baseball|softball|tennis'
  + '|golf|boxing|ufc|(mixed )?martial arts|mma|(pro )?wrestling|motorsports?|(auto |motorcycle |horse )?racing|f1'
  + '|formula( 1)?|cricket|rugby|nfl|nba|nhl|mlb|mls|ncaa|cfl|olympics?|f[uú]tbol|deportes?|fu(ß|ss)ball|calcio'
  + '|athletics|curling|lacrosse|darts|snooker|cycling|nascar|volleyball|skateboarding|skiing|snowboarding|rodeo'
  + '|surfing|gymnastics|figure skating|swimming|track/field|handball|motorcycle'
  + '|esportes?|sportowy|спорт|футбол|αθλητικ[άα]|رياضة|spor|futbol|sportsendung')
const NEWS = words('news|newsmagazine|newscast|nachrichten|noticias|notizie|journal|actualit[eé]s|politics|weather'
  + '|current affairs|public affairs|bus\\./financial|business( news)?|debate'
  + '|informa[çc][ãa]o|telegiornale|nieuws|nyheter|nyheder|uutiset|wiadomo[śs]ci'
  + '|zpr[áa]vy|vijesti|vesti|haberl?e?r?|новости|ειδ[ήη]σεις|أخبار')
/** For children, whatever else it is */
const CHILD = words('kids|children|childrens|children\'s|cartoons?|enfants|kinder|infantil|jeugd|dzieci|preschool'
  + '|bambini|crian[çc]as|ni[ñn]os|barn|b[øo]rn|lapset|[çc]ocuk|детям|детские?|أطفال')
/** For children unless it says it is a sitcom or the like: The Simpsons are animated too */
const DRAWN = words('animation|animated|anime|family')
const DOCS = words('documentar(y|ies)|docudrama|docu|nature|animals?|wildlife|history|science(?! fiction)|biography'
  + '|environment|documentaires?|documental(es)?|dokumentation|doku|travel|educational|technology|military|archaeology'
  + '|dokumentarfilm|documentario|document[áa]rio|dokumentalny|dokument[äa]r|belgesel|документальный|وثائقي')
const MUSIC = words('music|musicals?|concerts?|musik|musique|m[uú]sica|performing arts|opera|ballet|dance'
  + '|muziek|muzyka|musikk|m[üu]zik|музыка|موسيقى')
/** Made up, or put on for fun: with one of these, "football" is what it is about and not what it is */
const STORY = words('drama|comedy|sitcoms?|soaps?|reality|game shows?|crime drama')
const SHOW = words('series|serie|serien|miniseries|anthology|variety|entertainment|talk( shows?)?|interview|crime|law'
  + '|mystery|suspense|thriller|sci-?fi|science fiction|fantasy|horror|romance|action|adventure|western|cooking|how-to'
  + '|home improvements?|house/garden|house & garden|auto|fashion|poker|card games|gaming|awards|auction|collectibles'
  + '|s[ée]ries?|dizi|telenovelas?|novelas?|сериалы?|σειρ[άα]|مسلسل(ات)?|unterhaltung|divertissement'
  + '|intrattenimento|entretenimiento')

/** Nothing is on, or somebody bought the time: a guide's own word for it ("Series") says nothing then */
const NOTHING = new RegExp(
  '^(no (game|event|program(me)?s?|live event|information)\\b.*|(paid|local) program(m?ing)?|sign[ -]?off|off[ -]?air'
  + '|to be announced|t\\.?b\\.?a\\.?|programming|infomercial|teleshopping|teleshop|end of transmission)$', 'i')
export const nothingOn = (title: string) => NOTHING.test(title.trim())

const SPORT_TITLE = new RegExp(
  '\\b(vs\\.?|v\\.|@)\\s|\\b(nhl|nfl|nba|mlb|mls|ncaa[fb]?|cfl|ufc|wwe|premier league|champions league|la ?liga|serie a'
  + '|bundesliga|ligue 1|grand prix|hockey night|(monday|sunday|thursday) night football|game day|pregame|postgame'
  + '|sports ?(centre|center|night|desk|talk)|sportsnet central|highlights)\\b', 'i')
const NEWS_TITLE = words('news|newscast|noticias|noticiero|nachrichten|newstime|journaal|t[eé]l[eé]journal|tagesschau'
  + '|știri|știrile|stiri|stirile|weather forecast|headline news')

/** What a guide's categories say (most have several: "Series", "Animated", "Sitcom"); undefined: nothing we know */
export function kindOfCategories (categories: string[] | undefined): Kind | undefined {
  if (!categories?.length) return undefined
  const is = (re: RegExp) => categories.some((c) => re.test(c))
  const story = is(STORY)
  if (is(MOVIE)) return 'movie'
  if (is(CHILD)) return 'kids'
  if (is(SPORT) && !story && !is(DOCS)) return 'sports'
  if (is(NEWS) && !story) return 'news'
  if (is(DRAWN) && !story && !is(DOCS)) return 'kids'
  if (is(DOCS) && !is(words('drama|comedy|sitcoms?|sci-?fi|science fiction'))) return 'docs'
  if (is(MUSIC) && !story) return 'music'
  return story || is(SHOW) ? 'series' : undefined
}

/** What the title gives away: only what is plain */
export function kindOfTitle (title: string): Kind | undefined {
  if (nothingOn(title)) return undefined
  return SPORT_TITLE.test(title) ? 'sports' : NEWS_TITLE.test(title) ? 'news' : undefined
}

export const genreOf = (categories: string[] | undefined, title: string): Kind | undefined =>
  nothingOn(title) ? undefined : kindOfCategories(categories) ?? kindOfTitle(title)

/** A title without what a guide hangs on it: "ᴸᶦᵛᵉ", "New:", "S2 E5", "(2019)" */
export const bareTitle = (title: string) => {
  const bare = title
    .replace(/[\u1D2C-\u1D6A\u1DBB\u02B0-\u02B8\u2070-\u209F]+/g, ' ')
    .replace(/^\s*(new|live|premiere)\s*[:!-]\s*/i, '')
    .replace(/\s*[([](new|live|repeat|r|n|hd|\d{4})[)\]]\s*$/i, '')
    .replace(/[\s,:-]+s\d{1,2}(\s*e\d{1,3})?\s*$/i, '')
    .replace(/\s+/g, ' ').trim()
  return bare || title.trim()
}
/** The same title in another guide, however it is written there */
export const kindKey = (title: string) => bareTitle(title).toLowerCase().normalize('NFKD')
  .replace(/\p{M}+/gu, '').replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Is a programme long enough to be that? The show of the same name as a film is half an hour. */
export const longEnough = (kind: Kind, minutes: number) => kind !== 'movie' || minutes >= 55

/** Of what the guides call one title: what two in three agree on, else nothing */
export function agreed (votes: Map<Kind, number>): Kind | undefined {
  let all = 0
  let best: [Kind, number] | undefined
  for (const v of votes) { all += v[1]; if (!best || v[1] > best[1]) best = v }
  return best && best[1] * 3 >= all * 2 ? best[0] : undefined
}

/** One of TMDB's answers to a search, of which only this is looked at */
export interface TmdbHit {
  id?: number
  media_type?: string
  poster_path?: string | null
  release_date?: string
  first_air_date?: string
  title?: string
  name?: string
  original_title?: string
  original_name?: string
  genre_ids?: number[]
  vote_count?: number
}
const ANIMATION = 16, DOCUMENTARY = 99, FAMILY = 10751, FOR_KIDS = 10762, TV_NEWS = 10763

/**
 * Which of TMDB's answers to a title from a guide is that programme. A wrong one is worse than none: when in
 * doubt, nothing.
 */
export function hitOfTmdb (hits: TmdbHit[], title: string, minutes: number): TmdbHit | undefined {
  const key = kindKey(title)
  const some = hits.filter((h) =>
    h && (h.media_type === 'tv' || (h.media_type === 'movie' && longEnough('movie', minutes))))
  const same = some.filter((h) => [h.title, h.name, h.original_title, h.original_name]
    .some((n) => typeof n === 'string' && kindKey(n) === key))
    // (nearly every word is the name of something somewhere: that one has to be known)
    .filter((h) => key.includes(' ') || (h.vote_count ?? 0) >= 20)
  // What runs for an hour and a quarter is the film of that name, what is shorter the show
  const wanted = minutes >= 75 ? 'movie' : 'tv'
  // A title in another language is found by its translation, and comes back under its English name: the first
  // answer is it, if the title is long enough for there to be no doubt
  return same.find((h) => h.media_type === wanted) ?? same[0]
    ?? (some[0] === hits[0] && key.includes(' ') && key.length >= 12 ? some[0] : undefined)
}

/** What TMDB's answers to a title from a guide say it is (the colour it has in the guide) */
export function kindOfTmdb (hits: TmdbHit[], title: string, minutes: number): Kind | undefined {
  const hit = hitOfTmdb(hits, title, minutes)
  if (!hit) return undefined
  const g = new Set(Array.isArray(hit.genre_ids) ? hit.genre_ids : [])
  if (hit.media_type === 'movie') return g.has(DOCUMENTARY) ? 'docs' : 'movie'
  if (g.has(TV_NEWS)) return 'news'
  if (g.has(FOR_KIDS) || (g.has(ANIMATION) && g.has(FAMILY))) return 'kids'
  return g.has(DOCUMENTARY) ? 'docs' : 'series'
}
