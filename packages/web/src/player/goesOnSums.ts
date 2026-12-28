// Whether the next episode begins by itself (goesOn.ts).

import type { UserPrefs } from '@broadcastr/core/prefs'

/** So many episodes in a row that nobody touched anything in, the first included */
const IN_A_ROW = 4

/** 'there': it is asked whether anybody is still watching. `alone`: episodes that began by themselves since a press */
export function whatNow (pref: UserPrefs['afterEpisode'], alone: number): 'next' | 'there' | 'ask' | 'stop' {
  if (pref === 'check') return alone + 1 >= IN_A_ROW ? 'there' : 'next'
  return pref
}
