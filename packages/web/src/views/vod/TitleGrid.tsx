// Movies and Series as posters (three sizes) or as a list, and the switch that picks between them.
//
// Whatever the layout, it is one scrolling box that only holds the rows on screen, so a category
// of thousands of titles costs the same as one of fifty.

import { episodeLabel } from '@broadcastr/core/lib/episodeNumbers'
import { memo, useEffect, useLayoutEffect, useRef, type CSSProperties } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { Movie, Series } from '@broadcastr/core/types'
import { useElementSize } from '../../lib/hooks'
import { useLight } from '../../lib/light'
import { Poster } from '../../ui/Logo'
import { Icon } from '../../ui/Icon'
import { LinesSkeleton, PosterSkeleton, Skeleton } from '../../ui/Skeleton'
import { LOCKED_TIP } from '../../ui/tips'
import { fallbackPoster, isWeakPoster } from '../../data/art'
import { lastInGroup } from '../../input/whereYouWere'
import { openDetail } from '../../app/nav'
import { titleOf } from '@broadcastr/core/lib/vodVersions'

export type Layout = 'small' | 'medium' | 'large' | 'list'

const LAYOUTS: { id: Layout, label: string, icon: string, tip: string }[] = [
  { id: 'small', label: 'Small posters', icon: 'postersSmall', tip: 'Small posters: the most titles on screen' },
  { id: 'medium', label: 'Medium posters', icon: 'postersMedium', tip: 'Medium posters' },
  { id: 'large', label: 'Large posters', icon: 'postersLarge', tip: 'Large posters: the artwork at its best' },
  {
    id: 'list',
    label: 'List',
    icon: 'rows',
    tip: 'A list: one title a line, with its year, rating and what it is about',
  },
]
const layoutOf = (id: Layout) => LAYOUTS.find((l) => l.id === id) ?? LAYOUTS[1]

/**
 * The narrowest a poster gets, on a wide screen and on a phone, and the fewest there are in a row
 * (a phone shows two large posters across, or three of the others).
 */
const POSTERS: Record<Exclude<Layout, 'list'>, { wide: number, phone: number, fewest: number }> = {
  small: { wide: 112, phone: 84, fewest: 3 },
  medium: { wide: 150, phone: 112, fewest: 3 },
  large: { wide: 210, phone: 160, fewest: 2 },
}
const GAP = 12
/** The year line under a poster and the gap to the next row; the title's lines come on top of it */
const UNDER_POSTER = 56
/** One line of a title (.card-title in styles/titles.css) */
const NAME_LINE = 18
const LIST_ROW = { wide: 88, phone: 76 }

/** The switch in the toolbar: four buttons, or on a phone (no room for four) one that steps through them */
export function LayoutSwitch ({ value, onChange }: { value: Layout, onChange: (v: Layout) => void }) {
  const current = layoutOf(value)
  const next = LAYOUTS[(LAYOUTS.indexOf(current) + 1) % LAYOUTS.length]
  return (
    <>
      <div className="seg small layout-seg" role="radiogroup" aria-label="How the titles are shown">
        {LAYOUTS.map((l) => (
          <button key={l.id} role="radio" aria-checked={l === current} aria-label={l.label} title={l.tip}
            className={l === current ? 'on' : ''} onClick={() => onChange(l.id)}>
            <Icon name={l.icon} size={17} />
          </button>
        ))}
      </div>
      <button className="ib layout-next" onClick={() => onChange(next.id)}
        aria-label={`Shown as ${current.label.toLowerCase()}. Change to ${next.label.toLowerCase()}.`}
        title={`Shown as ${current.label.toLowerCase()}. Tap for ${next.label.toLowerCase()}.`}>
        <Icon name={current.icon} size={19} />
      </button>
    </>
  )
}

interface Props {
  items: (Movie | Series)[]
  kind: 'movie' | 'series'
  layout: Layout
  /** What to say when there is nothing to show */
  empty: string
  /** The list is on its way: with nothing to show yet, the shapes of what is coming */
  loading?: boolean
  /** A different list (category, sort, filter); the same list refreshed keeps its place */
  listKey?: string
  /** The category shown (its copies are the ones a title's page opens on) */
  category?: string
  /** What a search found: more room for each name (a series' films begin alike, and end in "Part 2") */
  found?: boolean
}

export const TitleGrid = memo(function TitleGrid ({
  items, kind, layout, empty, listKey, category, loading, found,
}: Props) {
  const parent = useRef<HTMLDivElement>(null)
  const { width, height } = useElementSize(parent, 'titles')
  const phone = width < 600
  const list = layout === 'list'
  const light = useLight()
  const size = POSTERS[list ? 'medium' : layout] ?? POSTERS.medium
  // How many titles a row holds, and how tall a row is
  const fewest = width < 360 ? 2 : size.fewest
  const per = list ? 1 : Math.max(fewest, Math.floor((width - 16) / (phone ? size.phone : size.wide)))
  const cardW = width ? (width - 16 - (per - 1) * GAP) / per : size.wide
  // (two lines a name, three when searched for; a small poster fits a word or two on each)
  const nameLines = (found ? 3 : 2) + (cardW < 130 ? (found ? 2 : 1) : 0)
  const underPoster = UNDER_POSTER + nameLines * NAME_LINE
  const rowH = list ? (phone ? LIST_ROW.phone : LIST_ROW.wide) : Math.round(cardW * 1.5 + underPoster)
  const rows = Math.ceil(items.length / per)
  const v = useVirtualizer({
    count: rows,
    getScrollElement: () => parent.current,
    estimateSize: () => rowH,
    overscan: light ? 1 : list ? 8 : 3,
  })
  useEffect(() => { v.measure() }, [rowH]) // eslint-disable-line react-hooks/exhaustive-deps

  // A new list starts at the top; coming back from a title's page returns to that title. That
  // needs both the list and the box's width, and either can arrive first: until both are here it
  // stays pending (`first`), and it runs again when the other turns up.
  const first = useRef(true)
  const loaded = items.length > 0
  useEffect(() => {
    const cameFrom = first.current ? lastInGroup('posters-' + kind) : undefined
    first.current = false
    if (!cameFrom) { parent.current?.scrollTo({ top: 0 }); return }
    if (!loaded || !width) { first.current = true; return }
    const i = items.findIndex((it) => it.id === cameFrom)
    if (i >= 0) v.scrollToIndex(Math.floor(i / per), { align: 'center' })
    else parent.current?.scrollTo({ top: 0 })
  }, [listKey ?? items, width > 0, loaded]) // eslint-disable-line react-hooks/exhaustive-deps

  // Changing the layout keeps your place: the title that was at the top still is. `topItem` is
  // noted as the list scrolls, and left alone while the new layout settles (the box is a different
  // height now, and the browser's own adjustment would otherwise be taken for a scroll).
  const topItem = useRef(0)
  const settling = useRef(false)
  const shown = useRef(layout)
  useLayoutEffect(() => {
    if (shown.current === layout) return
    shown.current = layout
    settling.current = true
    const frame = requestAnimationFrame(() => {
      if (parent.current) parent.current.scrollTop = Math.floor(topItem.current / per) * rowH
      settling.current = false
    })
    return () => { cancelAnimationFrame(frame); settling.current = false }
  }, [layout]) // eslint-disable-line react-hooks/exhaustive-deps
  const onScroll = () => {
    if (!settling.current && parent.current) topItem.current = Math.floor(parent.current.scrollTop / rowH) * per
  }

  return (
    <div
      className={'poster-grid' + (list ? ' as-list' : '')}
      ref={parent}
      style={{ '--name-lines': nameLines } as CSSProperties}
      onScroll={onScroll}
      data-nav-group={'posters-' + kind}
      data-nav-default
    >
      <div style={{ height: v.getTotalSize(), position: 'relative' }}>
        {v.getVirtualItems().map((vr) => list
          ? (
            <Row
              key={items[vr.index].id}
              item={items[vr.index]}
              kind={kind}
              category={category}
              top={vr.start}
              height={rowH}
            />
          )
          : (
            <div
              key={vr.index}
              className="poster-row"
              style={{
                transform: `translateY(${vr.start}px)`,
                height: rowH,
                gridTemplateColumns: `repeat(${per}, 1fr)`,
              }}
            >
              {items.slice(vr.index * per, vr.index * per + per).map((it) => (
                <Card key={it.id} item={it} kind={kind} category={category} />
              ))}
            </div>
            ))}
      </div>
      {!items.length && empty && <div className="guide-empty">{empty}</div>}
      {loading && !items.length && width > 0 && (list
        ? <LinesSkeleton />
        : (
          <Skeleton className="skel-grid" style={{ gridTemplateColumns: `repeat(${per}, 1fr)`, gap: GAP }}>
            {Array.from({ length: per * Math.max(2, Math.ceil((height || 600) / rowH)) }, (_, i) => (
              <PosterSkeleton key={i} />
            ))}
          </Skeleton>
          ))}
    </div>
  )
})

/** A title's page, opened on the copies this category has of it */
function open (kind: 'movie' | 'series', item: Movie | Series, category?: string) {
  openDetail(kind, item.id, category ? { ids: (item.versions ?? [item]).map((v) => v.id), name: category } : undefined)
}

const versionsTip = (n: number) =>
  `${n} versions of this title (different quality or language). Choose one on its page.`
/** "New: S2E5", or how many */
export function freshLabel (item: Movie | Series) {
  const fresh = 'fresh' in item ? item.fresh : undefined
  if (!fresh) return ''
  return fresh.count === 1 ? `New: ${episodeLabel(fresh)}` : `${fresh.count} new episodes`
}
const stars = (item: Movie | Series) => item.rating ? '★ ' + (+item.rating).toFixed(1) : ''

const Card = memo(function Card ({ item, kind, category }: {
  item: Movie | Series
  kind: 'movie' | 'series'
  category?: string
}) {
  const copies = item.versions?.length ?? 0
  return (
    <button
      className="card"
      data-nav
      data-nav-id={item.id}
      onClick={() => open(kind, item, category)}
      title={item.name}
    >
      <Poster
        src={item.poster}
        name={titleOf(item)}
        fallback={() => fallbackPoster(kind, item)}
        prefer={isWeakPoster(kind, item)}
      />
      {item.locked && <span className="card-lock" title={LOCKED_TIP}><Icon name="lock" size={14} /></span>}
      {freshLabel(item) && (
        <span className={'card-fresh' + (item.locked ? ' beside-lock' : '')}>{freshLabel(item)}</span>
      )}
      {copies > 1 && <span className="card-versions" title={versionsTip(copies)}>{copies}×</span>}
      <div className="card-title">{titleOf(item)}</div>
      <div className="card-meta">{[item.year, stars(item)].filter(Boolean).join(' · ')}</div>
    </button>
  )
})

/** A film's length as "1h 32m" */
function runningTime (seconds: number | undefined) {
  const m = Math.round((seconds ?? 0) / 60)
  if (m <= 0) return ''
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`
}

/** One title on one line of the list: a small poster, its name, what is known about it */
const Row = memo(function Row ({ item, kind, category, top, height }: {
  item: Movie | Series
  kind: 'movie' | 'series'
  category?: string
  top: number
  height: number
}) {
  const copies = item.versions?.length ?? 0
  const length = 'duration' in item ? runningTime(item.duration) : ''
  // (its category is only worth saying in a list that spans categories: All, Recently added…)
  const facts = [
    freshLabel(item),
    item.year,
    stars(item),
    length,
    item.group !== category ? item.group : '',
  ].filter(Boolean)
  return (
    <button className="title-row" data-nav data-nav-id={item.id} style={{ transform: `translateY(${top}px)`, height }}
      onClick={() => open(kind, item, category)} title={item.name}>
      <span className="title-row-thumb">
        <Poster
          src={item.poster}
          name={titleOf(item)}
          fallback={() => fallbackPoster(kind, item)}
          prefer={isWeakPoster(kind, item)}
        />
      </span>
      <span className="title-row-main">
        <span className="title-row-name">
          {item.locked && <span className="lock-badge" title={LOCKED_TIP}><Icon name="lock" size={11} /></span>}
          {titleOf(item)}
        </span>
        {facts.length > 0 && <span className="title-row-facts">{facts.join(' · ')}</span>}
        {item.plot && <span className="title-row-plot">{item.plot}</span>}
      </span>
      {copies > 1 && <span className="title-row-copies" title={versionsTip(copies)}>{copies} versions</span>}
      <Icon name="right" size={16} />
    </button>
  )
})
