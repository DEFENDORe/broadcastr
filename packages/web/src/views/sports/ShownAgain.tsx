// A game that is over and that a channel shows once more: the line for it on the game's card, to watch it when it
// is on, or to be reminded of it or record it.

import { useMemo, useRef, useState, type ReactNode } from 'react'
import type { Game } from '@broadcastr/core/sports/espn'
import type { WatchOption } from '@broadcastr/core/sports/match'
import { fmtTime } from '@broadcastr/core/lib/util'
import { player } from '../../player/controller'
import { Icon } from '../../ui/Icon'
import { book, useBooked } from './booking'
import { StreamMenu, useRanked } from './StreamMenu'

type Pick = 'watch' | 'remind' | 'record'

const isOn = (o: WatchOption, now = Date.now()) => o.programme!.start <= now && o.programme!.stop > now
const whenOf = (o: WatchOption) => isOn(o) ? 'on now'
  : `${new Date(o.programme!.start).toLocaleDateString([], { weekday: 'short' })} ${fmtTime(o.programme!.start)}`

export function ShownAgain ({ g, opts: raw, title, children }: {
  g: Game
  opts: WatchOption[]
  title: string
  /** A button of the card's own, at the end of the line */
  children?: ReactNode
}) {
  const ranked = useRanked(raw)
  // What is on now goes first, then what comes soonest
  const opts = useMemo(() => [...ranked].sort((a, b) =>
    Math.max(Date.now(), a.programme!.start) - Math.max(Date.now(), b.programme!.start)), [ranked])
  const booked = useBooked(g, opts)
  const [menu, setMenu] = useState<Pick | null>(null)
  const buttons = {
    watch: useRef<HTMLButtonElement>(null),
    remind: useRef<HTMLButtonElement>(null),
    record: useRef<HTMLButtonElement>(null),
  }
  const now = opts.filter((o) => isOn(o))
  const later = opts.filter((o) => o.programme!.start > Date.now())
  if (!now.length && !later.length) return children ? <div className="game-actions">{children}</div> : null
  const of = (kind: Pick) => kind === 'watch' ? now : later
  const pick = (kind: Pick, o: WatchOption) => {
    if (kind !== 'watch') { book(kind, o, g, title); return }
    player.play({ kind: 'live', channel: o.channel }, { lineup: now.map((x) => x.channel), mode: 'dock' })
    document.querySelector('.sports-view .page')?.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const open = (kind: Pick) => of(kind).length === 1 ? pick(kind, of(kind)[0]) : setMenu(kind)
  const close = () => {
    const was = menu
    setMenu(null)
    if (was) buttons[was].current?.focus({ preventScroll: true })
  }
  const first = now[0] ?? later[0]
  const more = opts.length > 1 ? ` · ${opts.length} channels` : ''
  const toggle = (kind: 'remind' | 'record', icon: 'bell' | 'record', words: string) => {
    const on = later.some((o) => booked[kind].has(o.channel.id))
    return (
      <button
        ref={buttons[kind]}
        className={`ib game-toggle ${kind === 'record' ? 'record' : ''}${on ? ' on' : ''}`}
        onClick={() => open(kind)}
        aria-pressed={on}
        aria-label={words}
        title={on ? `${words}: set. Press to change it or take it off.` : words}
      >
        <Icon name={icon} size={17} />
      </button>
    )
  }
  return (
    <div className="game-actions again">
      {now.length > 0 && (
        <button ref={buttons.watch} className="btn small game-play" onClick={() => open('watch')}
          title={`Watch it on ${now[0].channel.name}, which is showing it again`}>
          <Icon name="play" size={14} />Watch
        </button>
      )}
      <span className="muted small game-streams">On TV again: {first.channel.name}, {whenOf(first)}{more}</span>
      {!now.length && toggle('remind', 'bell', 'Remind me when it is shown again')}
      {!now.length && toggle('record', 'record', 'Record it when it is shown again')}
      {children}
      {menu && (
        <StreamMenu
          title={menu === 'remind' ? `Remind me: ${title}` : menu === 'record' ? `Record: ${title}` : title}
          note="Channels that show this game again."
          marks={menu === 'watch' ? undefined : booked[menu]}
          mark={menu === 'remind' ? 'Reminder set' : 'Will record'}
          tone={menu === 'record' ? 'record' : undefined}
          opts={of(menu).map((o) => ({ ...o, local: false }))}
          live={false}
          when={whenOf}
          onPick={(o) => { const kind = menu; close(); pick(kind, o) }}
          onClose={close}
        />
      )}
    </div>
  )
}
