// Another device driven from here: the list of devices (picking one is driving it), and the bar that says what plays
// over there while you go on browsing here (app/remotes.ts does the talking; the remote itself is RemotePad.tsx).

import { useState } from 'react'
import type { RemoteDevice } from '@broadcastr/core/remote'
import { drive, drivenOf, stopDriving, tell, useRemotes } from '../app/remotes'
import { useMirrored } from '../app/togetherStore'
import { closeDialog, openDialog } from '../app/nav'
import { useApp } from '../app/state'
import { leaveFull } from '../player/controller'
import { playerStore, usePlayer } from '../player/state'
import { playerTurned } from './PhoneOrientation'
import { Icon } from './Icon'
import { Pad } from './RemotePad'
import { DEVICE_ICONS, HERE, X, playingIn } from './remoteParts'

export function openRemote () {
  // (the big player is drawn on its side on an upright phone, and what is over it with it)
  if (playerStore.get().mode === 'full' && playerTurned()) leaveFull()
  openDialog({ kind: 'remote' })
}

/** The way in: a remote. Only there while there is another device to use it on, and lit while one is driven. */
export function RemoteButton ({ className, size = 21 }: { className: string, size?: number }) {
  const driven = useRemotes(drivenOf)
  const casts = useRemotes((s) => s.devices.some((d) => d.cast))
  if (!useOtherDevices()) return null
  const says = driven
    ? `You are controlling ${driven.name}. Open its remote.`
    : 'Play on another device, control it from here, or show its picture here too'
  return (
    <button className={className + (driven ? ' on' : '')} onClick={openRemote} aria-label={says} title={says}>
      <Icon name={casts && !driven ? 'cast' : 'remote'} size={size} />
    </button>
  )
}

/** Is there another device to play on? (Or one being driven) */
export const useOtherDevices = () => useRemotes((s) => s.devices.length > 0 || !!s.driving)

const doing = (d: RemoteDevice) =>
  d.busy ? 'Somebody else is watching on it'
    : d.state?.item ? `${playingIn(d.state) ? 'Playing' : 'Paused'}: ${d.state.title}`
    : d.state?.hidden ? 'In the background'
    : 'Nothing playing'

export function RemoteDialog () {
  const driven = useRemotes(drivenOf)
  const [picking, setPicking] = useState(!driven)
  // (it went away, or was let go of)
  const list = picking || !driven
  return (
    <div className="dialog-backdrop remote-back" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <div
        className="dialog remote"
        role="dialog"
        aria-modal="true"
        aria-label={!list ? `Remote for ${driven.name}` : 'Devices'}
        data-nav-scope
      >
        {!list ? <Pad d={driven} onList={() => setPicking(true)} />
          : <DeviceList onPick={(d) => {
            // (whoever picks a TV to cast to means what is on here, unless something plays there already)
            if (d.id !== driven?.id) drive(d, !!d.cast && !d.busy && !d.state?.item)
            setPicking(false)
          }} />}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- Which device

function DeviceList ({ onPick }: { onPick: (d: RemoteDevice) => void }) {
  const devices = useRemotes((s) => s.devices)
  const driven = useRemotes(drivenOf)
  const me = useApp((s) => s.user?.name)
  return (
    <>
      <div className="remote-head"><h2>Devices</h2><X /></div>
      <div className="remote-devices">
        {driven && (
          <Row
            icon={HERE}
            name="This device"
            sub={`Stop controlling ${driven.name}. What you pick plays here again.`}
            onClick={() => { stopDriving(); closeDialog() }}
          />
        )}
        {devices.map((d) => (
          <Row
            key={d.id}
            icon={d.cast ? 'cast' : DEVICE_ICONS[d.kind]}
            name={d.name}
            sub={(d.id === driven?.id ? 'You are controlling it · ' : '') + doing(d)}
            on={d.id === driven?.id}
            onClick={() => onPick(d)}
          />
        ))}
      </div>
      {!devices.length && (
        <p className="remote-none muted">
          No other device is connected. Open broadcastr on your TV, console or computer
          {me ? <>, signed in as <b>{me}</b></> : null}
          , and it turns up here by itself. So does a Chromecast on the server's network.
        </p>
      )}
    </>
  )
}

const Row = ({ icon, name, sub, on, onClick }: {
  icon: string
  name: string
  sub: string
  on?: boolean
  onClick: () => void
}) => (
  <button className={'remote-device' + (on ? ' on' : '')} aria-pressed={on} onClick={onClick}>
    <span className="device-icon"><Icon name={icon} size={22} /></span>
    <span className="device-name"><b>{name}</b><small>{sub}</small></span>
    {on && <Icon name="check" size={18} />}
  </button>
)

// ---------------------------------------------------------------- While browsing

/**
 * Along the bottom, where the small player would be, in the app's own colour for as long as another device is
 * controlled: that is easily forgotten, and then a film picked here starts in the living room. While that device's
 * picture is shown here too and the small player is there, the two are one bar (player/MiniControls.tsx).
 */
export function RemoteBar () {
  const d = useRemotes(drivenOf)
  const mirrored = useMirrored()
  const small = usePlayer((p) => !!p.item && p.mode === 'mini')
  if (!d || (mirrored && small)) return null
  const s = d.state
  const on = playingIn(s)
  return (
    <div className="remote-bar">
      <button className="remote-bar-open" onClick={openRemote} title={`Open the remote for ${d.name}`}>
        <span className="device-icon"><Icon name={DEVICE_ICONS[d.kind]} size={20} /></span>
        <span className="device-name">
          <b>{mirrored ? 'Mirroring' : 'Controlling'} {d.name}</b>
          <small>{s?.item ? s.title : 'What you pick plays there'}</small>
        </span>
      </button>
      {s?.item && (
        <button
          className="rk-round"
          onClick={() => void tell({ do: 'player', what: on ? 'pause' : 'play' })}
          aria-label={on ? 'Pause' : 'Play'}
          title={on ? 'Pause' : 'Play'}
        >
          <Icon name={on ? 'pause' : 'play'} size={22} />
        </button>
      )}
      <button className="btn small" onClick={stopDriving} title={`What you pick plays here again. ${d.name} carries on.`}>
        Disconnect
      </button>
    </div>
  )
}
