// What the list of devices, the remote and the bar along the bottom (Remote.tsx, RemotePad.tsx) have in common.

import type { RemoteState } from '@broadcastr/core/remote'
import type { DeviceKind } from '@broadcastr/core/types'
import { closeDialog } from '../app/nav'
import { Icon } from './Icon'

export const DEVICE_ICONS: Record<DeviceKind, string> = {
  console: 'gamepad',
  tv: 'tv',
  desktop: 'desktop',
  phone: 'phone',
  tablet: 'tablet',
  app: 'link',
}

/** What this device looks like, near enough */
export const HERE = matchMedia('(pointer: coarse)').matches || innerWidth < 600 ? 'phone' : 'desktop'

export const playingIn = (s?: RemoteState | null) =>
  s?.status === 'playing' || s?.status === 'buffering' || s?.status === 'loading'

/** (no stop for the arrows, like every dialog's X: a keyboard has Esc, a controller B) */
export const X = ({ title = 'Close' }: { title?: string }) => (
  <button className="ib" tabIndex={-1} onClick={closeDialog} aria-label="Close" title={title}>
    <Icon name="close" />
  </button>
)
