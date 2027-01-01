// The closed captions of a channel that the app's own player plays: it reads them itself, and says what is on the
// caption screen just now. (With the page's player the server reads them: liveCaptions.ts.)

import { createStore } from '../lib/store'

export const captionStore = createStore({ text: '' })
