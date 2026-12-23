// What is playing, wherever that is: here, or on the device this one drives. For everything that marks it.

import { usePlayer, watching } from '../player/state'
import { whatPlays, type Playing } from '../player/whatPlays'
import { drivenOf, itemRef, useRemotes } from './remotes'

export function usePlaying (): Playing | null {
  const here = usePlayer((s) => {
    const on = watching(s)
    return on && whatPlays(itemRef(on), s)
  })
  const there = useRemotes((s) => {
    const d = drivenOf(s)
    return d?.state?.item && d.state.status !== 'error' ? whatPlays(d.state.item, d.state, d.name) : null
  })
  return here ?? there
}

/** …if that is a channel: live, or a programme from its archive */
export function useChannelPlaying (): Playing | null {
  const playing = usePlaying()
  return playing?.kind === 'live' || playing?.kind === 'catchup' ? playing : null
}
