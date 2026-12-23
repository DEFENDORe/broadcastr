// Which country this person is in.

import { userCountry as core } from '@broadcastr/core/lib/region'
import { settingsStore } from '../app/state'

/** Two-letter country the user is in (Settings override, else guessed from the browser). */
export const userCountry = () => core(settingsStore.get().homeCountry)
