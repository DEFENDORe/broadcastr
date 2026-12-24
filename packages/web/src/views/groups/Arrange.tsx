// Putting a list in an order of one's own: the groups of Live TV, of Movies or of Series, or the channels of one
// group. Each line has its buttons (up, down, to the top), so it works alike with a mouse, a finger, a keyboard,
// a controller and a remote. It is for the profile; what was never placed comes after, in the provider's order.

import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ItemKind } from '@broadcastr/core/types'
import { isCategoryKey, MY_GROUP } from '@broadcastr/core/prefs'
import { errMsg } from '@broadcastr/core/lib/util'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { toast } from '../../app/state'
import { closeDialog } from '../../app/nav'
import { backend } from '../../backend'
import { channelsFor, groupsFor } from '../../data/queries'
import { channelOrder, setChannelOrder } from '../../data/channelOrder'
import { Icon } from '../../ui/Icon'
import { Logo } from '../../ui/Logo'
import { CloseX } from '../../ui/CloseX'
import { ask } from '../../ui/ask'
import type { GroupEntry } from '../../ui/GroupPanel'

/** The action in the group lists that opens this */
export const ARRANGE = MY_GROUP + 'arrange'

const OF: Record<ItemKind, string> = { live: 'Live TV', movie: 'Movies', series: 'Series' }
const GROUPS = 'groups'

interface Line {
  id: string
  name: string
  logo?: string
  /** Lines only change places with those of their part (a provider's groups among themselves) */
  part: string
  /** What the part is called: said above its first line */
  partName?: string
}

/** The groups that can be put in order, each provider's by themselves */
function groupLines (groups: GroupEntry[]): Line[] {
  const out: Line[] = []
  let part = ''
  let partName: string | undefined
  for (const g of groups) {
    if (g.heading) { part = g.key; partName = g.name; continue }
    if (g.action || !isCategoryKey(g.key)) continue
    out.push({ id: g.key, name: g.name, part, partName })
  }
  return out
}

/** The lists of channels that can be put in order: Favourites, one's own groups, and every provider's */
const channelLists = (groups: GroupEntry[]) =>
  groups.filter((g) => !g.heading && !g.action
    && (g.key === 'fav' || g.key.startsWith(MY_GROUP) || isCategoryKey(g.key)))

export function ArrangeDialog ({ of, list }: { of: ItemKind, list?: string }) {
  const version = useDataVersion('groups', 'channels', 'sources', 'favorites', 'mygroups', 'chanPrefs')
  const [groups] = useAsync(() => groupsFor(of), [of, version], [] as GroupEntry[])
  const lists = useMemo(() => (of === 'live' ? channelLists(groups) : []), [of, groups])
  const [what, setWhat] = useState(list && of === 'live' ? list : GROUPS)
  const chosen = what === GROUPS || lists.some((g) => g.key === what) ? what : GROUPS
  const key = chosen === GROUPS ? `${GROUPS}:${of}` : chosen
  const [channels, loading] = useAsync(
    () => (chosen === GROUPS ? Promise.resolve([]) : channelsFor(chosen, 'provider')),
    [chosen, version],
    []
  )
  const [ordered] = useAsync(() => backend.ordered().catch(() => [] as string[]), [version], [] as string[])
  const given = useMemo<Line[]>(
    () => (chosen === GROUPS
      ? groupLines(groups)
      : channels.map((c) => ({ id: c.id, name: c.name, logo: c.logo, part: '' }))),
    [chosen, groups, channels]
  )
  // What is on screen is what was pressed, at once, and stays that: the lists are fetched again after each move,
  // one after the other, and for a moment one of them is still as it was
  const [mine, setMine] = useState<{ key: string, ids: string[] } | null>(null)
  const lines = useMemo(() => {
    if (mine?.key !== key) return given
    const place = new Map(mine.ids.map((id, i) => [id, i]))
    return [...given].sort((a, b) => (place.get(a.id) ?? 1e9) - (place.get(b.id) ?? 1e9))
  }, [given, mine, key])
  const byName = chosen !== GROUPS && chosen !== 'fav' && channelOrder() === 'name'

  // The line that moved keeps the highlight, on the button that moved it
  const box = useRef<HTMLDivElement>(null)
  const moved = useRef<{ id: string, button: string } | null>(null)
  useLayoutEffect(() => {
    const m = moved.current
    if (!m) return
    moved.current = null
    const row = box.current?.querySelector<HTMLElement>(`[data-line="${CSS.escape(m.id)}"]`)
    const button = row?.querySelector<HTMLButtonElement>(`[data-move="${m.button}"]:not(:disabled)`)
      ?? row?.querySelector<HTMLButtonElement>('button:not(:disabled)')
    button?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }, [lines])

  const save = (next: Line[]) => {
    setMine({ key, ids: next.map((l) => l.id) })
    if (byName) {
      setChannelOrder('provider')
      toast('Channels are listed in your order now, not from A to Z')
    }
    backend.setOrder(key, next.map((l) => l.id)).catch((e) => toast(errMsg(e), 'error'))
  }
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
    save(next)
  }
  const reset = async () => {
    if (!await ask('Put this list back in your provider’s order?', 'Provider’s order')) return
    setMine(null)
    backend.setOrder(key, []).catch((e) => toast(errMsg(e), 'error'))
  }
  const own = ordered.includes(key)
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <div className="dialog arr" data-nav-scope>
        <CloseX onClose={closeDialog} />
        <h2>Arrange {OF[of]}</h2>
        <p className="muted small">
          {chosen === GROUPS
            ? 'The order of the groups in the list. '
            : 'The order of the channels in this group. '}
          It is for your profile, on every device. Anything new comes after what you placed.
        </p>
        {of === 'live' && (
          <label>
            What to arrange
            <select value={chosen} onChange={(e) => setWhat(e.target.value)}>
              <option value={GROUPS}>The groups</option>
              {lists.map((g) => (
                <option key={g.key} value={g.key}>
                  Channels in {g.name}{g.sourceName ? ` (${g.sourceName})` : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        {byName && (
          <p className="muted small">
            On this device channels are listed from A to Z. Moving one here goes back to listing them in order.
          </p>
        )}
        <div className="arr-list" ref={box}>
          {lines.map((l, i) => {
            const { from, to } = span(i)
            return (
              <div key={l.id} className="arr-part">
                {i === from && l.partName && <h3 className="vd-head">{l.partName}</h3>}
                <div className="arr-row" data-line={l.id}>
                  <span className="arr-place">{i - from + 1}</span>
                  {chosen !== GROUPS && <Logo src={l.logo} name={l.name} />}
                  <span className="arr-name">{l.name}</span>
                  <button
                    className="ib" data-nav data-move="up" disabled={i === from}
                    aria-label={`Move ${l.name} up`} title="Up" onClick={() => move(i, i - 1, 'up')}
                  >
                    <Icon name="up" />
                  </button>
                  <button
                    className="ib" data-nav data-move="down" disabled={i === to}
                    aria-label={`Move ${l.name} down`} title="Down" onClick={() => move(i, i + 1, 'down')}
                  >
                    <Icon name="down" />
                  </button>
                  <button
                    className="btn ghost small" data-nav data-move="top" disabled={i === from}
                    aria-label={`Move ${l.name} to the top`} onClick={() => move(i, from, 'top')}
                  >
                    Top
                  </button>
                </div>
              </div>
            )
          })}
          {!lines.length && <p className="muted pad">{loading ? 'Loading…' : 'Nothing to arrange here.'}</p>}
        </div>
        <div className="row end">
          {own && <button className="btn ghost" onClick={() => void reset()}>Provider’s order</button>}
          <button className="btn" onClick={closeDialog}>Done</button>
        </div>
      </div>
    </div>
  )
}
