// Where somebody is in the first-run guide (views/FirstRun.tsx). It is kept out of the view because
// the app has to know: once there is a source it would show its pages again, and the guide isn't
// finished then.

import { createStore, useStore } from '../lib/store'

export type FirstRunStep = 'what' | 'login' | 'taste' | 'loading'
interface State {
  step: FirstRunStep
  /** The source being added: the guide stays until it is done */
  sourceId?: string
  /** When that source was last loaded before now (tried again with other answers) */
  before?: number
  /**
   * Why the step that is shown was come back to. Kept here because the step that asked is off the page by the
   * time it is known, and put there anew: what it had to say itself was never seen.
   */
  problem?: string
}

const store = createStore<State>({ step: 'what' })
export const useFirstRun = () => useStore(store, (s) => s)

export const firstRun = {
  go: (step: FirstRunStep, problem?: string) => store.set({ step, problem }),
  loading: (sourceId: string, before?: number) => {
    store.set({ step: 'loading', sourceId, before, problem: undefined })
  },
  done: () => store.set({ step: 'what', sourceId: undefined, problem: undefined }),
}
