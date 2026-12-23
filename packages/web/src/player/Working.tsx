// What the player is waiting for, in words, once that takes longer than a moment: under its spinner (Controls.tsx)
// and, between two channels, under the new one's logo (ZapCard.tsx), which lies over the spinner.

import { useEffect, useState } from 'react'
import { usePlayer } from './state'

export function Working () {
  const status = usePlayer((s) => s.status)
  const waiting = usePlayer((s) => s.waiting)
  const reconnecting = usePlayer((s) => s.reconnecting > 0)
  const [long, setLong] = useState(false)
  useEffect(() => {
    setLong(false)
    const t = setTimeout(() => setLong(true), 2000)
    return () => clearTimeout(t)
  }, [status])
  const words = waiting
    ? 'Your provider says all its streams are in use. Trying again…'
    : reconnecting ? 'Reconnecting…' : !long ? '' : status === 'loading' ? 'Loading…' : 'Getting it going again…'
  return <span className="pc-words" role="status">{words}</span>
}
