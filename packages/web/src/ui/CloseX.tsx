// The X in the top corner of a dialog or a pop-up, for a mouse or a finger. A keyboard has Esc and a
// controller has B, so it is no stop on their way through what is in the dialog.
//
// Every dialog has one, so this is also where each is made one for a screen reader: it says that it is a dialog, by
// its heading, that the page behind it is out of reach, and it is where the reader goes on reading.

import { useLayoutEffect, useRef } from 'react'
import { keysMode } from '../input/mode'
import { Icon } from './Icon'

let named = 0

/** Says of the dialog this is in what it is, and hands it the focus; gives that back when it closes */
function useDialog (button: React.RefObject<HTMLButtonElement | null>) {
  useLayoutEffect(() => {
    const box = button.current?.closest<HTMLElement>('.dialog, .sheet')
    if (!box) return
    if (!box.hasAttribute('role')) box.setAttribute('role', 'dialog')
    if (box.closest('.dialog-backdrop')) box.setAttribute('aria-modal', 'true')
    const title = box.querySelector('h1, h2')
    if (title && !box.hasAttribute('aria-label') && !box.hasAttribute('aria-labelledby')) {
      title.id ||= 'dialog-' + ++named
      box.setAttribute('aria-labelledby', title.id)
    }
    // With the keyboard or a controller the highlight finds its own way in, and back out (input/spatial.ts). Else
    // the dialog itself has the focus: on a box to type in, a phone's keyboard would come up over what it says.
    const before = document.activeElement
    if (keysMode() || box.contains(before) || !box.closest('.dialog-backdrop')) return
    // (only for as long as it has it: a dialog that can have the focus is a stop on the highlight's way)
    const leave = (e: KeyboardEvent) => {
      if (e.target !== box || !/^(Tab|Arrow)/.test(e.key)) return
      box.blur()
      // (a page without the system's focus is told of no blur)
      done()
    }
    const done = () => {
      box.removeAttribute('tabindex')
      box.removeEventListener('blur', done)
      box.removeEventListener('keydown', leave, true)
    }
    if (!box.hasAttribute('tabindex')) {
      box.tabIndex = -1
      box.addEventListener('blur', done)
      box.addEventListener('keydown', leave, true)
    }
    box.focus({ preventScroll: true })
    return () => {
      const now = document.activeElement
      if (!(before instanceof HTMLElement) || !before.isConnected || keysMode()) return
      if (!now || now === document.body || box.contains(now)) before.focus({ preventScroll: true })
    }
  }, [button])
}

export function CloseX ({ onClose, label = 'Close' }: { onClose: () => void, label?: string }) {
  const button = useRef<HTMLButtonElement>(null)
  useDialog(button)
  return (
    <button
      ref={button} type="button" className="ib close-x" tabIndex={-1} onClick={onClose} aria-label={label} title={label}
    >
      <Icon name="close" size={18} />
    </button>
  )
}
