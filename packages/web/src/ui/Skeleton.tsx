// Grey shapes where something is about to be: what a page shows while its list is on the way, so that it reads as
// loading and not as empty (or, worse, as "nothing here"). They come after a moment, as what arrives at once needs
// none, and breathe together as one layer; in the TV layout they stand still, as a console draws every frame itself.

import type { CSSProperties, ReactNode } from 'react'

const many = (n: number) => Array.from({ length: n }, (_, i) => i)

export function Skeleton ({ className = '', style, children }: {
  className?: string
  style?: CSSProperties
  children: ReactNode
}) {
  return <div className={'skel-box ' + className} style={style} aria-hidden="true">{children}</div>
}

/** A poster with the two lines under it */
export function PosterSkeleton () {
  return (
    <div className="skel-card">
      <div className="skel skel-poster" />
      <div className="skel skel-line" />
      <div className="skel skel-line short" />
    </div>
  )
}

/** Home: a row of channels and two rows of posters, each under its heading */
export function HomeSkeleton () {
  return (
    <Skeleton className="skel-home">
      {(['wide', 'poster', 'poster'] as const).map((kind, i) => (
        <div key={i} className="skel-shelf">
          <div className="skel skel-heading" />
          <div className="skel-row">
            {many(kind === 'wide' ? 5 : 10).map((j) => (
              kind === 'wide' ? <div key={j} className="skel skel-wide" /> : <PosterSkeleton key={j} />
            ))}
          </div>
        </div>
      ))}
    </Skeleton>
  )
}

/** A list of names: groups, or titles as a list */
export function LinesSkeleton ({ lines = 10 }: { lines?: number }) {
  return (
    <Skeleton className="skel-lines">
      {many(lines).map((i) => <div key={i} className="skel skel-bar" style={{ width: `${50 + (i * 37) % 40}%` }} />)}
    </Skeleton>
  )
}

/** The guide: channels down the side, what is on beside them */
export function GuideSkeleton ({ rowHeight, rows = 14 }: { rowHeight: number, rows?: number }) {
  return (
    <Skeleton className="skel-guide" style={{ '--rh': rowHeight + 'px' } as CSSProperties}>
      {many(rows).map((i) => (
        <div key={i} className="skel-g-row">
          <div className="skel skel-g-ch" />
          <div className="skel skel-g-prog" style={{ flex: 2 + (i % 3) }} />
          <div className="skel skel-g-prog" style={{ flex: 3 - (i % 2) }} />
          <div className="skel skel-g-prog" style={{ flex: 2 }} />
        </div>
      ))}
    </Skeleton>
  )
}
