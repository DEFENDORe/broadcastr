// "Are you sure?", as a dialog of the app's own (Question.tsx). Never the browser's question box: a controller can't
// answer it, it holds up the whole page, and over a video that has the full screen it ends that or doesn't show at all.

import { askWhich } from './Question'

/**
 * Asks before doing something that can't be undone. `yes` is what the button that does it says; `danger` makes it red,
 * for what takes something away. The question itself is the heading, and what follows it is said under it.
 */
export async function ask (question: string, yes: string, danger?: 'danger'): Promise<boolean> {
  const { title, body } = inTwo(question)
  return !!await askWhich<boolean>({
    title,
    body,
    short: true,
    answers: [
      { value: false, label: 'Cancel', icon: 'close' },
      { value: true, label: yes, icon: 'check', danger: !!danger },
    ],
  })
}

/** The question, and what is said after it. (A title may have a question mark in it: "Who Is It?" is no end.) */
export function inTwo (question: string): { title: string, body: string } {
  const end = /\?(?= [A-Z])(?![^"“”]*["”](?:\?|$))/.exec(question)?.index
  if (end === undefined) return { title: question, body: '' }
  return { title: question.slice(0, end + 1), body: question.slice(end + 2) }
}
