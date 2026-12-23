// What a key just did, over the picture.

import { useState, useEffect } from 'react'
import { useStore } from '../lib/store'
import { Icon } from '../ui/Icon'
import { osdStore } from './note'
import { usePlayer } from './state'
import { useStill } from './stills'

/** What a key just did, shown briefly over the picture: the volume, or how far a skip has got */
export function Osd () {
  const o = useStore(osdStore, (s) => s)
  const [gone, setGone] = useState(true)
  const stills = usePlayer((p) => p.stills)
  const unit = usePlayer((p) => p.timeshift) ? 1000 : 1
  // (the first press has jumped already: what is there is on the screen)
  const still = useStill(stills, gone || o.place === undefined ? null : o.place / unit)
  useEffect(() => {
    if (!o.n || Date.now() - o.n > 1400) return
    setGone(false)
    const t = setTimeout(() => setGone(true), 1400)
    return () => clearTimeout(t)
  }, [o.n])
  if (gone) return null
  return (
    <div className={'pc-osd' + (still ? ' with-still' : '')} role="status" aria-live="polite">
      {still && <img className="still" src={still} alt="" />}
      <Icon
        name={o.kind === 'volume' ? (o.level === 0 ? 'mute' : 'volume')
          : o.kind === 'clock' ? 'moon'
          : o.kind === 'back' ? 'left'
          : 'right'}
        size={22}
      />
      <span>{o.text}</span>
      {o.kind === 'volume' && (
        <span className="pc-osd-bar"><span style={{ width: `${(o.level ?? 0) * 100}%` }} /></span>
      )}
    </div>
  )
}
