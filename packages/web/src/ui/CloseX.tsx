// The X in the top corner of a dialog or a pop-up, for a mouse or a finger. A keyboard has Esc and a
// controller has B, so it is no stop on their way through what is in the dialog.

import { Icon } from './Icon'

export function CloseX ({ onClose, label = 'Close' }: { onClose: () => void, label?: string }) {
  return (
    <button type="button" className="ib close-x" tabIndex={-1} onClick={onClose} aria-label={label} title={label}>
      <Icon name="close" size={18} />
    </button>
  )
}
