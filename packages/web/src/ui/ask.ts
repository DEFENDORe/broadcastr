// "Are you sure?" The browser's own question box can't be answered with a controller (and holds up
// the whole page, controller included, until somebody finds a mouse), so a controller gets the
// question as a list to pick from, with the safe answer first.

import { padMode } from '../input/mode'
import { openChoices } from '../input/picker'

/** Asks before doing something that can't be undone. `yes` is what the button that does it says. */
export function ask (question: string, yes: string): Promise<boolean> {
  if (!padMode()) return Promise.resolve(window.confirm(question))
  return new Promise((resolve) => {
    openChoices(question, [
      { label: 'Cancel', run: () => resolve(false) },
      { label: yes, run: () => resolve(true) },
    ], () => resolve(false))
  })
}
