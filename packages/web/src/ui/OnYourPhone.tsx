// "Easier on your phone": a code to scan, for whatever takes typing on a TV. The phone opens the
// same server at the address this TV found it at. Nothing on a phone or a computer, which have keys.

import type { ReactNode } from 'react'
import { useCouch } from '../input/couch'
import { shell } from '../shell/shell'
import { QrCode } from './QrCode'

/** An address only this machine knows itself by is no use to a phone */
const OWN = /^(localhost|127\.|\[::1\])/

export function OnYourPhone ({ title, children }: { title: string, children: ReactNode }) {
  const couch = useCouch()
  if (!(shell?.tv || couch) || OWN.test(location.host)) return null
  return (
    <div className="on-phone">
      <QrCode text={location.origin} size={150} />
      <b>{title}</b>
      <p className="muted small">{children}</p>
      <code>{location.host}</code>
    </div>
  )
}
