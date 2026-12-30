// A search and its better answer. The first comes from the server's own lists, at once. When TMDB may have proper
// names, posters and an order for what was found, those are asked for behind it and take its place, unless somebody
// has begun to use what is there: nothing may move from under a highlight or a finger.

import { useEffect, useRef, useState } from 'react'
import type { SearchResults } from '../backend/types'
import { useAsync } from '../lib/hooks'
import { search, searchBetter } from './queries'
import { inPlace, refreshed } from './searchInPlace'

export const NOTHING_FOUND: SearchResults = { channels: [], movies: [], series: [] }
const NONE = { term: '', res: NOTHING_FOUND, again: false }

/** TMDB is asked once the typing has paused for this long: each letter of a word is a search of its own here */
const PAUSE = 250
/** After this long somebody has seen the results: they stay where they are */
const SETTLED = 1500
/** What is found, on the pages that search */
const RESULT = '.shelf-item, .card, .title-row, .chip, .tv-hit'

/** What a term finds. `again`: anything that makes it worth finding anew; what is on the page stays where it is. */
export function useSearch (term: string, again?: string) {
  const shown = useRef({ term: NONE.term, res: NONE.res })
  const [found, loading, failed] = useAsync(
    async () => {
      const res = term.length >= 2 ? await search(term) : NOTHING_FOUND
      const was = shown.current
      return was.term === term ? { term, res: refreshed(was.res, res), again: true } : { term, res, again: false }
    }, [term, again], NONE
  )
  const [better, setBetter] = useState<{ of: SearchResults, res: SearchResults } | null>(null)
  useEffect(() => {
    if (!found.res.more) return
    let here = true
    const since = Date.now()
    const timer = setTimeout(() => {
      searchBetter(found.term).then((res) => {
        if (!here || !res) return
        const using = found.again || Date.now() - since > SETTLED || !!document.activeElement?.closest(RESULT)
        setBetter({ of: found.res, res: using ? inPlace(found.res, res) : res })
      }).catch(() => undefined) // (what is there is good enough)
    }, PAUSE)
    return () => { here = false; clearTimeout(timer) }
  }, [found])
  const now = better && better.of === found.res ? { ...found, res: better.res } : found
  useEffect(() => { shown.current = now })
  // (what is there is this term's: finding it anew is nobody's to wait for, or to see fail)
  const waiting = found.term !== term
  return [now, loading && waiting, waiting ? failed : null] as const
}
