// The searches somebody made on this device, the newest first. On a TV a word takes long to type, and what
// was looked for once is looked for again. Kept on the device, for each profile by itself: a profile's
// searches are nobody else's business.

/** As many as are kept */
const KEPT = 12
const key = (profile: string) => 'broadcastr.searches.' + profile

/** The list with this search in front, once (however it was written), and no longer than is kept */
export function withSearch (list: string[], term: string): string[] {
  const t = term.trim().replace(/\s+/g, ' ')
  // (the server answers nothing for a letter: that was no search)
  if (t.length < 2) return list
  return [t, ...list.filter((x) => x.toLowerCase() !== t.toLowerCase())].slice(0, KEPT)
}

export function recentSearches (profile: string): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key(profile)) || '[]')
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string').slice(0, KEPT) : []
  } catch {
    return []
  }
}

/** Returns the list as it is now */
export function rememberSearch (profile: string, term: string): string[] {
  const list = withSearch(recentSearches(profile), term)
  try { localStorage.setItem(key(profile), JSON.stringify(list)) } catch { /* storage off or full */ }
  return list
}

export function forgetSearches (profile: string) {
  try { localStorage.removeItem(key(profile)) } catch { /* storage off */ }
}
