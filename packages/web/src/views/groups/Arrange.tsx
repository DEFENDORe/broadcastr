// Putting a list in order: the lines of the Guide Manager's groups, and the channels of one group in a dialog.
// Each line has its buttons (up, down, to the top), so it works alike with a mouse, a finger, a keyboard, a
// controller and a remote; a mouse can also drag a line by its handle (`dragLine.ts`). The order is the
// server's, for everybody and for other apps (a profile's favourites are its own); what was never placed comes
// after, in the provider's order.

import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { errMsg } from '@broadcastr/core/lib/util'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { toast } from '../../app/state'
import { closeDialog } from '../../app/nav'
import { backend } from '../../backend'
import { channelsFor } from '../../data/queries'
import { Icon } from '../../ui/Icon'
import { Logo } from '../../ui/Logo'
import { CloseX } from '../../ui/CloseX'
import { ask } from '../../ui/ask'
import { dragLine } from './dragLine'

export interface Line {
  id: string
  name: string
  /** Lines only change places with those of their part (a provider's groups among themselves) */
  part: string
}

/**
 * The lines of a list as they are being moved about. What is on screen is what was pressed, at once, and stays
 * that: the lists are fetched again after each move, one after the other, and for a moment one is still as it
 * was. `box`: put on what holds the lines (each marked `data-line`, its buttons `data-move`), so that the line
 * that moved keeps the highlight, on the button that moved it.
 */
export function useArranged<T extends Line> (key: string, given: T[]) {
  const [mine, setMine] = useState<{ key: string, ids: string[] } | null>(null)
  // (a line that is being dragged: where it is meanwhile, which is only kept when it is let go)
  const [drag, setDrag] = useState<{ id: string, ids: string[] } | null>(null)
  const lines = useMemo(() => {
    const ids = drag?.ids ?? (mine?.key === key ? mine.ids : null)
    if (!ids) return given
    const place = new Map(ids.map((id, i) => [id, i]))
    return [...given].sort((a, b) => (place.get(a.id) ?? 1e9) - (place.get(b.id) ?? 1e9))
  }, [given, mine, key, drag])
  const box = useRef<HTMLDivElement>(null)
  const moved = useRef<{ id: string, button: string } | null>(null)
  useLayoutEffect(() => {
    const m = moved.current
    if (!m) return
    moved.current = null
    const row = box.current?.querySelector<HTMLElement>(`[data-line="${CSS.escape(m.id)}"]`)
    const button = row?.querySelector<HTMLButtonElement>(`[data-move="${m.button}"]:not(:disabled)`)
      ?? row?.querySelector<HTMLButtonElement>('[data-move]:not(:disabled)')
    button?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }, [lines])
  /** Where a line can go: the first and last place of its part */
  const span = (i: number) => {
    let from = i
    let to = i
    while (from > 0 && lines[from - 1].part === lines[i].part) from--
    while (to < lines.length - 1 && lines[to + 1].part === lines[i].part) to++
    return { from, to }
  }
  const move = (i: number, to: number, button: string) => {
    if (to === i) return
    const next = [...lines]
    const [line] = next.splice(i, 1)
    next.splice(to, 0, line)
    moved.current = { id: line.id, button }
    setMine({ key, ids: next.map((l) => l.id) })
    backend.setOrder(key, next.map((l) => l.id)).catch((e) => toast(errMsg(e), 'error'))
  }
  const reset = () => {
    setMine(null)
    backend.setOrder(key, []).catch((e) => toast(errMsg(e), 'error'))
  }
  /** A press on a line's handle: the mouse takes the line along until it is let go (Esc puts it back) */
  const grab = (e: React.PointerEvent, id: string) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || !box.current) return
    e.preventDefault()
    setDrag({ id, ids: lines.map((l) => l.id) })
    dragLine(
      box.current, id, e.clientY, new Map(lines.map((l) => [l.id, l.part])),
      (ids) => setDrag({ id, ids }),
      (ids) => {
        setDrag(null)
        if (!ids) return
        setMine({ key, ids })
        backend.setOrder(key, ids).catch((err) => toast(errMsg(err), 'error'))
      }
    )
  }
  return { lines, box, span, move, reset, grab, dragged: drag?.id }
}

/** The handle a mouse drags a line by (not there for a finger or in the TV layout: the styles see to that) */
export function Grip ({ id, grab }: { id: string, grab: (e: React.PointerEvent, id: string) => void }) {
  return (
    <span className="arr-grip" title="Drag to another place" aria-hidden onPointerDown={(e) => grab(e, id)}>
      <Icon name="grip" size={16} />
    </span>
  )
}

/** The buttons that move a line: up, down, and to the top of its part */
export function Moves ({ name, i, from, to, move }: {
  name: string, i: number, from: number, to: number, move: (i: number, to: number, button: string) => void
}) {
  return (
    <>
      <button
        className="ib" data-nav data-move="up" disabled={i === from}
        aria-label={`Move ${name} up`} title="Up" onClick={() => move(i, i - 1, 'up')}
      >
        <Icon name="up" />
      </button>
      <button
        className="ib" data-nav data-move="down" disabled={i === to}
        aria-label={`Move ${name} down`} title="Down" onClick={() => move(i, i + 1, 'down')}
      >
        <Icon name="down" />
      </button>
      <button
        className="btn ghost small" data-nav data-move="top" disabled={i === from}
        aria-label={`Move ${name} to the top`} onClick={() => move(i, from, 'top')}
      >
        Top
      </button>
    </>
  )
}

/** The channels of one group, to put in order */
export function ArrangeDialog ({ list, name }: { list: string, name: string }) {
  const version = useDataVersion('channels', 'sources', 'mygroups', 'chanPrefs')
  const [channels, loading] = useAsync(() => channelsFor(list, 'provider'), [list, version], [])
  const [ordered] = useAsync(() => backend.ordered().catch(() => [] as string[]), [version], [] as string[])
  const given = useMemo(
    () => channels.map((c) => ({ id: c.id, name: c.name, logo: c.logo, part: '' })), [channels]
  )
  const { lines, box, span, move, reset, grab, dragged } = useArranged(list, given)
  const back = async () => {
    if (await ask('Put these channels back in your provider’s order?', 'Provider’s order')) reset()
  }
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <div className="dialog arr" data-nav-scope>
        <CloseX onClose={closeDialog} />
        <h2>Channels in {name}</h2>
        <p className="muted small">
          {list === 'fav'
            ? 'The order your favorites are listed in, for this profile.'
            : 'The order they are listed in, for everybody and for other apps. A channel your provider adds later ' +
              'comes after those you placed.'}
          <span className="arr-hint"> Drag a line by its handle, or use its buttons.</span>
        </p>
        <div className="arr-list" ref={box}>
          {lines.map((l, i) => {
            const { from, to } = span(i)
            return (
              <div key={l.id} className={'arr-row' + (l.id === dragged ? ' dragged' : '')} data-line={l.id}>
                <Grip id={l.id} grab={grab} />
                <span className="arr-place">{i + 1}</span>
                <Logo src={l.logo} name={l.name} />
                <span className="arr-name">{l.name}</span>
                <Moves name={l.name} i={i} from={from} to={to} move={move} />
              </div>
            )
          })}
          {!lines.length && <p className="muted pad">{loading ? 'Loading…' : 'No channels here.'}</p>}
        </div>
        <div className="row end">
          {ordered.includes(list) && (
            <button className="btn ghost" onClick={() => void back()}>Provider’s order</button>
          )}
          <button className="btn" onClick={closeDialog}>Done</button>
        </div>
      </div>
    </div>
  )
}
