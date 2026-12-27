// Tooltips said in more than one place, so a mark means the same thing wherever it shows.

/** The small padlock on a channel, a group, a movie or a show */
export const LOCKED_TIP =
  'Locked: it asks for the parental PIN before it plays, and other apps are not offered it. An admin can remove the lock.'

/** "+2" beside a channel: the same channel in several qualities, merged into one row */
export const versionsTip = (names: (string | undefined)[]) =>
  `This channel comes in ${names.length} streams (${names.filter(Boolean).join(', ')}). They show as one row. Change stream in the player's settings; if one fails to play, the next is tried.`

/** A device at home that came in by the address for away from home (`homeIp`): what it is called, and why */
export const BY_OUTSIDE = 'By the outside address'
export const BY_OUTSIDE_TIP = 'From an address in your home: somebody at home used the address for away from home. '
  + 'Some routers show everybody that way.'
