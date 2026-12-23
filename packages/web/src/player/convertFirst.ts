// Films whose picture this device would not show when the server only repackaged it: it reads the
// stream's details, then never draws a frame, without an error. (An iPhone did that with long HLS
// segments, which the server no longer makes; this stays for whatever else does it.) Finding out
// takes seconds every time, so such a film is converted straight away from then on. Kept per
// device, in local storage, the newest few hundred.

import { rememberedIds } from '../lib/remembered'

// (what was kept under the name before this one had films in it that were only skipped in at a bad moment)
const films = rememberedIds('broadcastr.convertFirst2')

/** This film didn't show a picture here when repackaged: convert it */
export const convertFirst = films.has
export const rememberConvertFirst = films.add
