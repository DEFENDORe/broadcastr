// The remote itself: what plays on the other device with the player's buttons, the arrows, OK and Back, and a text
// box in place of the arrows while that device waits for something to be typed.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { RemoteDevice, RemoteKey, RemoteState } from '@broadcastr/core/remote'
import { bringHere, drive, placeOf, remotesStore, stopDriving, tell, useRemotes } from '../app/remotes'
import { follow, unfollow } from '../app/together'
import { inStepWords, setNudge, setQuiet, useTogether } from '../app/togetherStore'
import { closeDialog } from '../app/nav'
import { useNow } from '../lib/hooks'
import { clamp, fmtDuration, fmtTime } from '@broadcastr/core/lib/util'
import { player } from '../player/controller'
import { itemTitle, usePlayer } from '../player/state'
import { useStill } from '../player/stills'
import { Icon, SkipIcon } from './Icon'
import { Toggle } from '../views/settings/parts'
import { DEVICE_ICONS, HERE, X, playingIn } from './remoteParts'

/** Down this long (ms), a button is being held; said again this often while it is */
const HELD = 380
const AGAIN = 600
/** Holding OK is another button (what you can do with this): the same wait as on a TV's remote */
const OK_HELD = 500
/** Volume goes on by a step this often (ms) while held */
const VOLUME_STEP = 170

/** A finger's press ends in a click too, which is the same press again: only a click by itself counts (ms) */
let touched = -Infinity
const byItself = () => performance.now() - touched > 700

/** Press and hold with a finger. A click without one (a keyboard, a screen reader) is a press. */
function useHold ({ press, after, hold, every, up }: {
  press: () => void
  after: number
  hold: () => void
  every?: number
  up?: () => void
}) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const holding = useRef(false)
  const latest = useRef({ press, hold, up })
  latest.current = { press, hold, up }
  const end = () => {
    touched = performance.now()
    clearTimeout(timer.current)
    if (holding.current) latest.current.up?.()
    holding.current = false
  }
  useEffect(() => end, []) // eslint-disable-line react-hooks/exhaustive-deps
  const again = () => {
    holding.current = true
    latest.current.hold()
    if (every) timer.current = setTimeout(again, every)
  }
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button) return
      e.currentTarget.setPointerCapture?.(e.pointerId)
      navigator.vibrate?.(8)
      latest.current.press()
      clearTimeout(timer.current)
      timer.current = setTimeout(again, after)
    },
    onPointerUp: end,
    onPointerCancel: end,
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    onClick: () => { if (byItself()) latest.current.press() },
  }
}

function Arrow ({ dir, label }: { dir: 'up' | 'down' | 'left' | 'right', label: string }) {
  const hands = useHold({
    press: () => void tell({ do: 'tap', key: dir }),
    after: HELD,
    hold: () => void tell({ do: 'hold', key: dir }),
    every: AGAIN,
    up: () => void tell({ do: 'up', key: dir }),
  })
  return <button className={'rk-arrow ' + dir} aria-label={label} {...hands}><Icon name={dir} size={28} /></button>
}

/** OK counts when it is let go of, as holding it means something else */
function Ok () {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const down = useRef(false)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <button className="rk-ok" aria-label="OK" title="OK. Hold it for what you can do with this."
      onPointerDown={(e) => {
        if (e.button) return
        e.currentTarget.setPointerCapture?.(e.pointerId)
        navigator.vibrate?.(8)
        down.current = true
        timer.current = setTimeout(() => {
          down.current = false
          navigator.vibrate?.(18)
          void tell({ do: 'tap', key: 'options' })
        }, OK_HELD)
      }}
      onPointerUp={() => {
        touched = performance.now()
        clearTimeout(timer.current)
        if (down.current) void tell({ do: 'tap', key: 'ok' })
        down.current = false
      }}
      onPointerCancel={() => { clearTimeout(timer.current); down.current = false }}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => { if (byItself()) void tell({ do: 'tap', key: 'ok' }) }}
    >OK</button>
  )
}

const Key = ({ k, icon, label, title }: { k: RemoteKey, icon: string, label: string, title: string }) => (
  <button className="rk" title={title} onClick={() => { navigator.vibrate?.(8); void tell({ do: 'tap', key: k }) }}>
    <Icon name={icon} size={22} />
    <small>{label}</small>
  </button>
)

function Volume ({ by }: { by: 1 | -1 }) {
  const step = () => void tell({ do: 'player', what: 'volume', by })
  const hands = useHold({ press: step, after: HELD, hold: step, every: VOLUME_STEP })
  return (
    <button className="rk-round" aria-label={by > 0 ? 'Louder' : 'Quieter'} {...hands}>
      <Icon name={by > 0 ? 'plus' : 'minus'} size={22} />
    </button>
  )
}

export function Pad ({ d, onList }: { d: RemoteDevice, onList: () => void }) {
  const s = d.state
  const on = !!s?.item
  const together = useTogether((t) => t)
  const mirrored = together.with?.id === d.id
  const here = usePlayer((p) => (p.item ? itemTitle(p.item) : ''))
  return (
    <>
      <div className="remote-head">
        <button className="remote-which" onClick={onList} title="Pick another device">
          <span className="device-icon"><Icon name={DEVICE_ICONS[d.kind]} size={20} /></span>
          <span className="device-name"><small>Controlling</small><b>{d.name}</b></span>
          <Icon name="down" size={16} />
        </button>
        <X title="Close the remote. What you pick still plays there." />
      </div>

      <div className={'remote-now' + (on ? '' : ' none')}>
        {s && on
          ? <Playing d={d} s={s} />
          : (
            <p className="muted">
              {d.busy ? 'Somebody else is watching on it. What you pick here takes its place.'
                : d.cast ? 'Nothing is playing. Pick something on this device, and it plays there.'
                : s?.hidden
                ? `broadcastr is in the background on ${d.name}. Bring it to the front there.`
                : 'Nothing is playing. Find something with the arrows, or pick it on this device.'}
            </p>
          )}
      </div>

      {d.cast ? null : s?.typing ? <Typing key={s.typing.label} what={s.typing} /> : (
        <div className="remote-pad">
          <Key k="back" icon="arrowLeft" label="Back" title="Back, or close what is open" />
          <div className="rk-ring">
            <Arrow dir="up" label="Up" />
            <Arrow dir="left" label="Left" />
            <Ok />
            <Arrow dir="right" label="Right" />
            <Arrow dir="down" label="Down" />
          </div>
          <Key k="options" icon="more" label="Options" title="What you can do with this (the same as holding OK)" />
        </div>
      )}

      <div className="remote-row">
        {d.cast ? <span className="rk" aria-hidden="true" />
          : <Key k="search" icon="search" label="Search" title="Search, and type it on this device" />}
        <div className="rk-volume" role="group" aria-label="Volume">
          <Volume by={-1} />
          <button
            className={'rk-round' + (s?.muted ? ' on' : '')}
            disabled={!s}
            onClick={() => void tell({ do: 'player', what: 'mute', to: s?.muted ? 0 : 1 })}
            aria-label={s?.muted ? 'Sound on' : 'Mute'}
            title={s?.muted ? 'Sound on' : 'Mute'}
          >
            <Icon name={s?.muted ? 'mute' : 'volume'} size={22} />
          </button>
          <Volume by={1} />
        </div>
        {on && !d.cast
          ? (
            <Key
              k="video"
              icon={s!.full ? 'mini' : 'fullscreen'}
              label={s!.full ? 'Browse' : 'Picture'}
              title={s!.full ? 'Make the picture small and show the pages' : 'The picture over the whole screen'}
            />
          )
          : <span className="rk" aria-hidden="true" />}
      </div>

      {(on || mirrored) && !d.cast && (
        <div className="remote-step">
          <div className="remote-too">
            <span className="device-name">
              <b>Picture here too</b>
              <small>{mirrored ? `Both show the same: ${inStepWords(together)}` : 'The same on both, at the same moment'}</small>
            </span>
            <Toggle
              label="Picture here too"
              checked={mirrored}
              // (the picture is what was asked for: the remote makes way for it, and is one tap away in its bar)
              onChange={(yes) => {
                if (yes) { void follow(d); closeDialog(); return }
                unfollow(true)
                void player.stop()
              }}
            />
          </div>
          {mirrored && (
            <div className="remote-sound">
              <button
                className="btn ghost small"
                onClick={() => setNudge(together.nudge - 20)}
                title="The sound here, 20 ms later"
              >
                Later
              </button>
              <span className="small" title="How much earlier or later this device plays, for sound that comes late">
                {together.nudge ? `${Math.abs(together.nudge)} ms ${together.nudge > 0 ? 'earlier' : 'later'}` : 'Sound as it is'}
              </span>
              <button
                className="btn ghost small"
                onClick={() => setNudge(together.nudge + 20)}
                title="The sound here, 20 ms earlier"
              >
                Earlier
              </button>
              <button
                className={'btn small' + (together.quiet ? '' : ' ghost')}
                onClick={() => setQuiet(!together.quiet)}
                title={`While it mirrors, the sound comes from ${d.name} only`}
              >
                <Icon name={together.quiet ? 'mute' : 'volume'} size={14} />
                {together.quiet ? 'No sound here' : 'Sound here too'}
              </button>
            </div>
          )}
        </div>
      )}
      <div className="remote-foot">
        {here && !mirrored && (
          <button
            className="btn ghost small"
            onClick={() => drive(d, true)}
            title={`${here} stops here and carries on on ${d.name}`}
          >
            <Icon name="cast" size={14} />
            Move it there
          </button>
        )}
        {on && (
          <button
            className="btn ghost small"
            onClick={() => void bringHere().then(() => { if (!remotesStore.get().driving) closeDialog() })}
            title={`Stop it on ${d.name} and carry on watching here`}
          >
            <Icon name={HERE} size={14} />
            Move it here
          </button>
        )}
        {on && d.cast && (
          <button
            className="btn ghost small"
            onClick={() => void tell({ do: 'player', what: 'stop' })}
            title={`Close what plays on ${d.name}`}
          >
            <Icon name="stop" size={14} />
            Stop
          </button>
        )}
        <button
          className="btn small"
          onClick={() => { stopDriving(); closeDialog() }}
          title={`What you pick plays here again. ${d.name} carries on.`}
        >
          Disconnect
        </button>
      </div>
    </>
  )
}

/** What plays there, its place in time, and the player's buttons */
function Playing ({ d, s }: { d: RemoteDevice, s: RemoteState }) {
  useNow(1000)
  const place = useRemotes((all) => Math.floor(placeOf(all, d) / (s.timeshift ? 1000 : 1)))
  const heard = useRemotes((all) => all.heard)
  // Where the finger is on the line, and for a moment after it was let go of: until the other device has got there
  const [want, setWant] = useState<number | null>(null)
  useEffect(() => {
    if (want === null) return
    const t = setTimeout(() => setWant(null), 2500)
    return () => clearTimeout(t)
  }, [want])
  const unit = s.timeshift ? 1000 : 1
  const on = playingIn(s)
  // (live: nothing to show until the first of it has arrived)
  const canSeek = s.timeshift ? !s.live || s.from > 0 : !s.live && s.to > 0
  const from = Math.floor(s.from / unit)
  const to = Math.floor((s.to + (s.live && on ? d.age + performance.now() - heard : 0)) / unit)
  // (live is the end of the line, as on the device's own: player/Timeline.tsx)
  const at = clamp(want ?? (s.live && s.atLive ? to : place), from, Math.max(from, to))
  const clock = (n: number) => s.live ? fmtTime(n * 1000) : fmtDuration(n)
  const go = () => { if (want !== null) void tell({ do: 'player', what: 'seek', to: want * unit }) }
  // The picture at that place, while the finger is on the line (as over the player's own bar)
  const [held, setHeld] = useState(false)
  const pictured = held && want !== null && !(s.stillsFrom && want * unit < s.stillsFrom)
    // (a provider's film: of the parts read over there, a little in from their edges, where a picture begins)
    && (!s.stillsOf || s.stillsOf.some(([a, b]) => want >= a && want <= b - 2))
  const still = useStill(s.stills ?? '', pictured ? want : null)
  const btn = (label: string, run: () => void, icon: ReactNode, cls = '') => (
    <button
      className={'rk-round ' + cls}
      onClick={() => { navigator.vibrate?.(8); run() }}
      aria-label={label}
      title={label}
    >
      {icon}
    </button>
  )
  return (
    <>
      <div className="remote-title">
        <b>{s.title}</b>
        <small className={s.status === 'error' ? 'err' : ''}>{s.sub}</small>
      </div>
      {canSeek && to > from && (
        <div className="remote-time">
          <span>{clock(at)}</span>
          <div
            className="remote-line"
            style={{ '--part': `${(at - from) / (to - from) * 100}%` } as React.CSSProperties}
          >
            <input
              type="range"
              min={from}
              max={to}
              step={1}
              value={at}
              aria-label="Place in time"
              onChange={(e) => setWant(Number(e.target.value))}
              onPointerDown={() => setHeld(true)} onKeyDown={() => setHeld(true)}
              onPointerUp={() => { setHeld(false); go() }} onKeyUp={() => { setHeld(false); go() }}
              onPointerCancel={() => setHeld(false)} onBlur={() => setHeld(false)}
            />
            {still && (
              <div className="remote-still">
                <img className="still" src={still} alt="" />
                <span>{clock(want!)}</span>
              </div>
            )}
          </div>
          {s.live
            ? (
              <button
                className={'live-chip' + (s.atLive ? ' at' : '')}
                disabled={s.atLive}
                onClick={() => void tell({ do: 'player', what: 'live' })}
              >
                <span className="dot" />
                LIVE
              </button>
            )
            : <span>{clock(to)}</span>}
        </div>
      )}
      {s.part && (
        <button className="btn small remote-part" onClick={() => void tell({ do: 'player', what: 'part' })}>
          <Icon name="forward" size={16} />
          {s.part}
        </button>
      )}
      <div className="remote-transport">
        {s.live
          ? btn(
            'Previous channel',
            () => void tell({ do: 'player', what: 'channel', by: -1 }),
            <Icon name="up" size={22} />
          )
          : btn('Stop', () => void tell({ do: 'player', what: 'stop' }), <Icon name="stop" size={20} />)}
        {canSeek
          && btn(
            'Back 10 seconds',
            () => void tell({ do: 'player', what: 'skip', by: -10 }),
            <SkipIcon dir="back" seconds={10} />
          )}
        {btn(
          on ? 'Pause' : 'Play',
          () => void tell({ do: 'player', what: on ? 'pause' : 'play' }),
          <Icon name={on ? 'pause' : 'play'} size={28} />,
          'big'
        )}
        {canSeek
          && btn(
            'Forward 30 seconds',
            () => void tell({ do: 'player', what: 'skip', by: 30 }),
            <SkipIcon dir="forward" seconds={30} />
          )}
        {s.live
          ? btn(
            'Next channel',
            () => void tell({ do: 'player', what: 'channel', by: 1 }),
            <Icon name="down" size={22} />
          )
          : <span className="rk-round" aria-hidden="true" />}
      </div>
    </>
  )
}

/** The other device has a text box open: this one has the better keyboard */
function Typing ({ what }: { what: NonNullable<RemoteState['typing']> }) {
  const [text, setText] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const type = (next: string) => {
    setText(next)
    // (what is typed quickly goes as one)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void tell({ do: 'text', text: next }), 120)
  }
  return (
    <form
      className="remote-typing"
      onSubmit={(e) => {
        e.preventDefault()
        clearTimeout(timer.current)
        void tell({ do: 'text', text, done: true })
      }}
    >
      <label>{what.label}
        <input
          autoFocus
          value={text}
          onChange={(e) => type(e.target.value)}
          type={what.secret ? 'password' : 'text'}
          inputMode={what.digits ? 'numeric' : undefined}
          maxLength={500} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="Type it here"
        />
      </label>
      <div className="row end">
        <button type="button" className="btn ghost" onClick={() => void tell({ do: 'tap', key: 'back' })}>
          Cancel
        </button>
        <button className="btn">Done</button>
      </div>
    </form>
  )
}
