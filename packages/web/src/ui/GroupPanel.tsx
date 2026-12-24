// Left-hand group list (categories), virtualized and searchable. Its parts (your groups, your library, each
// provider) are under headings that fold away.

import { useEffect, useMemo, useRef, useState, memo } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useSticky } from '../lib/hooks'
import { useIsAdmin } from '../app/state'
import { ALL_OF } from '@broadcastr/core/prefs'
import { Icon } from './Icon'
import { LOCKED_TIP } from './tips'
import { SearchField } from './SearchField'
import { LinesSkeleton } from './Skeleton'
import { useShoulders } from '../input/gamepad'
import { useCouch } from '../input/couch'
import { enterPage } from '../input/spatial'
import { stepTo } from '../input/nearest'
import { bump } from '../input/highlight'

export interface GroupEntry {
  key: string
  name: string
  count?: number
  icon?: string
  sourceName?: string
  /** Behind the parental PIN */
  locked?: boolean
  /** A section title in the list ("Your library"), not a category */
  heading?: boolean
  /** A provider's group an admin left out of the lineup (only the Guide Manager is told of those) */
  hidden?: boolean
  /** A heading under the one before it (a provider's groups by their tag): folded away with that one */
  sub?: boolean
  /** Not a group but something to do in the list ("Edit groups…") */
  action?: boolean
}

/**
 * The list as somebody is to see it: what there is to do in it (the way to the Guide Manager) is an admin's, and a
 * heading with nothing under it is left out
 */
function listedFor (groups: GroupEntry[], admin: boolean): GroupEntry[] {
  const kept = admin ? groups : groups.filter((g) => !g.action)
  return kept.filter((g, i) => {
    if (!g.heading) return true
    const next = kept.slice(i + 1).find((x) => !(x.heading && x.sub && !g.sub))
    return !!next && !next.heading
  })
}

/** How high a group is with a mouse (px) */
const ROW = 40
/** Presses of LB / RB closer together than this belong together (ms) */
const QUICK = 600
/** How long the list stays after the last press that chose a group (ms) */
const LEAVE_AFTER = 1500

/** The last look ("Now playing") the list has answered */
let soughtSeen = 0

interface Props {
  groups: GroupEntry[]
  selected: string | null
  onSelect: (key: string) => void
  title: string
  open: boolean
  onClose: () => void
  /** Goes up whenever the selected group was looked for from elsewhere ("Now playing"): it is to be in view */
  sought?: number
  /** … and the group that was looked for, which becomes the selected one a moment later */
  soughtKey?: string | null
  /** One of the things to do in the list was chosen */
  onAction?: (key: string) => void
  /** The list is on its way: nothing is said of there being none */
  loading?: boolean
}

export const GroupPanel = memo(function GroupPanel (
  { groups: all, selected, onSelect, title, open, onClose, sought = 0, soughtKey, onAction, loading }: Props
) {
  const admin = useIsAdmin()
  const groups = useMemo(() => listedFor(all, admin), [all, admin])
  const [q, setQ] = useState('')
  // The headings whose groups are folded away: kept on the device, for each list by itself
  const [folded, setFolded] = useSticky<string[]>(`groups.folded.${title}`, [], true)
  const fold = (key: string) => setFolded((f) => (f.includes(key) ? f.filter((k) => k !== key) : [...f, key]))
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (s) return groups.filter((g) => !g.heading && !g.action && g.name.toLowerCase().includes(s))
    const out: GroupEntry[] = []
    // (a heading under another goes with it, and folds what is its own)
    let shut = false
    let hidden = false
    for (const g of groups) {
      if (g.heading && !g.sub) shut = folded.includes(g.key)
      if (g.heading) hidden = shut || folded.includes(g.key)
      if (g.heading ? !(g.sub && shut) : !hidden) out.push(g)
    }
    return out
  }, [groups, q, folded])
  // Each source's groups are under its name. A search leaves those headings out, so there it is on the group.
  const searching = !!q.trim()
  const parent = useRef<HTMLDivElement>(null)
  const couch = useCouch()
  const v = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => parent.current,
    estimateSize: () => (couch ? 50 : ROW),
    overscan: 12,
  })
  useEffect(() => { v.measure() }, [couch]) // eslint-disable-line react-hooks/exhaustive-deps

  // A controller's LB / RB. The first press only brings the list in, on the group you are in, so you
  // see where you are; from then on each is the group before or after. Choosing needs no other
  // button: once you stop, the list goes away by itself. A or right goes on sooner.
  const pressed = useRef(0)
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => {
    // Any other button means you are looking around: then it stays. (Not judged by where the highlight
    // is, which on a slow console may not have reached the new group yet.)
    const stay = () => clearTimeout(leaving.current)
    const inputs = ['keydown', 'pointerdown'] as const
    for (const i of inputs) window.addEventListener(i, stay, true)
    return () => { stay(); for (const i of inputs) window.removeEventListener(i, stay, true) }
  }, [])
  useShoulders((by) => {
    clearTimeout(leaving.current)
    const now = performance.now()
    // (the highlight takes a moment to follow a press: until it has, go by what was chosen)
    const quick = now - pressed.current < QUICK
    pressed.current = now
    const at = document.activeElement
    const inList = !!parent.current?.contains(at)
    if (!inList && !quick) { enterPage('groups'); return }
    const real = filtered.filter((g) => !g.heading && !g.action)
    const from = (inList && !quick && (at as HTMLElement).dataset.navId) || selected
    const next = stepTo(real, real.findIndex((g) => g.key === from), by)
    if (!next) return
    leaving.current = setTimeout(() => enterPage(), LEAVE_AFTER)
    if (next.key === from) { bump(by < 0 ? 'up' : 'down'); return }
    if (next.key !== selected) onSelect(next.key)
    enterPage('groups')
  })
  const choose = (key: string) => { onSelect(key); if (couch) enterPage() }
  // The group you are in is in view when the page opens, and when it was picked elsewhere ("Now playing").
  // With a mouse that happens once for each: the list is yours to scroll and search meanwhile. In the TV
  // layout the panel waits off screen, so the group is on show whenever it comes in, also after looking
  // further down the list and leaving without choosing
  const shownFor = useRef('')
  const showChosen = () => {
    const box = parent.current
    const i = filtered.findIndex((g) => g.key === selected)
    if (!box || i < 0) return
    if (couch) { v.scrollToIndex(i, { align: 'center' }); return }
    const once = `${selected} ${sought}`
    if (shownFor.current === once) return
    shownFor.current = once
    // (one that shows already, or partly, isn't pulled away from under the mouse)
    const top = i * ROW - box.scrollTop
    v.scrollToIndex(i, { align: top > -ROW && top < box.clientHeight ? 'auto' : 'center' })
  }
  const latest = useRef(showChosen)
  latest.current = showChosen
  useEffect(() => latest.current(), [selected, filtered.length, couch, sought])
  // What was looked for is to be seen: what was typed to find another group would leave it out, and so would
  // its part folded away, which opens. Only then: what somebody folded stays folded when the list merely opens
  // again (the count of the looks is kept outside, as it goes on counting while this list isn't there)
  const wanted = useRef<string | null>(null)
  useEffect(() => {
    if (sought <= soughtSeen) return
    soughtSeen = sought
    setQ('')
    wanted.current = soughtKey ?? selected
  }, [sought]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const key = wanted.current
    if (!key) return
    let under: string[] = []
    let found = false
    for (const g of groups) {
      if (g.heading) under = g.sub ? [under[0], g.key] : [g.key]
      else if (g.key === key) { found = true; break }
    }
    // (not before the list is here)
    if (!found) return
    wanted.current = null
    setFolded((f) => (f.some((k) => under.includes(k)) ? f.filter((k) => !under.includes(k)) : f))
  }, [sought, groups]) // eslint-disable-line react-hooks/exhaustive-deps
  const onBlur = (e: React.FocusEvent<HTMLElement>) => {
    if (!couch || e.currentTarget.contains(e.relatedTarget)) return
    // (once it has slid away, unless the focus has come back to it or the page has gone)
    setTimeout(() => {
      if (parent.current && !parent.current.contains(document.activeElement)) latest.current()
    }, 300)
  }

  return (
    <aside className={'groups' + (open ? ' open' : '')} aria-label={title} data-nav-section="groups" onBlur={onBlur}>
      <div className="groups-head">
        <SearchField
          value={q}
          onChange={setQ}
          placeholder={`Search ${title.toLowerCase()}`}
          label={`Search ${title}`}
        />
        <button
          title="Close the list of groups"
          className="ib groups-close"
          onClick={onClose}
          aria-label="Close groups"
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="groups-list" ref={parent} data-nav-group="groups" data-nav-entry="chosen">
        <div style={{ height: v.getTotalSize(), position: 'relative' }}>
          {v.getVirtualItems().map((vi) => {
            const g = filtered[vi.index]
            if (g.heading) {
              const shut = folded.includes(g.key)
              return (
                <button
                  key={g.key}
                  className={'group-heading' + (shut ? ' shut' : '') + (g.sub ? ' sub' : '')}
                  data-nav
                  data-nav-id={g.key}
                  aria-expanded={!shut}
                  title={shut ? `Show ${g.name}` : `Fold ${g.name} away`}
                  style={{ transform: `translateY(${vi.start}px)`, height: vi.size }}
                  onClick={() => fold(g.key)}
                >
                  <span className="group-heading-name">{g.name}</span>
                  <Icon name={shut ? 'right' : 'down'} size={14} />
                </button>
              )
            }
            if (g.action) {
              return (
                <button
                  key={g.key}
                  className="group-item group-action"
                  data-nav
                  data-nav-id={g.key}
                  style={{ transform: `translateY(${vi.start}px)`, height: vi.size }}
                  onClick={() => onAction?.(g.key)}
                >
                  {g.icon && <Icon name={g.icon} size={16} />}
                  <span className="group-name">{g.name}</span>
                </button>
              )
            }
            return (
              <button
                key={g.key}
                className={'group-item' + (g.key === selected ? ' active' : '')}
                data-nav
                data-nav-id={g.key}
                style={{ transform: `translateY(${vi.start}px)`, height: vi.size }}
                onClick={() => choose(g.key)} title={g.sourceName ? `${g.name} — ${g.sourceName}` : g.name}
              >
                {g.icon && <Icon name={g.icon} size={16} filled={g.icon === 'star'} />}
                <span className="group-name">
                  {g.locked && <span className="lock-badge" title={LOCKED_TIP}><Icon name="lock" size={11} /></span>}
                  {/* (a provider's "All from …" is under its name here, which says the rest) */}
                  {!searching && g.key.startsWith(ALL_OF) ? 'All' : g.name}
                  {searching && g.sourceName && <small className="group-src">{g.sourceName}</small>}
                </span>
                {g.count !== undefined && <span className="group-count">{g.count.toLocaleString()}</span>}
              </button>
            )
          })}
        </div>
        {!filtered.length && (loading ? <LinesSkeleton /> : <div className="muted pad">Nothing here yet.</div>)}
      </div>
    </aside>
  )
})
