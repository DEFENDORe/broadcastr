// The rows of Discover (Movies, Series): TMDB's lists of what is watched, new and well thought of, what is watched
// most on each of the big streaming services (TMDB has that from JustWatch, who are to be named where it is shown),
// and its genres. A list is known by a word, a group of titles by PICKS + ':' + that word.

/** TMDB's lists, in the order of their rows */
export const LISTS = ['trending', 'fresh', 'popular', 'top'] as const
export type ListName = typeof LISTS[number] | `genre:${number}` | `on:${number}`

/** The streaming services with a row of their own, by TMDB's number for each. One that isn't in a country has none. */
export const SERVICES: [number, string][] = [
  [8, 'Netflix'], [337, 'Disney+'], [9, 'Prime Video'], [1899, 'Max'], [15, 'Hulu'], [350, 'Apple TV+'],
  [531, 'Paramount+'], [386, 'Peacock'], [230, 'Crave'],
]

/** TMDB's genres worth a row of their own, by its number for each: a film's and a show's are not the same */
export const GENRES: Record<'movie' | 'series', [number, string][]> = {
  movie: [
    [28, 'Action'], [12, 'Adventure'], [35, 'Comedy'], [18, 'Drama'], [53, 'Thriller'], [878, 'Science fiction'],
    [27, 'Horror'], [10749, 'Romance'], [16, 'Animation'], [10751, 'Family'], [80, 'Crime'], [14, 'Fantasy'],
    [9648, 'Mystery'], [99, 'Documentaries'], [36, 'History'], [10752, 'War'], [10402, 'Music'], [37, 'Westerns'],
  ],
  series: [
    [18, 'Drama'], [35, 'Comedy'], [10759, 'Action & adventure'], [80, 'Crime'], [10765, 'Sci-fi & fantasy'],
    [9648, 'Mystery'], [16, 'Animation'], [10751, 'Family'], [10762, 'Kids'], [99, 'Documentaries'],
    [10764, 'Reality'], [10768, 'War & politics'], [37, 'Westerns'],
  ],
}

/** What a list is called over its row */
export function listTitle (kind: 'movie' | 'series', list: string): string | undefined {
  if (list === 'trending') return 'Trending this week'
  if (list === 'fresh') return kind === 'movie' ? 'In cinemas now' : 'On the air now'
  if (list === 'popular') return 'Popular'
  if (list === 'top') return 'Top rated'
  if (list.startsWith('on:')) {
    const name = SERVICES.find(([n]) => n === Number(list.slice(3)))?.[1]
    return name && `Popular on ${name}`
  }
  const id = Number(list.slice('genre:'.length))
  return list.startsWith('genre:') ? GENRES[kind].find(([n]) => n === id)?.[1] : undefined
}

/** Where TMDB has a list, and with what. `region`: the country whose streaming services are meant ("CA"). */
export function listPath (
  kind: 'movie' | 'series', list: string, region = 'US'
): { path: string, params: Record<string, string> } {
  const type = kind === 'movie' ? 'movie' : 'tv'
  if (list.startsWith('on:')) {
    return {
      path: `/discover/${type}`,
      params: { with_watch_providers: list.slice(3), watch_region: region, sort_by: 'popularity.desc' },
    }
  }
  if (list === 'trending') return { path: `/trending/${type}/week`, params: {} }
  if (list === 'fresh') return { path: kind === 'movie' ? '/movie/now_playing' : '/tv/on_the_air', params: {} }
  if (list === 'top') return { path: `/${type}/top_rated`, params: {} }
  if (list.startsWith('genre:')) {
    return {
      path: `/discover/${type}`,
      // (what many have seen and rated: without it a genre begins with what came out this week)
      params: { with_genres: list.slice('genre:'.length), sort_by: 'popularity.desc', 'vote_count.gte': '200' },
    }
  }
  return { path: `/${type}/popular`, params: {} }
}

export interface DiscoverRow<T> {
  /** The group these are the beginning of: the whole of it is a list like any other */
  key: string
  name: string
  items: T[]
  /** The group has more than these */
  more?: boolean
}
