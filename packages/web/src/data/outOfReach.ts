// Which providers have no stream left for this device. What it plays itself doesn't count: that ends when another
// channel is asked for. (With a provider that allows one stream, everything would be out of reach otherwise.)

import type { NowSource } from './now'
import type { PlayItem } from '../player/state'

export function outOfReach (sources: NowSource[], playing: PlayItem | null): string[] {
  return sources.filter((s) => {
    if (!s.full) return false
    // (a programme from the archive isn't among what the server knows a device by)
    const archive = playing?.kind === 'catchup' && playing.channel.sourceId === s.id ? 1 : 0
    return s.inUse - (s.yours ?? 0) - archive >= s.limit
  }).map((s) => s.id)
}
