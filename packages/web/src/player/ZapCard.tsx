// Between two channels: the colours of the last picture, dimmed, with the new channel's logo, in place of a black
// screen with a spinner.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Logo } from '../ui/Logo'
import { lastPicture } from './lastPicture'
import { usePlayer } from './state'
import { Working } from './Working'

/** It fades away once the new picture is there (ms; the same in styles/player.css) */
const FADE = 250

export function ZapCard () {
  const channel = usePlayer((s) => s.item?.kind === 'live' ? s.item.channel : null)
  // (the first picture is here a moment before it moves: it is shown at once, and moves by the time this has faded)
  const waiting = usePlayer((s) => s.item?.kind === 'live' && s.status === 'loading' && !s.pictured)
  const [shown, setShown] = useState(waiting)
  const back = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (waiting) { setShown(true); return }
    const t = setTimeout(() => setShown(false), FADE)
    return () => clearTimeout(t)
  }, [waiting])
  useLayoutEffect(() => {
    const picture = lastPicture()
    if (picture && back.current && picture.parentNode !== back.current) back.current.prepend(picture)
  })
  if (!channel || (!waiting && !shown)) return null
  return (
    <div ref={back} className={'zap' + (waiting ? '' : ' gone')}>
      <div className="zap-what">
        <Logo src={channel.logo} name={channel.name} />
        <span className="zap-wait" />
        {waiting && <Working />}
      </div>
    </div>
  )
}
