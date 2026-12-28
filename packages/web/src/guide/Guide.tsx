// The TV guide: a 2D-virtualized grid. Only on-screen rows and programmes are in the DOM.
//
// Input: native scrolling both ways (wheel, shift+wheel, trackpad), touch locked to one direction
// per swipe, click-and-drag to
// pan with the mouse, and a keyboard/controller focus model:
//   ↑/↓ change channel row · ←/→ previous/next programme · PgUp/PgDn page · Home = now
//   Enter = watch channel · i / long-press = details

import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, memo, forwardRef, useImperativeHandle,
  startTransition,
} from 'react'
import type { Channel, Programme } from '@broadcastr/core/types'
import { epg } from './epg'
import { useEpgVersion, useNow, useElementSize, useMediaQuery } from '../lib/hooks'
import { HOUR, MINUTE, fmtTime, clamp } from '@broadcastr/core/lib/util'
import { useSports, useHidden, gameById, scoreLine } from '../sports/store'
import { useSettings } from '../app/state'
import { canCatchup } from '@broadcastr/core/lib/catchup'
import { keysMode, padMode, remoteMode } from '../input/mode'
import { shift } from '../input/feel'
import { glide, headingTo } from '../input/glide'
import { bump } from '../input/highlight'
import { isCalm, useLight } from '../lib/light'
import { isCouch, useCouch } from '../input/couch'
import { playsIn, type Playing } from '../player/whatPlays'
import { PlayLine } from './PlayLine'
import { FILLER_STEP, buildBlocks, blockAt, type Block } from './blocks'
import { ChannelCell, ProgrammeCell, NowButton } from './cells'
import { fitTexts } from './inSight'
import { HScrollBar } from './HScrollBar'

const TIMEBAR_H = 40
const PAST_HOURS = 12
const FUTURE_HOURS = 72
/** How long a finger rests on something before that is a hold and no tap */
const HOLD_MS = 450

/** The programmes of a channel without a guide */
const NOTHING: Programme[] = []

/** The half hour a moment is in, by the clock on the wall */
function halfOf (t: number) {
  const d = new Date(t)
  d.setMinutes(d.getMinutes() >= 30 ? 30 : 0, 0, 0)
  return d.getTime()
}

export interface GuideHandle {
  focus: () => void
  /**
   * Back to the present. By itself: the half hour that is on, and pressed again there, this very minute at the
   * left edge, which the guide then keeps up with. `at` asks for one of the two outright.
   */
  scrollToNow: (at?: 'half' | 'now') => void
  /** Puts time `t` at the left edge (and focuses that time). */
  scrollToTime: (t: number) => void
  /** Focuses and reveals a channel row. */
  focusRow: (row: number) => void
  /** Centers a channel row at the current time and focuses what's on now. */
  showChannelNow: (row: number, time?: number) => void
}

interface Props {
  channels: Channel[]
  pxPerHour: number
  rowHeight: number
  /** What plays, if it is a channel of these: `id` is its row's */
  playing?: Playing | null
  onPlay: (channel: Channel, index: number) => void
  onSelect?: (channel: Channel, block: Block | null) => void
  /** Details/actions for a programme (second click on a future/past programme, Enter on one, or "i"). */
  onOpen?: (channel: Channel, block: Block | null, index: number) => void
  /** Quick actions at the pointer: clicking a programme that isn't on now, or right-clicking any */
  onMenu?: (channel: Channel, block: Block, at: { x: number, y: number }, index: number) => void
  /** Channels open on the server (id → viewers/recording) and sources with no free connection */
  watching?: Map<string, { viewers: number, recording: boolean }>
  fullSources?: Set<string>
  /** Reminders/recordings: `${channelId}|${start}` → kinds */
  marks?: Map<string, Set<string>>
  emptyText?: string
  /**
   * Says which list `channels` is (a group, a sort order). A different key is a different list: the
   * guide goes back to the top. The same key with new channels is that list refreshed (one was
   * hidden, the lineup was re-imported): the guide stays where it is.
   */
  listKey?: string
}

/** A channel and one of its programmes, to be read out */
function inWords (ch: Channel, block: Block | null) {
  const now = Date.now()
  if (!block?.p) return `${ch.name}. No programme information`
  const { p } = block
  const when = p.start <= now && p.stop > now ? 'on now' : p.stop <= now ? 'over' : 'coming up'
  return `${ch.name}. ${p.title}, ${when}, ${fmtTime(p.start)} to ${fmtTime(p.stop)}`
}

export const Guide = memo(forwardRef<GuideHandle, Props>(function Guide (
  {
    channels, pxPerHour, rowHeight, playing, onPlay, onSelect, onOpen, onMenu, marks, emptyText, watching,
    fullSources, listKey: givenKey,
  },
  ref
) {
  // Two nested native scrollers: `scroller` moves up and down (channels), `hscroller` inside it moves
  // through time. Phones lock each swipe to whichever one it starts in the direction of (like a
  // carousel on a web page), and both get the system's own smooth, momentum scrolling.
  const scroller = useRef<HTMLDivElement>(null)
  const hscroller = useRef<HTMLDivElement>(null)
  const ticksRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const size = useElementSize(scroller)
  /** Reads and moves the two scrollers as if they were one */
  const sp = useMemo(() => ({
    get scrollLeft () { return hscroller.current?.scrollLeft ?? 0 },
    set scrollLeft (v: number) { if (hscroller.current) hscroller.current.scrollLeft = v },
    get scrollTop () { return scroller.current?.scrollTop ?? 0 },
    set scrollTop (v: number) { if (scroller.current) scroller.current.scrollTop = v },
    get clientWidth () { return hscroller.current?.clientWidth ?? scroller.current?.clientWidth ?? 0 },
    get clientHeight () { return scroller.current?.clientHeight ?? 0 },
    get scrollWidth () { return hscroller.current?.scrollWidth ?? 0 },
    scrollTo (o: { left?: number, top?: number, behavior?: ScrollBehavior }) {
      if (o.left !== undefined) hscroller.current?.scrollTo({ left: o.left, behavior: o.behavior })
      if (o.top !== undefined) scroller.current?.scrollTo({ top: o.top, behavior: o.behavior })
    },
  }), [])
  const narrow = useMediaQuery('(max-width: 640px)')
  const headerW = narrow ? 76 : 210
  const now = useNow(15_000)
  const epgVersion = useEpgVersion()
  const progGame = useSports((s) => s.progGame)
  useSports((s) => s.updated)
  const hidden = useHidden()
  const kindsOn = useSettings((s) => s.guideKinds)

  // Fixed time range for this mount (re-anchored hourly)
  const anchorHour = Math.floor(now / HOUR)
  const rangeStart = useMemo(() => (anchorHour - PAST_HOURS) * HOUR, [anchorHour])
  const rangeEnd = rangeStart + (PAST_HOURS + FUTURE_HOURS) * HOUR
  const totalW = ((rangeEnd - rangeStart) / HOUR) * pxPerHour
  const totalH = channels.length * rowHeight
  const xOf = useCallback((t: number) => ((t - rangeStart) / HOUR) * pxPerHour, [rangeStart, pxPerHour])
  const tOf = useCallback((x: number) => rangeStart + (x / pxPerHour) * HOUR, [rangeStart, pxPerHour])

  // "Now": the first press puts the current half-hour at the left edge;
  // pressing again lines the "now" line up with the left edge (and then follows live).
  const halfHourX = useCallback(() => {
    return Math.max(0, xOf(halfOf(Date.now())))
  }, [xOf])

  // Scroll position, coarse: the grid only re-renders when a new row or a new quarter hour comes
  // into view (every two rows / half hour, with rows and an hour either side already drawn), not on every frame
  // of a scroll.
  // That keeps scrolling smooth, touch especially. The time button follows the exact position itself.
  const [scroll, setScroll] = useState({ left: 0, top: 0 })
  const raf = useRef(0)
  const chunkW = Math.max(60, pxPerHour / 2)
  const quantize = (left: number, top: number) => ({
    left: Math.floor(left / chunkW) * chunkW,
    top: Math.floor(top / (rowHeight * 2)) * rowHeight * 2,
  })
  const quantizeRef = useRef(quantize)
  quantizeRef.current = quantize

  // ---- Free scrolling: the guide stops wherever it's let go (jumps like Home / "now" still land exactly)
  const programmaticUntil = useRef(0)
  const lastLeft = useRef(0)
  const dragging = useRef(false)
  const markProgrammatic = (ms = 700) => { programmaticUntil.current = performance.now() + ms }

  /** The left edge the texts were last fitted to: where the guide is heading, so a step is fitted once */
  const edge = useRef(0)
  const fit = () => {
    const cut = gridRef.current?.getElementsByClassName('g-prog cut')
    if (cut) fitTexts(cut, edge.current)
  }
  // (what was just drawn may have programmes at the edge that weren't there before)
  useLayoutEffect(fit)

  const onScroll = useCallback((e?: React.UIEvent) => {
    // (up and down doesn't change the time: asking for it would make the browser lay the page out
    // again in the middle of a frame, for every step of a held direction)
    if (!e || e.target !== scroller.current) {
      const left = sp.scrollLeft
      // The time bar sits outside the time scroller: move its labels along with it straight away
      if (ticksRef.current) ticksRef.current.style.transform = `translate3d(${-left}px,0,0)`
      // Moving through time by hand stops following live
      if (left !== lastLeft.current) {
        lastLeft.current = left
        if (performance.now() > programmaticUntil.current) following.current = false
      }
    }
    if (raf.current) return
    raf.current = requestAnimationFrame(() => {
      raf.current = 0
      const el = sp
      if (!el) return
      if (hscroller.current && lastLeft.current !== edge.current) {
        const to = headingTo(hscroller.current).left
        if (to !== edge.current) { edge.current = to; fit() }
      }
      const q = quantizeRef.current(lastLeft.current, el.scrollTop)
      // Drawing the newly visible rows/programmes is low priority: a drag or scroll never waits for it
      // (an hour and a few rows either side are already drawn, so nothing shows blank meanwhile)
      startTransition(() => setScroll((s) => (s.left === q.left && s.top === q.top ? s : q)))
    })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // The time axis starts 12 hours back and is re-anchored every hour, and zooming changes its scale.
  // Either moves every programme under a scroll position that stays put, so move the position too:
  // the time at the left edge stays the time at the left edge.
  const scale = useRef({ rangeStart, pxPerHour })
  useLayoutEffect(() => {
    const was = scale.current
    scale.current = { rangeStart, pxPerHour }
    if (was.rangeStart === rangeStart && was.pxPerHour === pxPerHour) return
    const leftTime = was.rangeStart + (sp.scrollLeft / was.pxPerHour) * HOUR
    markProgrammatic()
    sp.scrollLeft = Math.max(0, xOf(leftTime))
    onScroll()
  }, [rangeStart, pxPerHour, xOf, onScroll]) // eslint-disable-line react-hooks/exhaustive-deps

  // Blocks per channel, kept for as long as its programmes are the same: a cell is only drawn again when its block
  // is another, and with each batch of programmes that comes in while scrolling every cell on the screen was
  const blockCache = useRef(new Map<string, { from: number, list: Programme[] | undefined, blocks: Block[] }>())
  const blocksFor = useCallback((ch: Channel): Block[] => {
    const list = ch.epgKey ? epg.get(ch.epgKey) : NOTHING
    const cached = blockCache.current.get(ch.id)
    if (cached && cached.list === list && cached.from === rangeStart) return cached.blocks
    const blocks = buildBlocks(list, rangeStart, rangeEnd)
    // (those out of sight go now and then, or the programmes would be kept by them)
    if (blockCache.current.size > 300) blockCache.current.clear()
    blockCache.current.set(ch.id, { from: rangeStart, list, blocks })
    return blocks
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epgVersion, rangeStart, rangeEnd])

  // ---- Focus model
  const [focus, setFocus] = useState<{ row: number, t: number }>({ row: 0, t: now })
  /** The highlight belongs to keyboard/controller navigation: with the mouse it only gets in the way. */
  const [kbd, setKbd] = useState(false)
  /** "Now playing" landed on this row: a short glow to catch the eye (not the keyboard highlight) */
  const [flash, setFlash] = useState<{ row: number, n: number } | null>(null)
  useEffect(() => {
    if (!flash) return
    const t = setTimeout(() => setFlash(null), 2200)
    return () => clearTimeout(t)
  }, [flash])
  const focusRow = clamp(focus.row, 0, Math.max(0, channels.length - 1))
  const focusedChannel = channels[focusRow]
  const focusedBlocks = focusedChannel ? blocksFor(focusedChannel) : []
  const focusedIdx = focusedBlocks.length ? blockAt(focusedBlocks, focus.t) : -1
  const focusedBlock = focusedIdx >= 0 ? focusedBlocks[focusedIdx] : null

  useEffect(() => {
    if (focusedChannel) onSelect?.(focusedChannel, focusedBlock)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedChannel?.id, focusedChannel?.epgKey, focusedBlock?.start, focusedBlock?.p?.title])

  // What the highlight is on, for a screen reader: the focus itself stays on the guide. Written once it has come to
  // rest, straight into its element, so that nothing is drawn or measured for it and a held arrow costs nothing.
  const spoken = useRef<HTMLDivElement>(null)
  const saying = kbd && focusedChannel
    ? [focusedChannel.id, focusedBlock?.start, focusedBlock?.p?.title].join('|') : ''
  useEffect(() => {
    if (!saying || !focusedChannel) return
    const t = setTimeout(() => {
      if (spoken.current) spoken.current.textContent = inWords(focusedChannel, focusedBlock)
    }, 350)
    return () => clearTimeout(t)
  }, [saying]) // eslint-disable-line react-hooks/exhaustive-deps

  // Start at "now", on the playing channel if it's in the list
  const didInit = useRef(false)
  useLayoutEffect(() => {
    const el = sp
    if (!el || !size.width || !channels.length) return
    if (didInit.current) return
    didInit.current = true
    const row = Math.max(0, channels.findIndex((c) => c.id === playing?.id))
    setFocus({ row, t: Date.now() })
    markProgrammatic()
    el.scrollLeft = halfHourX()
    el.scrollTop = Math.max(0, row * rowHeight - rowHeight * 2)
    onScroll()
  }, [size.width, channels, playing?.id, xOf, rowHeight, headerW, onScroll, halfHourX])

  // A different list (another group, another sort order): back to the top. The same list refreshed:
  // stay put, with the highlight on the channel it was on (its row may have moved).
  const listKey = givenKey ?? channels.length + ':' + (channels[0]?.id ?? '')
  const shown = useRef({ key: listKey, channels, focusId: undefined as string | undefined })
  useLayoutEffect(() => {
    const was = shown.current
    shown.current = { key: listKey, channels, focusId: was.focusId }
    if (was.key !== listKey) {
      blockCache.current.clear()
      // The first list to arrive: the guide has only just opened, on the channel that's playing
      if (!was.channels.length) return
      sp.scrollTop = 0
      setFocus((f) => ({ row: 0, t: f.t }))
    } else if (was.channels !== channels && was.focusId) {
      const row = channels.findIndex((c) => c.id === was.focusId)
      const from = was.channels.findIndex((c) => c.id === was.focusId)
      if (row < 0 || row === from) return
      setFocus((f) => ({ row, t: f.t }))
      // The guide goes along with the highlight, which was off the screen otherwise. (With the mouse there is none:
      // then it stays where it is.)
      if (kbd && scroller.current) {
        const { top } = headingTo(scroller.current)
        sp.scrollTop = Math.max(0, top + (row - from) * rowHeight)
        reveal(row, null)
      }
    }
  }, [listKey, channels]) // eslint-disable-line react-hooks/exhaustive-deps
  // (declared after the effect above on purpose: that one needs the channel the highlight was on before the
  // list changed)
  useLayoutEffect(() => {
    shown.current.focusId = channels[clamp(focus.row, 0, Math.max(0, channels.length - 1))]?.id
  }, [focus.row, channels])

  /** Scrolls so the focused row/block is visible. `block` null = only scroll vertically (the time stays put). */
  const reveal = useCallback((row: number, block: Block | null) => {
    const el = sp
    if (!el) return
    const viewH = el.clientHeight - TIMEBAR_H
    const viewW = el.clientWidth - headerW
    const y = row * rowHeight
    const down = scroller.current
    const across = hscroller.current
    // From where it is heading, not where it has got to: quick presses add up
    let top = down ? headingTo(down).top : el.scrollTop
    // A few channels are kept in sight beyond the highlight, so it stays near the middle of a long list
    top = clamp(top + shift(y - top, rowHeight, viewH, 0.34), 0, Math.max(0, channels.length * rowHeight - viewH))
    let left = across ? headingTo(across).left : el.scrollLeft
    const onScreen = block && xOf(block.start) < left + viewW && xOf(block.stop) > left
    if (block && !(block.p === undefined && onScreen)) {
      const bx = xOf(block.start)
      const bw = xOf(block.stop) - bx
      if (bx < left) left = bx
      else if (bx + Math.min(bw, viewW) > left + viewW) left = bx + Math.min(bw, viewW) - viewW
    }
    if (top !== el.scrollTop || left !== el.scrollLeft) {
      markProgrammatic()
      if (down) glide(down, { top })
      if (across) glide(across, { left })
    }
  }, [rowHeight, headerW, xOf, channels.length])

  /**
   * Focuses row/time. `keepTime` is for up/down moves: the guide scrolls vertically only, so the
   * hours on screen don't shift just because the programme on the new row started earlier.
   */
  const move = useCallback((row: number, t: number, keepTime = false) => {
    row = clamp(row, 0, channels.length - 1)
    const blocks = channels[row] ? blocksFor(channels[row]) : []
    const block = blocks.length ? blocks[blockAt(blocks, t)] : null
    setFocus({ row, t })
    reveal(row, keepTime ? null : block)
  }, [channels, blocksFor, reveal])

  const following = useRef(false)
  const scrollToNow = useCallback((at?: 'half' | 'now') => {
    const el = sp
    if (!el) return
    const half = halfHourX()
    const across = hscroller.current
    const atHalf = Math.abs((across ? headingTo(across).left : el.scrollLeft) - half) < 3
    const exact = at ? at === 'now' : atHalf
    const target = exact ? Math.max(0, xOf(Date.now())) : half
    following.current = exact
    markProgrammatic(900)
    // (glide: a button pressed again meanwhile goes by where the guide is heading)
    if (across && keysMode()) glide(across, { left: target })
    else el.scrollTo({ left: target, behavior: 'smooth' })
    setFocus((f) => ({ row: f.row, t: Date.now() }))
  }, [xOf, halfHourX])

  // Keep following live while parked on "now"
  useEffect(() => {
    const el = sp
    if (!el || !following.current) return
    const target = Math.max(0, xOf(now))
    if (Math.abs(el.scrollLeft - target) < pxPerHour / 6) { markProgrammatic(); el.scrollLeft = target }
    else following.current = false
  }, [now, xOf, pxPerHour])

  // Left open, the guide goes on with the clock: one that stands at the current half hour (where it opens, and
  // where "Now" puts it) moves to the next when that comes, and a highlight on what was on goes to what is on
  // now. Anywhere else somebody put it there, and it stays.
  const clock = useRef({ half: halfOf(now), now })
  useEffect(() => {
    const was = clock.current
    const half = halfOf(now)
    clock.current = { half, now }
    const across = hscroller.current
    if (!across || dragging.current || following.current) return
    const left = headingTo(across).left
    const stood = Math.abs(left - Math.max(0, xOf(was.half))) < 3
    if (half !== was.half && stood) {
      markProgrammatic(900)
      if (isCalm()) across.scrollLeft = Math.max(0, xOf(half))
      else glide(across, { left: Math.max(0, xOf(half)) })
    }
    const ended = focusedBlock && focusedBlock.stop > was.now && focusedBlock.stop <= now
    if (ended && (stood || Math.abs(left - Math.max(0, xOf(half))) < 3)) setFocus((f) => ({ row: f.row, t: now }))
  }, [now]) // eslint-disable-line react-hooks/exhaustive-deps

  const scrollToTime = useCallback((t: number) => {
    const el = sp
    if (!el) return
    following.current = false
    markProgrammatic(900)
    el.scrollTo({ left: clamp(xOf(t), 0, el.scrollWidth - el.clientWidth), behavior: 'smooth' })
    setFocus((f) => ({ row: f.row, t: t + 1 }))
  }, [xOf])

  // ---- Type a channel number (keyboard digits / remote): jump after a short pause
  const [digits, setDigits] = useState('')
  const digitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const jumpToNumber = useCallback((num: string) => {
    const n = Number(num)
    let row = channels.findIndex((c) => c.num === n)
    if (row < 0) row = channels.findIndex((c) => c.num !== undefined && c.num >= n)
    if (row < 0) row = channels.findIndex((c) => new RegExp('^\\D{0,12}\\b' + num + '\\b').test(c.name))
    if (row >= 0) move(row, clamp(focus.t, tOf(sp.scrollLeft), Infinity), true)
    setDigits('')
  }, [channels, move, focus.t, tOf])
  const typeDigit = (d: string) => {
    const next = (digits + d).slice(-5)
    setDigits(next)
    clearTimeout(digitTimer.current)
    digitTimer.current = setTimeout(() => jumpToNumber(next), 1300)
  }

  useImperativeHandle(ref, () => ({
    focus: () => scroller.current?.focus({ preventScroll: true }),
    scrollToNow,
    scrollToTime,
    focusRow: (row: number) => move(row, Math.max(focus.t, tOf(sp.scrollLeft)), true),
    showChannelNow: (row: number, time?: number) => {
      const el = sp
      if (!el) return
      // (yesterday's game, watched from the archive, is further back than the guide goes)
      if (time !== undefined && time < rangeStart) time = undefined
      following.current = false
      // Show where it landed with a short glow (the highlight ring is for the keyboard and controllers)
      if (
        !document.documentElement.classList.contains('keys')
        && !document.documentElement.classList.contains('gamepad')
      ) {
        setKbd(false)
        setFlash({ row, n: Date.now() })
      } else {
        setKbd(true)
      }
      setFocus({ row, t: (time ?? Date.now()) + 1 })
      markProgrammatic(900)
      // Now: the current half-hour (like the Now button). Earlier (rewound, or from the archive): the half-hour of
      // the moment that plays, where the line of what plays is
      const left = time === undefined ? halfHourX() : Math.max(0, xOf(Math.floor(time / (30 * MINUTE)) * 30 * MINUTE))
      const top = Math.max(0, row * rowHeight - (el.clientHeight - TIMEBAR_H) / 2 + rowHeight / 2)
      // (glide: it takes over from whatever is still sliding. Hundreds of channels are jumped, not slid past.)
      if (Math.abs(top - el.scrollTop) > el.clientHeight * 2) el.scrollTop = top
      else if (scroller.current) glide(scroller.current, { top })
      if (hscroller.current) glide(hscroller.current, { left })
    },
  }), [scrollToNow, scrollToTime, move, focus.t, tOf, halfHourX, rowHeight, channels, blocksFor, rangeStart, xOf])

  /** Focus a time on the current row, scrolling so it stays in view */
  const moveTime = (t: number) => {
    const el = sp
    if (!el) return
    setFocus({ row: focusRow, t })
    const viewW = el.clientWidth - headerW
    const x = xOf(t)
    const from = hscroller.current ? headingTo(hscroller.current).left : el.scrollLeft
    if (x < from || x > from + viewW - pxPerHour / 2) {
      markProgrammatic()
      const left = Math.max(0, x - (x < from ? 0 : viewW - pxPerHour / 2))
      if (hscroller.current) glide(hscroller.current, { left })
    }
  }

  const NAV_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']

  /** Turns the keyboard highlight on, on a programme that is on screen. True if it had to move to get there. */
  const showHighlight = () => {
    const el = sp
    if (!el || !channels.length) return false
    setKbd(true)
    const rowTop = Math.ceil(el.scrollTop / rowHeight)
    const rowsVisible = Math.floor((el.clientHeight - TIMEBAR_H) / rowHeight)
    const row = clamp(focus.row, rowTop, Math.max(rowTop, rowTop + rowsVisible - 1))
    const t = clamp(focus.t, tOf(el.scrollLeft) + 1, tOf(el.scrollLeft + el.clientWidth - headerW) - 1)
    if (row === focus.row && t === focus.t) return false
    const r2 = clamp(row, 0, channels.length - 1)
    setFocus({ row: r2, t })
    reveal(r2, null) // make sure the row it lands on is fully in view
    return true
  }

  // The guide can have the focus before it has any channels: the highlight shows as soon as they come
  const ready = channels.length > 0 && size.height > 0
  useEffect(() => {
    if (ready && !kbd && keysMode() && document.activeElement === scroller.current) showHighlight()
  }, [ready]) // eslint-disable-line react-hooks/exhaustive-deps

  // TV layout, left on what is on now (or was on before): a press is the way out to the groups, held down it
  // walks back in time. Which of the two it is shows only when the key comes up or begins to repeat.
  const leftTap = useRef(false)
  const backHold = useRef(false)
  const letOut = useRef(false)
  const onKeyUp = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft') return
    backHold.current = false
    if (!leftTap.current) return
    leftTap.current = false
    // (the same key once more, which this time is let through to whatever is beside the guide)
    letOut.current = true
    scroller.current?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    letOut.current = false
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!channels.length) return
    const el = sp
    if (e.target !== e.currentTarget) {
      // The Now button in the corner (the one control inside the guide): down returns to the
      // programmes, the other arrows carry on out of the guide (up to the player, right to the
      // toolbar, left to the groups), Enter is the button's own click
      if (!(e.target as HTMLElement).closest('.g-now-btn')) return
      if (e.key === 'ArrowDown') {
        scroller.current?.focus({ preventScroll: true })
        showHighlight()
        e.preventDefault()
        e.stopPropagation()
      }
      return
    }
    if (e.key === 'Escape' && kbd && !digits && !keysMode()) {
      setKbd(false)
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (NAV_KEYS.includes(e.key) || e.key === 'Enter' || e.key === ' ') {
      // Coming back from the mouse: put the highlight on what's on screen rather than wherever it was
      if (!kbd && showHighlight()) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
    }
    const rowsPerPage = Math.max(1, Math.floor((el.clientHeight - TIMEBAR_H) / rowHeight) - 1)
    // Keep the visual time position when moving vertically, using the block's midpoint
    // when it's on screen (so long programmes don't drag the focus off-screen).
    const viewLeft = hscroller.current ? headingTo(hscroller.current).left : el.scrollLeft
    const viewT0 = tOf(viewLeft)
    const viewT1 = tOf(viewLeft + el.clientWidth - headerW)
    const anchorT = clamp(focus.t, viewT0, viewT1 - 1)
    let handled = true
    if (/^[0-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      typeDigit(e.key)
      e.preventDefault()
      return
    }
    if (digits && e.key === 'Enter') {
      clearTimeout(digitTimer.current)
      jumpToNumber(digits)
      e.preventDefault()
      return
    }
    if (digits && (e.key === 'Escape' || e.key === 'Backspace')) {
      clearTimeout(digitTimer.current)
      setDigits('')
      e.preventDefault()
      e.stopPropagation()
      return
    }
    const fb = focusedBlock
    const fbLive = !!fb && fb.start <= Date.now() && fb.stop > Date.now()
    switch (e.key) {
      case 'ArrowDown':
        if (focusRow >= channels.length - 1) bump('down')
        else move(focusRow + 1, anchorT, true)
        break
      // Above the first channel is the Now button in the corner; above that, the toolbar
      case 'ArrowUp':
        if (focusRow > 0) move(focusRow - 1, anchorT, true)
        // Held down, it stops at the first channel; leaving the guide takes a press of its own
        else if (e.repeat) bump('up')
        else {
          const now = scroller.current?.querySelector<HTMLElement>('.g-now-btn')
          if (now) now.focus({ preventScroll: true })
          else handled = false
        }
        break
      case 'ArrowRight': {
        const cur = focusedBlocks[focusedIdx]
        if (cur && !cur.p) {
          // Walk through "No information" in half-hour steps (snapped), into the next programme when reached
          const t = Math.floor(Math.max(focus.t, viewT0) / FILLER_STEP) * FILLER_STEP + FILLER_STEP
          if (t < cur.stop) { if (t < rangeEnd) { moveTime(t) } break }
        }
        const b = focusedBlocks[focusedIdx + 1]
        if (b) move(focusRow, Math.max(b.start, viewT0 > b.start && b.stop > viewT0 ? viewT0 : b.start))
        break
      }
      case 'ArrowLeft': {
        const cur = focusedBlocks[focusedIdx]
        // The half hour the guide opens on is a stop on the way back: a programme that began before it is
        // selected there first, and the next press goes to its beginning. Held down, it stops there too.
        const half = halfHourX()
        const nextHalf = half + (FILLER_STEP / HOUR) * pxPerHour
        // (a channel without a guide is one long gap: only its part around now counts as "now")
        const atNow = isCouch() && !!cur && cur.start <= Date.now() && (!!cur.p || xOf(focus.t) < nextHalf)
        if (atNow && letOut.current) { handled = false; break }
        if (atNow && !e.repeat) { leftTap.current = true; break }
        if (e.repeat && leftTap.current) { leftTap.current = false; backHold.current = true }
        // (a hold that began at now is meant to go back; one that comes from later stops at the half hour)
        const past = (t: number) => e.repeat && !backHold.current && viewLeft > half - 3 && xOf(t) < half - 3
        const back = (b: Block) => {
          const stop = Math.min(viewLeft, half)
          const first = b !== cur || viewLeft > stop + 3
          if (first && xOf(b.start) < stop - 3 && xOf(b.stop) > half + 3) moveTime(tOf(stop))
          else if (past(b.start)) bump('left')
          else move(focusRow, b.start)
        }
        if (cur && !cur.p) {
          const t = Math.ceil(Math.min(focus.t, viewT1) / FILLER_STEP) * FILLER_STEP - FILLER_STEP
          if (t >= cur.start && t > rangeStart) { if (past(t)) bump('left'); else moveTime(t); break }
          if (t < cur.start && focusedBlocks[focusedIdx - 1]) { back(focusedBlocks[focusedIdx - 1]); break }
          if (t <= rangeStart) { handled = false; break }
        }
        // If the current block starts off-screen, first scroll to its start
        if (cur && xOf(cur.start) < viewLeft - 4) { back(cur); break }
        const b = focusedBlocks[focusedIdx - 1]
        if (b && b.stop > rangeStart) back(b)
        else if (e.repeat) bump('left')
        else handled = false
        break
      }
      case 'PageDown':
        if (focusRow >= channels.length - 1) bump('down')
        else move(focusRow + rowsPerPage, anchorT, true)
        break
      case 'PageUp':
        if (focusRow === 0) bump('up')
        else move(focusRow - rowsPerPage, anchorT, true)
        break
      case 'Home': scrollToNow(); break
      // A remote has no button for "now" (a controller's View): Back from later on, or from the past, comes back
      // to it first
      case 'Escape': {
        const away = focus.t > Date.now() + HOUR || viewLeft < halfHourX() - 3
        if (remoteMode() && away) scrollToNow(); else handled = false
        break
      }
      case 'End': move(channels.length - 1, anchorT, true); break
      case 'Enter': case ' ':
        // (held a little long, it played the channel and was full screen at once)
        if (e.repeat) break
        if (fb?.p && !fbLive && onOpen) onOpen(channels[focusRow], fb, focusRow)
        else onPlay(channels[focusRow], focusRow)
        break
      case 'i': case 'I': case 'ContextMenu':
        if (onOpen) onOpen(channels[focusRow], fb, focusRow); else handled = false
        break
      default: handled = false
    }
    if (handled) { e.preventDefault(); e.stopPropagation() }
  }

  // ---- Mouse wheel over the time bar scrolls sideways
  const timebar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const bar = timebar.current
    if (!bar) return
    const onWheel = (e: WheelEvent) => {
      const el = sp
      if (!el) return
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      if (!d) return
      e.preventDefault()
      following.current = false
      setKbd(false)
      // deltaMode 1 = lines (Firefox with a mouse wheel)
      el.scrollLeft += e.deltaMode === 1 ? d * 40 : d
    }
    bar.addEventListener('wheel', onWheel, { passive: false })
    return () => bar.removeEventListener('wheel', onWheel)
  }, [channels.length > 0])

  // ---- Mouse drag to pan (touch scrolls natively; on the time bar a finger drags through time)
  const drag = useRef<{
    x: number
    y: number
    left: number
    top: number
    moved: boolean
    timeOnly: boolean
    nx?: number
    ny?: number
    raf?: number
  }
    | null>(null)
  // ---- A finger held still on a channel or a programme opens what can be done with it, as "i" does: a tap
  // plays, and an iPhone has no right click (it sends no `contextmenu` for a long press). Scrolling is the
  // browser's own and ends it (`pointercancel`), so the two scrollers are as they were.
  const hold = useRef<{ timer?: ReturnType<typeof setTimeout>, x: number, y: number, fired: number }>(
    { x: 0, y: 0, fired: 0 }
  )
  const endHold = () => { clearTimeout(hold.current.timer); hold.current.timer = undefined }
  useEffect(() => endHold, [])
  const startHold = (x: number, y: number) => {
    endHold()
    hold.current.x = x
    hold.current.y = y
    hold.current.timer = setTimeout(() => {
      hold.current.timer = undefined
      const c = latest.current
      const grid = gridRef.current?.getBoundingClientRect()
      const box = scroller.current?.getBoundingClientRect()
      if (!grid || !box || !c.onOpen || y < box.top + TIMEBAR_H) return
      const row = Math.floor((y - grid.top) / rowHeight)
      const ch = c.channels[row]
      if (!ch) return
      // (on the channel itself: what is on now)
      const t = x < box.left + headerW ? Date.now() : tOf(x - grid.left)
      const blocks = blocksFor(ch)
      hold.current.fired = Date.now()
      setFocus({ row, t })
      c.onOpen(ch, blocks.length ? blocks[blockAt(blocks, t)] : null, row)
    }, HOLD_MS)
  }
  /** The click that ends a hold is not for whatever opened under the finger */
  const afterHold = () => {
    if (Date.now() - hold.current.fired > 60_000) return
    const stop = (ev: Event) => { ev.stopPropagation(); ev.preventDefault() }
    window.addEventListener('click', stop, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 400)
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' || e.pointerType === 'touch') setKbd(false)
    hold.current.fired = 0
    if (e.pointerType === 'touch' && !(e.target as HTMLElement).closest('.g-timebar, .g-hbar, button')) {
      startHold(e.clientX, e.clientY)
    }
    // Dragging on the time bar only moves through time (vertical position stays locked); a finger
    // can do that too, since the time bar isn't inside the time scroller
    const timeOnly = !!(e.target as HTMLElement).closest('.g-timebar')
    if (!((e.pointerType === 'mouse' && e.button === 0) || (e.pointerType !== 'mouse' && timeOnly))) return
    const el = sp
    drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false, timeOnly }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    // Back on the mouse: drop the keyboard highlight. (With a controller it takes more than a nudge of the mouse
    // to be back on it, which input/mode.ts decides.)
    if (e.pointerType === 'mouse' && kbd && !padMode()) setKbd(false)
    const h = hold.current
    if (h.timer && Math.abs(e.clientX - h.x) + Math.abs(e.clientY - h.y) > 10) endHold()
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (!d.moved && (d.timeOnly ? Math.abs(dx) : Math.abs(dx) + Math.abs(dy)) < 6) return
    following.current = false
    if (!d.moved) {
      d.moved = true
      dragging.current = true
      scroller.current!.setPointerCapture(e.pointerId)
      scroller.current!.classList.add('dragging')
    }
    // Mice report far more often than the screen redraws: move once per frame, to the latest position
    d.nx = d.left - dx
    d.ny = d.timeOnly ? undefined : d.top - dy
    if (!d.raf) {
      d.raf = requestAnimationFrame(() => {
        d.raf = 0
        if (d.nx !== undefined) sp.scrollLeft = d.nx
        if (d.ny !== undefined) sp.scrollTop = d.ny
      })
    }
  }
  const endDrag = (e: React.PointerEvent) => {
    if (hold.current.timer) endHold()
    else if (e.type === 'pointerup' && e.pointerType === 'touch' && hold.current.fired) {
      afterHold()
      hold.current.fired = 0
    }
    const d = drag.current
    if (d?.moved) {
      dragging.current = false
      // Land exactly where the mouse let go
      if (d.raf) {
        cancelAnimationFrame(d.raf)
        d.raf = 0
        if (d.nx !== undefined) sp.scrollLeft = d.nx
        if (d.ny !== undefined) sp.scrollTop = d.ny
      }
      scroller.current!.classList.remove('dragging')
      scroller.current!.releasePointerCapture?.(e.pointerId)
      // Swallow the click that follows a drag
      const stop = (ev: Event) => { ev.stopPropagation(); ev.preventDefault() }
      window.addEventListener('click', stop, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0)
    }
    drag.current = null
  }

  // ---- Clicks on cells. The cells are memoised, so what they call must stay the same function from
  // one render to the next (otherwise every cell on screen is drawn again each time anything in the
  // guide changes). These read whatever is current through a ref instead.
  const latest = useRef({ channels, onPlay, onMenu, onOpen, focusRow, focusedBlock })
  latest.current = { channels, onPlay, onMenu, onOpen, focusRow, focusedBlock }
  const pickProgramme = useCallback((row: number, b: Block, e: React.MouseEvent) => {
    const c = latest.current
    const ch = c.channels[row]
    if (!ch) return
    const t = Date.now()
    const live = b.start <= t && b.stop > t
    if (live || !b.p) c.onPlay(ch, row)
    else if (c.onMenu) c.onMenu(ch, b, { x: e.clientX, y: e.clientY }, row)
    else if (row === c.focusRow && b.start === c.focusedBlock?.start && c.onOpen) c.onOpen(ch, b, row)
    setFocus({ row, t: b.start + 1 })
  }, [])
  const menuProgramme = useCallback((row: number, b: Block, e: React.MouseEvent) => {
    const c = latest.current
    const ch = c.channels[row]
    if (!ch || !c.onMenu) return
    e.preventDefault()
    c.onMenu(ch, b, { x: e.clientX, y: e.clientY }, row)
  }, [])
  const pickChannel = useCallback((row: number) => {
    const c = latest.current
    const ch = c.channels[row]
    if (!ch) return
    setFocus({ row, t: Date.now() })
    c.onPlay(ch, row)
  }, [])

  // ---- Visible window
  const viewW = size.width - headerW
  const viewH = size.height - TIMEBAR_H
  // How much is drawn beyond what shows: a finger can fling the guide a long way, a controller goes
  // step by step, and a console is glad of every row it doesn't have to keep
  const couch = useCouch()
  const light = useLight()
  const [above, below, ahead] = light ? [1, 2, 1] : couch ? [2, 4, 1] : [5, 8, 2]
  const firstRow = Math.max(0, Math.floor(scroll.top / rowHeight) - above)
  const lastRow = Math.min(channels.length - 1, Math.ceil((scroll.top + viewH) / rowHeight) + below)
  const t0 = tOf(scroll.left) - HOUR * 1.5
  const t1 = tOf(scroll.left + viewW + chunkW) + HOUR * 1.5

  const rows = []
  for (let r = firstRow; r <= lastRow; r++) {
    const ch = channels[r]
    if (!ch) continue
    const blocks = blocksFor(ch)
    const on = playing?.id === ch.id ? playing : null
    const loading = ch.epgKey ? epg.get(ch.epgKey) === undefined : false
    const cells = []
    let i = blockAt(blocks, t0)
    for (; i < blocks.length && blocks[i].start < t1; i++) {
      const b = blocks[i]
      if (b.stop <= t0) continue
      const focused = kbd && r === focusRow && i === focusedIdx
      const flashed = !!flash && r === flash.row && i === focusedIdx
      const p = b.p
      const gid = p && ch.epgKey ? progGame.get(`${ch.epgKey}|${p.start}`) : undefined
      const game = gid ? gameById(gid) : undefined
      const mk = p ? marks?.get(`${ch.id}|${p.start}`) : undefined
      const x = xOf(b.start)
      const w = xOf(b.stop) - x
      // The left edge runs through it, or will before the guide is drawn again
      const cut = x < scroll.left + chunkW * ahead && x + w > scroll.left
      cells.push(
        <ProgrammeCell key={b.start} row={r} block={b} x={x} w={w} h={rowHeight} now={now} cut={cut}
          kind={kindsOn ? p?.genre : undefined}
          focused={focused} flashed={flashed} loading={loading}
          playing={!!on && playsIn(on, b, now)} device={on?.device}
          archive={!!p && b.stop <= now && canCatchup(ch, p.start, now)}
          remind={!!mk?.has('remind')} record={!!mk?.has('record')}
          badge={game ? scoreLine(game, hidden(game)) : undefined} badgeLive={game?.state === 'in'}
          onPick={pickProgramme} onMenu={onMenu && p ? menuProgramme : undefined} />,
      )
    }
    rows.push(<div key={ch.id} className="g-row" style={{ top: r * rowHeight, height: rowHeight }}>{cells}</div>)
  }

  const headers = []
  for (let r = firstRow; r <= lastRow; r++) {
    const ch = channels[r]
    if (!ch) continue
    headers.push(
      <ChannelCell key={ch.id} row={r} ch={ch} top={r * rowHeight} h={rowHeight} narrow={narrow}
        playing={ch.id === playing?.id} device={ch.id === playing?.id ? playing.device : undefined}
        focused={kbd && r === focusRow} onPick={pickChannel}
        watching={watching?.get(ch.id)
          ?? (ch.variants ? ch.variants.map((v) => watching?.get(v.id)).find(Boolean) : undefined)}
        busy={!!fullSources?.has(ch.sourceId)} />,
    )
  }

  // Timeline labels every 30 minutes
  const labels = []
  /** Midnights on screen: a day chip in the time bar and a faint line down the guide */
  const dayLines = []
  const step = 30 * MINUTE
  // (by the clock on the wall, which in some countries is half an hour or a quarter off everybody else's)
  const zone = new Date(now).getTimezoneOffset() * MINUTE
  const firstTick = Math.floor((Math.max(rangeStart, t0) - zone) / step) * step + zone
  for (let t = firstTick; t < Math.min(rangeEnd, t1); t += step) {
    const d = new Date(t)
    const midnight = d.getHours() === 0 && d.getMinutes() === 0
    labels.push(
      <div
        key={t}
        className={'g-tick' + (d.getMinutes() === 0 ? ' hour' : '') + (midnight ? ' midnight' : '')}
        style={{ left: xOf(t) }}
      >
        {midnight && <span className="g-day-chip">{d.toLocaleDateString([], { weekday: 'short' })} {d.getDate()}</span>}
        {fmtTime(t)}
      </div>,
    )
    if (midnight) dayLines.push(<div key={'d' + t} className="g-day-line" style={{ left: xOf(t) }} />)
  }
  const nowX = xOf(now)

  return (
    <div className="guide" ref={scroller} tabIndex={0} onScroll={onScroll} data-nav-default
      onKeyDown={onKeyDown} onKeyUp={onKeyUp}
      onFocus={(e) => { if (e.target === e.currentTarget && keysMode() && !kbd) showHighlight() }}
      onBlur={(e) => { if (kbd && !e.currentTarget.contains(e.relatedTarget as Node | null)) setKbd(false) }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}
      onWheel={() => { if (kbd) setKbd(false) }}
      onContextMenuCapture={(e) => {
        // (an Android phone sends a right click for the same hold: it has been answered)
        if (hold.current.timer) endHold()
        if (hold.current.fired) { e.preventDefault(); e.stopPropagation(); return }
        // On the channel itself: what can be done with it, as with a programme
        const ch = channels[Math.floor((e.clientY - gridRef.current!.getBoundingClientRect().top) / rowHeight)]
        if (!ch || !onOpen || !(e.target as HTMLElement).closest('.g-ch')) return
        e.preventDefault()
        const blocks = blocksFor(ch)
        onOpen(ch, blocks.length ? blocks[blockAt(blocks, Date.now())] : null, channels.indexOf(ch))
      }}
      // (it has the arrows to itself, and what the highlight is on is said by `spoken`)
      role="application" aria-label="TV guide" data-nav-container="guide"
      style={{ '--hw': headerW + 'px', '--rh': rowHeight + 'px' } as React.CSSProperties}>
      <div className="sr-only" aria-live="polite" ref={spoken} />
      {digits && <div className="g-digits" aria-live="polite">{digits}</div>}
      {!channels.length && <div className="guide-empty">{emptyText || 'No channels.'}</div>}
      <div
        className="g-timebar"
        ref={timebar}
        style={{ height: TIMEBAR_H, display: channels.length ? undefined : 'none' }}
        title="Drag or scroll here to move through time. Home jumps back to now."
      >
          <div className="g-corner" style={{ width: headerW }}>
            <NowButton
              scroller={hscroller}
              tOf={tOf}
              xOf={xOf}
              now={now}
              halfHourX={halfHourX}
              narrow={narrow}
              onClick={() => scrollToNow()}
            />
          </div>
          <div className="g-ticks-clip" style={{ left: headerW }}><div className="g-ticks" ref={ticksRef}>
            {labels}
            <div className="g-now-tick" style={{ left: nowX }} />
            {playing && !playing.device && <PlayLine xOf={xOf} tick />}
          </div></div>
        </div>
      <div
        className="g-hscroll"
        ref={hscroller}
        onScroll={onScroll}
        style={{ display: channels.length ? undefined : 'none' }}
      >
      <div className="g-canvas" style={{ width: headerW + totalW, height: totalH }}>
        <div className="g-channels" style={{ width: headerW, height: totalH }}>{headers}</div>
        <div className="g-grid" ref={gridRef} style={{ left: headerW, top: 0, width: totalW, height: totalH }}>
          {dayLines}
          {rows}
          <div className="g-now-line" style={{ left: nowX }} />
          {/* (where a channel of this list is being watched, when that isn't now) */}
          {playing && !playing.device && <PlayLine xOf={xOf} />}
        </div>
      </div>
      </div>
      {channels.length > 0 && (
        <HScrollBar
          scroller={hscroller}
          left={headerW}
          width={totalW}
          onUse={() => { following.current = false; setKbd(false) }}
        />
      )}
    </div>
  )
}))
