// Logos of channels and teams, and posters: loaded through the server, with a fallback when there is no picture,
// and (logos) a look at what they are drawn in so none vanishes into the page behind it.

import { memo, useEffect, useRef, useState } from 'react'
import { imageUrl } from './imageUrl'

const initials = (name: string) =>
  name.replace(/^\s*(\|[^|]{1,6}\|\s*|[A-Z]{2,4}\s*[:|]\s*|[A-Z]{2,3}\s+-\s+)?[^A-Za-z0-9]*/, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase()

const hue = (s: string) => {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360
  return h
}

/**
 * The server answers at once for an image it hasn't fetched yet (so slow artwork never holds the
 * app up) and keeps fetching in the background: show the fallback, then try once more a bit later.
 */
function useRetry (src: string | undefined, fail: () => void, again: () => void): [string, () => void] {
  const [n, setN] = useState(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => { setN(0); return () => clearTimeout(timer.current) }, [src])
  const onError = () => {
    fail()
    if (n > 0 || !src || !/^https?:/i.test(src)) return
    timer.current = setTimeout(() => { setN(1); again() }, 7000 + Math.random() * 3000)
  }
  return [n ? '&r=1' : '', onError]
}

/**
 * What a see-through logo is drawn in. Channel logos are made for one kind of page: a black
 * wordmark vanishes on the dark theme, a white one on the light theme, and nobody picks the
 * providers' artwork. So each logo is looked at once, and the styles put a plate of the opposite
 * tone behind the ones that would be lost ('both': black and white together, readable on neither).
 * '' is everything else: colourful logos, and ones that bring their own background.
 */
export type Ink = 'dark' | 'light' | 'both' | ''

const inks = new Map<string, Ink>()
/** The logo is judged on a small copy: the tone of a wordmark doesn't need more */
const SIDE = 24
/** How much of a logo may be the page's own tone before it gets a plate */
const LOST = 0.18
let probe: CanvasRenderingContext2D | null | undefined

function inkOf (img: HTMLImageElement): Ink {
  if (probe === undefined) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = SIDE
    probe = canvas.getContext('2d', { willReadFrequently: true })
  }
  if (!probe) return ''
  try {
    probe.clearRect(0, 0, SIDE, SIDE)
    probe.drawImage(img, 0, 0, SIDE, SIDE)
    const px = probe.getImageData(0, 0, SIDE, SIDE).data
    let seen = 0
    let dark = 0
    let light = 0
    let clear = 0
    for (let i = 0; i < px.length; i += 4) {
      const alpha = px[i + 3] / 255
      if (alpha < 0.15) { clear++; continue }
      const lum = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]
      seen += alpha
      if (lum < 58) dark += alpha
      else if (lum > 205) light += alpha
    }
    // Hardly any see-through part: the logo brings its own background and reads anywhere
    if (!seen || clear < SIDE * SIDE * 0.06) return ''
    // A part worth keeping is often small (a thin wordmark beside a bold mark): a fifth of the
    // logo going missing is enough to act on
    const lostOnDark = dark / seen > LOST
    const lostOnLight = light / seen > LOST
    return lostOnDark && lostOnLight ? 'both' : lostOnDark ? 'dark' : lostOnLight ? 'light' : ''
  } catch {
    return '' // a picture the page may not read (served from elsewhere): left as it is
  }
}

/**
 * The ink of the logo at `src`, known once its image has loaded: put `onLoad` on the image and
 * the returned ink in a data-ink attribute for the styles.
 */
export function useInk (src: string | undefined): [Ink, (e: { currentTarget: HTMLImageElement }) => void] {
  const [, looked] = useState(0)
  const onLoad = (e: { currentTarget: HTMLImageElement }) => {
    if (!src) return
    if (!inks.has(src)) {
      if (inks.size > 5000) inks.clear()
      inks.set(src, inkOf(e.currentTarget))
    }
    // Drawn again with its plate. Also when another copy of the same logo was the one looked
    // at: this one may have been drawn before that was known.
    if (inks.get(src)) looked((n) => n + 1)
  }
  return [(src && inks.get(src)) || '', onLoad]
}

/** Channel logo with graceful fallback to initials. */
export const Logo = memo(function Logo ({ src, name, className }: { src?: string, name: string, className?: string }) {
  const [failed, setFailed] = useState(false)
  const [retry, onError] = useRetry(src, () => setFailed(true), () => setFailed(false))
  const [ink, onLoad] = useInk(src)
  const url = src && !failed ? imageUrl(src, 80) + retry : undefined
  return (
    <div className={'logo ' + (className || '')} data-ink={(url && ink) || undefined}>
      {url
        ? (
          <img
            src={url}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={onLoad}
            onError={onError}
            draggable={false}
          />
        )
        : <span style={{ background: `hsl(${hue(name)} 35% 28%)` }}>{initials(name) || '?'}</span>}
    </div>
  )
})

/** A team's logo (a fighter's flag), or a dot in its colour when there is none */
export function TeamLogo ({ team }: { team: { logo?: string, color?: string } }) {
  const { logo, color } = team
  const [failed, setFailed] = useState(false)
  const [retry, onError] = useRetry(logo, () => setFailed(true), () => setFailed(false))
  const [ink, onLoad] = useInk(logo)
  if (!logo || failed) return <span className="team-dot" style={{ background: color }} />
  return (
    <img className="team-logo" data-ink={ink || undefined} src={imageUrl(logo, 36) + retry} alt="" loading="lazy"
      referrerPolicy="no-referrer" onLoad={onLoad} onError={onError} />
  )
}

/** Poster image with shimmer placeholder. `fallback` is asked for another image when there's none or it fails. */
export const Poster = memo(function Poster ({ src, name, fallback, prefer, width = 180 }: {
  /** how wide it is shown, about */
  width?: number
  src?: string
  name: string
  fallback?: () => Promise<string | undefined>
  /** ask `fallback` first (src is a weak guess, e.g. an episode still) */
  prefer?: boolean
}) {
  const [alt, setAlt] = useState<string | undefined>(undefined)
  const srcRef = useRef(src)
  srcRef.current = src
  const [tried, setTried] = useState(false)
  const current = alt ?? src
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>(current ? 'loading' : 'failed')
  useEffect(() => {
    setAlt(undefined)
    setTried(false)
    setState(src ? 'loading' : 'failed')
  }, [src])
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  useEffect(() => {
    if (!prefer || !fallback || tried) return
    setTried(true)
    const forSrc = src
    fallback().then((u) => {
      if (mounted.current && u && u !== src && forSrc === srcRef.current) { setAlt(u); setState('loading') }
    }).catch(() => undefined)
  }, [prefer, src]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (state !== 'failed' || tried || !fallback) return
    setTried(true)
    const forSrc = src
    fallback().then((u) => {
      if (mounted.current && u && u !== current && forSrc === srcRef.current) { setAlt(u); setState('loading') }
    }).catch(() => undefined)
  }, [state, tried, fallback]) // eslint-disable-line react-hooks/exhaustive-deps
  const [retry, onError] = useRetry(current, () => setState('failed'), () => setState('loading'))
  const url = current ? imageUrl(current, width) + retry : undefined
  return (
    <div className={'poster ' + state}>
      {url && state !== 'failed' && (
        <img key={url} src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false}
          onLoad={() => setState('ok')} onError={onError} />
      )}
      {state === 'failed' && (
        <span
          className="poster-name"
          style={{
            background: `linear-gradient(160deg, hsl(${hue(name)} 30% 26%), hsl(${(hue(name) + 40) % 360} 30% 14%))`,
          }}
        >
          {name}
        </span>
      )}
    </div>
  )
})
