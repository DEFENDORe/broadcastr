// The key TMDB is asked with: an admin's own, else the one this copy came with. The apps on the releases page have
// one built in (build.mjs puts it there, from a secret of the repository), so posters work without signing up
// anywhere. It isn't in the code: a copy built from it has none, unless BROADCASTR_TMDB_KEY gives it one.
// Anybody who looks can find it in the app, so it is worth nothing to a thief; still, it isn't shown or sent about.

import type { ServerSettings } from '@broadcastr/core/serverSettings'

declare const __TMDB_KEY__: string | undefined

const included = (process.env.BROADCASTR_TMDB_KEY || (typeof __TMDB_KEY__ === 'string' ? __TMDB_KEY__ : '')).trim()

/** Is there a key without anybody having entered one? */
export const keyIncluded = !!included

export const tmdbKey = (s: ServerSettings) => s.tmdbKey.trim() || included

/** Nothing is asked of TMDB unless this is so */
export const tmdbOn = (s: ServerSettings) => s.tmdbEnabled && !!tmdbKey(s)
