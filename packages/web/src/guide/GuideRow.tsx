// One channel's programmes in the guide. Every press used to make every box on the screen anew only to find that two of
// them were different, which on a TV stick was most of the press: a row is looked at again only when something of its
// own is another.

import { memo } from 'react'
import { HOUR } from '@broadcastr/core/lib/util'
import { canCatchup } from '@broadcastr/core/lib/catchup'
import type { Channel } from '@broadcastr/core/types'
import { useSettings } from '../app/state'
import { playsIn, type Playing } from '../player/whatPlays'
import { useSports, useHidden, gameById, scoreLine } from '../sports/store'
import { blockAt, type Block } from './blocks'
import { ProgrammeCell } from './cells'

export const GuideRow = memo(function GuideRow ({
  row, ch, blocks, rangeStart, pxPerHour, from, to, cutFrom, cutTo, h, now, focusedIdx, flashedIdx, loading, playing,
  marks, onPick, onMenu,
}: {
  row: number
  ch: Channel
  blocks: Block[]
  rangeStart: number
  pxPerHour: number
  /** The hours that are drawn */
  from: number
  to: number
  /** Where the left edge is until the guide is drawn again (px): what it runs through keeps its title in sight */
  cutFrom: number
  cutTo: number
  h: number
  now: number
  /** Which block the highlight is on, and which one glows; -1 for none in this row */
  focusedIdx: number
  flashedIdx: number
  loading: boolean
  /** What plays, if it is this channel */
  playing: Playing | null
  marks?: Map<string, Set<string>>
  onPick: (row: number, block: Block, e: React.MouseEvent) => void
  onMenu?: (row: number, block: Block, e: React.MouseEvent) => void
}) {
  const progGame = useSports((s) => s.progGame)
  useSports((s) => s.updated)
  const hidden = useHidden()
  const kindsOn = useSettings((s) => s.guideKinds)
  const xOf = (t: number) => ((t - rangeStart) / HOUR) * pxPerHour

  const cells = []
  for (let i = blockAt(blocks, from); i < blocks.length && blocks[i].start < to; i++) {
    const b = blocks[i]
    if (b.stop <= from) continue
    const p = b.p
    const gid = p && ch.epgKey ? progGame.get(`${ch.epgKey}|${p.start}`) : undefined
    const game = gid ? gameById(gid) : undefined
    const mk = p ? marks?.get(`${ch.id}|${p.start}`) : undefined
    const x = xOf(b.start)
    const w = xOf(b.stop) - x
    cells.push(
      <ProgrammeCell key={b.start} row={row} block={b} x={x} w={w} h={h} now={now} cut={x < cutTo && x + w > cutFrom}
        kind={kindsOn ? p?.genre : undefined}
        focused={i === focusedIdx} flashed={i === flashedIdx} loading={loading}
        playing={!!playing && playsIn(playing, b, now)} device={playing?.device}
        archive={!!p && b.stop <= now && canCatchup(ch, p.start, now)}
        remind={!!mk?.has('remind')} record={!!mk?.has('record')}
        badge={game ? scoreLine(game, hidden(game)) : undefined} badgeLive={game?.state === 'in'}
        onPick={onPick} onMenu={p ? onMenu : undefined} />,
    )
  }
  return <div className="g-row" style={{ top: row * h, height: h }}>{cells}</div>
})
