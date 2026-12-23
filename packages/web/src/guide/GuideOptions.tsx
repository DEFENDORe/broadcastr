// The options button above the guide, for a mouse: how wide an hour is, how high a row, and the order of the
// channels, without a trip to Settings. The TV and phone layouts have no room for it, and find the same in Settings.

import { useEffect, useRef, useState } from 'react'
import type { ChannelOrder } from '../data/channelOrder'
import { Icon } from '../ui/Icon'
import { GuideLooks } from '../views/settings/GuideLooks'
import { Row } from '../views/settings/parts'
import { CloseX } from '../ui/CloseX'

export function GuideOptions ({ order, onOrder }: { order: ChannelOrder, onOrder: (order: ChannelOrder) => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    // (before anything else hears it: Esc closes this, not what is behind it)
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('keydown', esc, true)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      document.removeEventListener('keydown', esc, true)
    }
  }, [open])
  return (
    <div className="guide-opts" ref={box}>
      <button
        className={'ib' + (open ? ' on' : '')}
        title="How the guide looks, and the order of the channels"
        aria-label="Guide options"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="sliders" size={18} />
      </button>
      {open && (
        <div className="guide-opts-box" role="dialog" aria-label="Guide options">
          <div className="guide-opts-head"><b>Guide options</b><CloseX onClose={() => setOpen(false)} /></div>
          <Row label="Channel order">
            <select
              value={order}
              onChange={(e) => onOrder(e.target.value as ChannelOrder)}
              aria-label="Order of the channels"
            >
              <option value="provider">Provider’s order</option>
              <option value="name">A to Z</option>
            </select>
          </Row>
          <GuideLooks brief />
        </div>
      )}
    </div>
  )
}
