// Sorts programmes into a few genre buckets for colour-coding and the "Sports on now" filter.
// Uses XMLTV categories first (many languages), then falls back to title patterns.

const RULES: [string, RegExp][] = [
  [
    'sports',
    /\b(sports?|sport|football|soccer|hockey|basketball|baseball|tennis|golf|boxing|ufc|mma|wrestling|motorsport|racing|f1|formula|cricket|rugby|nfl|nba|nhl|mlb|mls|ncaa|cfl|olympic|fútbol|futbol|deportes|fußball|calcio|athletics|curling|lacrosse|darts|snooker|cycling|nascar)\b/i,
  ],
  ['news', /\b(news|nachrichten|noticias|journal|actualités|actualites|politics|weather|current affairs)\b/i],
  ['kids', /\b(kids|children|childrens|animation|cartoons?|family|enfants|kinder|infantil|preschool)\b/i],
  ['movie', /\b(movies?|film|cinema|feature film|spielfilm|película|pelicula)\b/i],
  ['docs', /\b(documentary|documentaries|docu|nature|history|science|documentaire|dokumentation)\b/i],
  ['music', /\b(music|concert|musik|musique)\b/i],
  ['series', /\b(series|drama|comedy|sitcom|soap|reality|talk show|game show|entertainment)\b/i],
]
const SPORT_TITLE =
  /\b(vs\.?|v\.|@)\s|\b(nhl|nfl|nba|mlb|mls|ncaa[fb]?|cfl|ufc|wwe|premier league|champions league|la ?liga|serie a|bundesliga|ligue 1|grand prix|hockey night|monday night football|sunday night football|thursday night football|game day|pregame|postgame|highlights)\b/i

export function genreOf (categories: string[] | undefined, title: string): string | undefined {
  if (categories?.length) {
    const text = categories.join(' | ')
    for (const [g, re] of RULES) if (re.test(text)) return g
  }
  if (SPORT_TITLE.test(title)) return 'sports'
  return undefined
}
