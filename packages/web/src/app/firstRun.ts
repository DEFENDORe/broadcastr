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
}

const store = createStore<State>({ step: 'what' })
export const useFirstRun = () => useStore(store, (s) => s)

export const firstRun = {
  go: (step: FirstRunStep) => store.set({ step }),
  loading: (sourceId: string, before?: number) => store.set({ step: 'loading', sourceId, before }),
  done: () => store.set({ step: 'what', sourceId: undefined }),
}
