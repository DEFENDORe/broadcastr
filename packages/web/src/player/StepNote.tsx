// The note over the picture while this device gets in step with another (watching together). Until the other
// one is there the picture may stand still for some seconds, and nobody should have to wonder whether
// anything is happening. The device that leads says so too when its picture jumps to where a phone is: the
// people looking at it didn't ask for that.

import { useEffect, useState } from 'react'
import { useTogether } from '../app/togetherStore'
import { usePlayer } from './state'

/** Further off than this (ms) is worth telling; closer is a correction of a moment */
const FAR = 500
/** …and only what lasts this long (ms): a note that flashes by says nothing */
const LASTS = 600

export function StepNote () {
  const other = useTogether((t) => t.with)
  const state = useTogether((t) => t.state)
  const off = useTogether((t) => t.off)
  const status = usePlayer((s) => s.status)
  const led = useTogether((t) => t.led)
  const meeting = useTogether((t) => t.meeting)
  const busy = other
    ? state === 'starting' || state === 'loading there'
      || (state === 'catching up' && (status !== 'playing' || off === null || Math.abs(off) > FAR))
    : meeting && led.length > 0
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!busy) { setShown(false); return }
    const t = setTimeout(() => setShown(true), LASTS)
    return () => clearTimeout(t)
  }, [busy])
  const name = other?.name ?? (led.length === 1 ? led[0] : 'another device')
  if (!shown || (!other && !led.length)) return null
  return (
    <div className="step-note" role="status">
      <span className="spinner small" />
      <span>{state === 'loading there' && other ? `${name} is loading…` : `Getting in step with ${name}…`}</span>
    </div>
  )
}
