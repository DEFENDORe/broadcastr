// The guide's second line: where a channel is being watched when that isn't now (rewound, or a programme from the
// archive). Dotted, in the app's colour, beside the red line of now. It follows the player by itself, to the
// quarter minute, so the guide isn't drawn again for it.

import { fmtTime } from '@broadcastr/core/lib/util'
import { usePlayer } from '../player/state'
import { watchedAt } from '../player/position'

/** `xOf`: where a moment is in the guide. `tick`: the mark in the bar of times, not the line through the rows. */
export function PlayLine ({ xOf, tick }: { xOf: (t: number) => number, tick?: boolean }) {
  const at = usePlayer(watchedAt)
  if (!at) return null
  const left = xOf(at)
  // (further back than the guide goes)
  if (left < 0) return null
  if (tick) return <div className="g-play-tick" style={{ left }} />
  return <div className="g-play-line" style={{ left }} title={`You are watching ${fmtTime(at)}`} />
}
