// Something that can be done about what has just happened ("starting now": Watch). A mouse or a finger gets a note
// with a button on it. The arrows of a controller or a remote never reach a note, so there it is a question.

import { toast } from '../app/state'
import { padMode } from '../input/mode'
import { asking, askWhich } from './Question'

export function offer (text: string, action: { label: string, icon: string, run: () => void }) {
  // (a question that is open already is not taken away for it)
  if (!padMode() || asking()) { toast(text, 'info', action); return }
  void askWhich<boolean>({
    title: text,
    body: '',
    answers: [
      { value: false, label: 'Not now', icon: 'close' },
      { value: true, label: action.label, icon: action.icon },
    ],
    until: Date.now() + 20_000,
  }).then((yes) => { if (yes) action.run() })
}
