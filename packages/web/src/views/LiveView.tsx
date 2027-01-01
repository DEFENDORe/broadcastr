// Live TV: the groups, the docked player with what is on, and the guide.

import { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { Channel } from '@broadcastr/core/types'
import { KINDS, type Kind } from '@broadcastr/core/lib/genre'
import { channelsFor, channelsHere, groupsFor, groupsHere } from '../data/queries'
import { useAsync, useDataVersion, useEpgVersion, useNow, useMediaQuery, useSticky } from '../lib/hooks'
import { useApp, useSettings, toast } from '../app/state'
import { Guide, type GuideHandle } from '../guide/Guide'
import type { Block } from '../guide/blocks'
import { openDialog } from '../app/nav'
import { listIs, withList } from '../player/listGroup'
import { GuideSkeleton } from '../ui/Skeleton'
import { GroupPanel } from '../ui/GroupPanel'
import { PlayerFrame } from '../player/PlayerFrame'
import { rewoundTo } from '../player/position'
import { PHONE_LAYOUT } from '../ui/PhoneOrientation'
import { player } from '../player/controller'
import { isTv, playerStore, usePlayer } from '../player/state'
import { streamsOf } from '../player/streams'
import { playingGuide } from '../player/channelGuide'
import { epg, findAt, findNext } from '../guide/epg'
import { Failed } from '../ui/Failed'
import { Icon } from '../ui/Icon'
import { Logo } from '../ui/Logo'
import { LOCKED_TIP, versionsTip } from '../ui/tips'
import { fmtTime, HOUR } from '@broadcastr/core/lib/util'
import { backend } from '../backend'
import { createStore, useStore } from '../lib/store'
import { isLight } from '../lib/light'
import { openProgrammeMenu } from './programme/ProgrammeMenu'
import { ProgrammeActions, GameBadge } from './programme/ProgrammeActions'
import { OnTvBackdrop, OnTvFacts, OnTvPeople, OnTvPoster, useOnTv } from './programme/OnTv'
import { litStore, openProgramme } from './programme/store'
import { scheduleIndex } from '../app/scheduler'
import { useSports } from '../sports/store'
import { liveReveal } from '../app/nowPlaying'
import { useChannelPlaying } from '../app/playing'
import { playsIn, type Playing } from '../player/whatPlays'
import { PlayingMark } from '../ui/PlayingMark'
import { rowIdFor } from '@broadcastr/core/lib/variants'
import { isCategoryKey, type GroupEntry } from '@broadcastr/core/prefs'
import { useHold } from '../input/hold'
import { useCouch, isCouch } from '../input/couch'
import { useNowData } from '../data/now'
import { outOfReach } from '../data/outOfReach'
import { channelOrder, setChannelOrder } from '../data/channelOrder'
import { GuideOptions } from '../guide/GuideOptions'

let revealConsumed = 0

/**
 * What the highlight in the guide is on. Not the page's own state: then every press drew the whole page again, where
 * only the words about the programme are to change.
 */
const selectedStore = createStore<{ sel: { ch: Channel, block: Block | null } | null }>({ sel: null })
function select (ch: Channel, block: Block | null) {
  selectedStore.set({ sel: { ch, block } })
  // (for the hints: OK watches what is on now, and opens what can be done with anything else)
  const now = Date.now()
  litStore.set({ now: !block?.p || (block.start <= now && block.stop > now) })
}

/** The kinds the filter above the guide offers, in its order, with the words for one */
const FILTERS: Kind[] = ['sports', 'movie', 'series', 'news', 'kids', 'docs', 'music']
const kindName = (k: Kind) => KINDS.find(([kind]) => kind === k)?.[1] ?? k

/** Guide channels with a game on right now that the scoreboards know (its programme need not say it is sport) */
function gamesNowKeys (progGame: Map<string, string>) {
  const now = Date.now()
  const keys = new Set<string>()
  for (const k of progGame.keys()) {
    const [key, start] = [k.slice(0, k.lastIndexOf('|')), Number(k.slice(k.lastIndexOf('|') + 1))]
    if (start <= now && start > now - 5 * HOUR) keys.add(key)
  }
  return keys
}

function jumpTargets (now: number) {
  const at = (dayOffset: number, h: number) => {
    const d = new Date(now)
    d.setDate(d.getDate() + dayOffset)
    d.setHours(h, 0, 0, 0)
    return d.getTime()
  }
  const out: { label: string, t: number }[] = []
  const prime = at(0, 20)
  if (prime > now) out.push({ label: 'Tonight 8 PM', t: prime })
  out.push({ label: 'Tomorrow morning', t: at(1, 8) }, { label: 'Tomorrow afternoon', t: at(1, 13) }, {
    label: 'Tomorrow 8 PM',
    t: at(1, 20),
  })
  for (const d of [2, 3]) {
    const name = new Date(at(d, 12)).toLocaleDateString([], { weekday: 'long' })
    out.push({ label: `${name} morning`, t: at(d, 8) }, { label: `${name} 8 PM`, t: at(d, 20) })
  }
  return out.filter((x) => x.t < now + 70 * HOUR)
}

/** Where Live TV opens until somebody picks a group: the first there is, unless that is next to nothing */
function firstGroup (groups: GroupEntry[]) {
  const first = groups.find((g) => isCategoryKey(g.key))
  const all = first && (first.count ?? 0) < 5 ? groups.find((g) => g.key === 'all') : undefined
  return (all ?? first ?? groups.find((g) => !g.heading))?.key ?? null
}

export function LiveView () {
  const version = useDataVersion('groups', 'channels', 'sources', 'favorites', 'epg', 'mygroups')
  const playsVersion = useDataVersion('plays')
  const loadingChannels = useApp((s) => Object.values(s.imports).some((i) => i.kind === 'content'))
  const [groups, groupsComing, groupsFailed] = useAsync(
    () => groupsFor('live'), [version, playsVersion], groupsHere('live') ?? []
  )
  const [groupKey, setGroupKey] = useState<string | null>(() => localStorage.getItem('broadcastr.liveGroup'))
  const [modeChoice, setMode] = useState<'guide' | 'list'>(() =>
    (localStorage.getItem('broadcastr.liveMode') as 'guide' | 'list') || 'guide')
  const [sort, setSort] = useState(channelOrder)
  const [groupsOpen, setGroupsOpen] = useState(false)
  // (a new visit: nothing is highlighted yet)
  useState(() => selectedStore.set({ sel: null }))
  const pxPerHour = useSettings((s) => s.guidePxPerHour)
  const rowHeight = useSettings((s) => s.guideRowHeight)
  const streams = usePlayer(streamsOf)
  const playingChannelId = usePlayer((s) => (s.item?.kind === 'live' ? s.item.channel.id : undefined))
  const playerMode = usePlayer((s) => s.mode)
  const hasItem = usePlayer((s) => !!s.item)
  // Live TV, or a programme from a channel's archive: what plays in the dock beside the guide
  const tvPlaying = usePlayer((s) => isTv(s.item))
  const compact = useMediaQuery(PHONE_LAYOUT)
  const guideRef = useRef<GuideHandle>(null)
  // The TV layout always shows the guide, and only what can be used from across a room
  const couch = useCouch()
  const mode = couch ? 'guide' : modeChoice
  // Who's watching what on the server (badges), and providers with no stream left for us (dimmed)
  const item = usePlayer((s) => s.item)
  const nowKey = useNowData((d) => JSON.stringify([d.channels, outOfReach(d.sources, item)]))
  const { watching, fullSources } = useMemo(() => {
    const [chs, full] = nowKey
      ? JSON.parse(nowKey) as [{ channelId: string, viewers: number, recording: boolean }[], string[]]
      : [[], []]
    return {
      watching: new Map(chs.map((c) => [c.channelId, { viewers: c.viewers, recording: c.recording }])),
      fullSources: new Set(full),
    }
  }, [nowKey])

  // Pick a sensible default group once groups load
  const activeKey = groupKey && groups.some((g) => g.key === groupKey)
    ? groupKey
    : firstGroup(groups)
  const atOnce = (activeKey && channelsHere(activeKey, sort)) || null
  const [loaded, , channelsFailed] = useAsync(
    async () => ({ key: activeKey, list: activeKey ? await channelsFor(activeKey, sort) : [] as Channel[] }),
    [activeKey, sort, version, activeKey === 'recent' ? playsVersion : 0],
    { key: atOnce && activeKey, list: atOnce ?? [] }
  )
  const allChannels = loaded.list
  // Neither the groups nor a first list of channels are here yet: the guide's shape, and no word of there being none
  // Asked for in vain. (A group whose list is here already keeps it: only another group's is not to stand in for it)
  const failed = !groups.length ? groupsFailed : loaded.key !== activeKey ? channelsFailed : null
  // (on a weak device the page itself first, which answers the press, and the guide in it a moment later)
  const [answered, setAnswered] = useState(!isLight())
  useEffect(() => {
    if (answered) return
    let t: ReturnType<typeof setTimeout> | undefined
    const f = requestAnimationFrame(() => { t = setTimeout(() => setAnswered(true)) })
    return () => { cancelAnimationFrame(f); clearTimeout(t) }
  }, [answered])
  const coming = !answered
    || (!failed && !allChannels.length && (activeKey ? loaded.key !== activeKey : groupsComing))
  const sportsOn = useSettings((s) => s.sportsEnabled)
  // Only the channels with one kind of programme on right now, if somebody chose a kind (kept while away)
  const [kind, setKind] = useSticky<Kind | ''>('live.kind', '')
  const progGame = useSports((s) => s.progGame)
  const minute = Math.floor(useNow(60_000) / 300_000)
  // Asked all the time (cheap), so the list can say how many channels have each kind on, and grey out those none has
  const [kindsOn] = useAsync(
    async () => ({ kinds: await backend.kindsNow(), of: progGame }),
    [progGame, minute, version],
    null as { kinds: Record<string, string[]>, of: Map<string, string> } | null
  )
  const liveEventIds = useSports((s) => {
    const ids = new Set<string>()
    for (const g of s.games) {
      if (g.state === 'in') {
        for (const o of s.options.get(g.id) ?? []) if (o.kind === 'event' || o.live) ids.add(o.channel.id)
      }
    }
    return [...ids].sort().join(',')
  })
  const byKind = useMemo(() => {
    if (!kindsOn) return null
    const out = new Map<Kind, Channel[]>()
    for (const k of FILTERS) {
      const keys = new Set(kindsOn.kinds[k] ?? [])
      // (a game the scoreboards know is sport whatever its programme says, and so is a channel made for one)
      const events = new Set(k === 'sports' && sportsOn && liveEventIds ? liveEventIds.split(',') : [])
      if (k === 'sports' && sportsOn) for (const key of gamesNowKeys(kindsOn.of)) keys.add(key)
      out.set(k, allChannels.filter((c) => (c.epgKey && keys.has(c.epgKey)) || events.has(c.id)))
    }
    return out
  }, [allChannels, kindsOn, liveEventIds, sportsOn])
  const ofKind = kind ? byKind?.get(kind) ?? null : null
  const kindCount = ofKind?.length ?? 0
  const anyKind = !!byKind && FILTERS.some((k) => byKind.get(k)!.length > 0)
  // It turns itself off when the last of them ends, and also when there turn out to be none on coming back to the
  // page: it is kept while the page is away, and the count going from nothing to nothing was no change to notice.
  // Not before the count is known, though: in this group's own list, and for sport with the games that are on, as
  // an event channel is only sport by one of them, and those answer last when the page has just started.
  const gamesIn = useSports((s) => s.updated > 0 || !!s.error)
  const gamesAsked = useSettings((s) => s.sportsScores && s.sportsLeagues.length > 0)
  const kindKnown = !!ofKind && !!activeKey && loaded.key === activeKey
    && (kind !== 'sports' || !sportsOn || (kindsOn?.of === progGame && (gamesIn || !gamesAsked)))
  useEffect(() => {
    if (kind && kindKnown && kindCount === 0) {
      setKind('')
      toast(`No ${kindName(kind).toLowerCase()} on in this group anymore`)
    }
  }, [kindCount, kindKnown]) // eslint-disable-line react-hooks/exhaustive-deps
  const channels = useMemo(() => ofKind ?? allChannels, [allChannels, ofKind])
  const schedVersion = useDataVersion('schedules')
  const [marks] = useAsync(() => scheduleIndex(), [schedVersion], new Map<string, Set<string>>())
  const favIds = useMemo(() => activeKey === 'fav' && !kind ? channels.map((c) => c.id) : null, [
    activeKey, kind, channels,
  ])
  // (what plays from this list remembers the group it is: "Now playing" comes back to it)
  useEffect(() => { if (loaded.key) listIs(channels, loaded.key) }, [channels, loaded.key])
  // "Now playing": switch to the playing channel's group and focus it
  const reveal = useStore(liveReveal, (s) => s)
  const pendingReveal = useRef<{
    id: string, group: string | null, time: number | null
  } | null>(null)
  useEffect(() => {
    if (reveal.n === revealConsumed || !reveal.channelId) return
    revealConsumed = reveal.n
    pendingReveal.current = {
      id: reveal.channelId, group: reveal.groupKey, time: reveal.time,
    }
    setKind('')
    if (reveal.groupKey) setGroupKey(reveal.groupKey)
  }, [reveal.n]) // eslint-disable-line react-hooks/exhaustive-deps
  const [listScrollTo, setListScrollTo] = useState<{ id: string, n: number } | null>(null)
  useEffect(() => {
    const want = pendingReveal.current
    if (!want || !groups.length) return
    if (want.group && !groups.some((g) => g.key === want.group)) {
      // Its own group isn't in the list (hidden, say)
      selectGroup('all')
      pendingReveal.current = { ...want, group: 'all' }
      return
    }
    // Not before its group is there: the list on screen may have the channel too (All channels, Favourites), but
    // it is about to be replaced, and the place in it lost
    if ((want.group && loaded.key !== want.group) || channels !== allChannels) return
    pendingReveal.current = null
    const row = rowIdFor(channels, want.id, streamsOf(playerStore.get()))
    const idx = channels.findIndex((c) => c.id === row)
    if (idx < 0) {
      // In the right group but not listed: hidden, or filtered out (e.g. "hide channels without a guide")
      toast("That channel isn't shown in this list (it may be hidden or filtered out).")
      return
    }
    const rowId = channels[idx].id
    // Two frames: let the guide lay out the (possibly new) group first
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (mode === 'guide') {
        // (the focus first: the guide puts its highlight on something in sight when it comes)
        guideRef.current?.focus()
        guideRef.current?.showChannelNow(idx, want.time ?? undefined)
      } else {
        setListScrollTo({ id: rowId, n: Date.now() })
      }
    }))
  }, [channels, allChannels, loaded.key, groups, mode, reveal.n]) // eslint-disable-line react-hooks/exhaustive-deps

  // The row for the playing channel (a merged row may be playing one of its other versions)
  const playing = useMemo(() => rowIdFor(channels, playingChannelId, streams), [channels, playingChannelId, streams])
  // …and what is marked as playing, which may also be an earlier programme, or on another device
  const onNow = useChannelPlaying()
  const marked = useMemo(
    () => onNow && { ...onNow, id: rowIdFor(channels, onNow.id, streams)! },
    [channels, onNow, streams]
  )

  const onOpen = useCallback(
    (ch: Channel, block: Block | null) => openProgramme(ch, block, channels, favIds),
    [channels, favIds]
  )

  const selectGroup = (key: string) => {
    pendingReveal.current = null
    setGroupKey(key)
    localStorage.setItem('broadcastr.liveGroup', key)
    setGroupsOpen(false)
    // (the TV layout has its own idea of where to go next: see GroupPanel)
    if (!isCouch()) requestAnimationFrame(() => guideRef.current?.focus())
  }

  const play = useCallback((ch: Channel) => {
    // (up and down go through the list it was picked from now, though the channel isn't opened again)
    if (ch.id === playing && playerMode !== 'full') { withList(ch, channels); player.setMode('full'); return }
    player.play({ kind: 'live', channel: ch }, {
      lineup: channels,
      mode: hasItem && playerMode === 'full' ? 'full' : 'dock',
    })
  }, [channels, playing, playerMode, hasItem])

  // Back from full screen, after changing channel there: the guide is on the channel you were watching
  const wasFull = useRef(false)
  useEffect(() => {
    const full = hasItem && playerMode === 'full'
    if (wasFull.current && !full && hasItem && isCouch()) {
      const row = channels.findIndex((c) => c.id === playing)
      if (row >= 0) guideRef.current?.showChannelNow(row)
    }
    wasFull.current = full
  }, [playerMode, hasItem]) // eslint-disable-line react-hooks/exhaustive-deps

  // What the highlight is on, for the words above the guide. Holding a direction runs past twenty
  // channels a second, which nobody reads: then only the one it stops on counts, and the rest of the
  // page is left alone meanwhile.
  const settling = useRef<{ timer?: ReturnType<typeof setTimeout>, last: number }>({ last: 0 })
  useEffect(() => () => clearTimeout(settling.current.timer), [])
  const onSelect = useCallback((ch: Channel, block: Block | null) => {
    const s = settling.current
    const now = performance.now()
    const hurried = now - s.last < 160
    s.last = now
    clearTimeout(s.timer)
    // (a slow device moves the highlight first, and writes the words once that is on the screen)
    if (hurried || isLight()) s.timer = setTimeout(() => select(ch, block), 120)
    else select(ch, block)
  }, [])
  const onMenu = useCallback(
    (ch: Channel, b: Block, at: { x: number, y: number }) => openProgrammeMenu(ch, b, at, channels, favIds),
    [channels, favIds]
  )


  const groupName = groups.find((g) => g.key === activeKey)?.name ?? 'Live TV'

  return (
    <div className={'live-view' + (compact ? ' compact' : '')}>
      <GroupPanel
        title="Groups"
        groups={groups}
        selected={activeKey}
        onSelect={selectGroup}
        open={groupsOpen}
        onClose={() => setGroupsOpen(false)}
        sought={reveal.n}
        soughtKey={reveal.groupKey}
        loading={groupsComing && !groups.length}
        failed={!!groupsFailed}
      />
      <section className="live-main" data-nav-section="main">
        <div className={'hero' + (couch && !tvPlaying ? ' no-player' : '')}>
          {(!couch || tvPlaying) && <div className="hero-player">
            {/* live TV plays here; a movie or episode carries on in the bar along the bottom */}
            {playerMode === 'dock' || !hasItem ? <PlayerFrame variant="dock" />
              : playerMode === 'mini' ? (
                <div className="player-frame dock">
                  <div className="player-empty">
                    <Icon name="tv" size={44} />
                    <span>Pick a channel to watch here</span>
                  </div>
                </div>
              )
              : null}
          </div>}
          {/* Beside a picture, the words are about that picture. With nothing on the player
              (or a movie carrying on in the bar below), they preview the programme highlighted
              in the guide instead; `i` or Enter opens any programme's details either way. */}
          {!compact && (tvPlaying
            ? <PlayingInfo lineup={channels} favIds={favIds} />
            : <SelectedInfo lineup={channels} favIds={favIds} />)}
        </div>
        <div className="toolbar" data-nav-group="toolbar">
          <button
            title="Choose a channel group"
            className="btn ghost groups-toggle"
            onClick={() => setGroupsOpen(true)}
          >
            <Icon name="menu" size={18} />
            <span>{groupName}</span>
          </button>
          <h2 className="toolbar-title">
            {groupName} {!failed && <span className="muted">{channels.length.toLocaleString()}</span>}
          </h2>
          {couch && tvPlaying ? <Browsing playing={marked} /> : <span className="grow" />}
          {/* (favourites are a profile's own, so their order is set here and not in the IPTV Manager) */}
          {favIds && favIds.length > 1 && !couch && (
            <button
              className="btn ghost small" title="Put your favourites in order"
              onClick={() => openDialog({ kind: 'arrange', list: 'fav', name: 'Favourites' })}
            >
              <Icon name="sort" size={16} />
              {compact ? '' : 'Arrange'}
            </button>
          )}
          {/* (the TV layout only has it while there is something to pick, or while it is on: to turn it off) */}
          {(!couch || anyKind || kind) && (
            <label
              className={'jump kind-filter' + (kind ? ' on genre-' + kind : '')}
              title="Show only the channels of this group with one kind of programme on right now"
            >
              <Icon name="rows" size={18} />
              <select
                className="jump-select"
                value={kind}
                aria-label="Only channels with this kind of programme on now"
                onChange={(e) => {
                  setKind(e.target.value as Kind | '')
                  e.currentTarget.blur()
                  requestAnimationFrame(() => guideRef.current?.focus())
                }}
              >
                <option value="">On now: everything</option>
                {FILTERS.map((k) => {
                  const n = byKind?.get(k)?.length ?? 0
                  return (
                    <option key={k} value={k} disabled={!n && k !== kind}>
                      {kindName(k)}{n ? ` (${n})` : ''}
                    </option>
                  )
                })}
              </select>
            </label>
          )}
          {mode === 'guide' && (
            // On a phone the list hides behind a clock button (the styles do that), so the row keeps its room
            // for the group's name
            <label className="jump" title="Jump the guide to a time: now, tonight, tomorrow, later this week">
              <Icon name="clock" size={18} />
              <select
                className="jump-select"
                value=""
                aria-label="Jump to time"
                onChange={(e) => {
                  const to = e.target.value
                  if (to === 'now' || to === 'half') guideRef.current?.scrollToNow(to)
                  else if (Number(to)) guideRef.current?.scrollToTime(Number(to))
                  e.currentTarget.blur()
                  requestAnimationFrame(() => guideRef.current?.focus())
                }}
              >
                <option value="">Jump to…</option>
                <option value="now">Now</option>
                <option value="half">This half hour</option>
                {jumpTargets(Date.now()).map((j) => <option key={j.t} value={j.t}>{j.label}</option>)}
              </select>
            </label>
          )}
          <div className="seg" role="tablist" aria-label="How the channels are shown">
            <button
              role="tab"
              aria-selected={mode === 'guide'}
              title="Guide: channels down the side, time across the top"
              className={mode === 'guide' ? 'on' : ''}
              onClick={() => { setMode('guide'); localStorage.setItem('broadcastr.liveMode', 'guide') }}
              aria-label="Guide view"
            >
              <Icon name="guide" size={18} />
            </button>
            <button
              role="tab"
              aria-selected={mode === 'list'}
              title="List: each channel with what is on now and next"
              className={mode === 'list' ? 'on' : ''}
              onClick={() => { setMode('list'); localStorage.setItem('broadcastr.liveMode', 'list') }}
              aria-label="List view"
            >
              <Icon name="list" size={18} />
            </button>
          </div>
          <GuideOptions order={sort} onOrder={(order) => { setSort(order); setChannelOrder(order) }} />
        </div>
        <div className="live-body">
          {failed
            ? <Failed failed={failed} what={groups.length ? 'The channels of this group' : 'The channels'} />
            : coming
            ? <GuideSkeleton rowHeight={compact ? Math.min(rowHeight, 56) : rowHeight} />
            : mode === 'guide'
            ? (
              <Guide
                ref={guideRef}
                channels={channels}
                pxPerHour={compact ? Math.round(pxPerHour * 0.8) : pxPerHour}
                rowHeight={compact ? Math.min(rowHeight, 56) : rowHeight}
                  playing={marked}
                  onPlay={play}
                  onSelect={onSelect}
                  onOpen={onOpen}
                  onMenu={onMenu}
                  marks={marks}
                  listKey={`${loaded.key}|${sort}|${kind}`}
                  watching={watching}
                  fullSources={fullSources}
                  emptyText={kind ? `Nothing in this group has ${kindName(kind).toLowerCase()} on right now.`
                    : groups.length ? 'No channels in this group.'
                    : loadingChannels ? 'Your channels are being loaded. They appear here by themselves.'
                    : 'No channels yet. Add a source in Settings.'}
              />
            )
            : <ChannelList
                channels={channels} playing={marked} onPlay={play} onOpen={onOpen} scrollTo={listScrollTo}
              />}
        </div>
      </section>
    </div>
  )
}

/**
 * TV layout, while something plays beside the guide: the programme the highlight is on, on the
 * line above the guide. (The words beside the picture stay about the picture, and say it already when the
 * highlight is on what plays.)
 */
function Browsing ({ playing }: { playing: Playing | null }) {
  const sel = useStore(selectedStore, (s) => s.sel)
  const p = sel?.block?.p
  if (sel && playing?.id === sel.ch.id && (!sel.block || playsIn(playing, sel.block, Date.now()))) {
    return <span className="grow" />
  }
  return (
    <div className="browsing">
      {sel && <>
        <b>{p?.title ?? sel.ch.name}</b>
        {p && <span className="browsing-when">{fmtTime(p.start)} – {fmtTime(p.stop)}</span>}
        <span className="browsing-what">{p ? p.desc || sel.ch.name : 'No programme information'}</span>
      </>}
    </div>
  )
}

/**
 * Beside the docked player: what is on it. The channel and the programme being watched, which is
 * the one on now, an earlier one after rewinding, or the one picked from the channel's archive.
 */
function PlayingInfo ({ lineup, favIds }: { lineup: Channel[], favIds: string[] | null }) {
  const item = usePlayer((s) => s.item)
  const watched = usePlayer(rewoundTo)
  const behind = usePlayer((s) => s.live && s.timeshift && !s.atLive)
  const epgKey = usePlayer(playingGuide)
  const now = useNow(30_000)
  useEpgVersion()
  if (item?.kind !== 'live' && item?.kind !== 'catchup') return null
  const ch = item.kind === 'live' && epgKey !== item.channel.epgKey ? { ...item.channel, epgKey } : item.channel
  const p = item.kind === 'catchup' ? item.programme
    : epgKey ? findAt(epg.get(epgKey), watched || now)
    : undefined
  const tag = item.kind === 'catchup' ? 'Catch-up' : behind ? 'Rewound' : undefined
  return (
    <ProgrammeInfo
      sel={{ ch, block: p ? { start: p.start, stop: p.stop, p } : null }}
      lineup={lineup}
      favIds={favIds}
      tag={tag}
    />
  )
}

/** With nothing on the player: what the highlight is on */
function SelectedInfo ({ lineup, favIds }: { lineup: Channel[], favIds: string[] | null }) {
  return <ProgrammeInfo sel={useStore(selectedStore, (s) => s.sel)} lineup={lineup} favIds={favIds} />
}

function ProgrammeInfo ({ sel, lineup, favIds, tag }: {
  sel: { ch: Channel, block: Block | null } | null
  lineup: Channel[]
  favIds: string[] | null
  /** how it is being watched, when not simply live */
  tag?: string
}) {
  const now = useNow(30_000)
  if (!sel) {
    return (
      <div className="hero-info muted">
        Use the arrow keys, mouse or a controller to browse the guide. Type a channel number to jump to it.
      </div>
    )
  }
  return <ProgrammeAbout ch={sel.ch} block={sel.block} lineup={lineup} favIds={favIds} tag={tag} now={now} />
}

function ProgrammeAbout ({ ch, block, lineup, favIds, tag, now }: {
  ch: Channel, block: Block | null, lineup: Channel[], favIds: string[] | null, tag?: string, now: number
}) {
  const p = block?.p
  const live = block ? block.start <= now && block.stop > now : false
  // (a film or a show TMDB knows has its poster beside what the guide says of it)
  const about = useOnTv(p)
  return (
    <div className={'hero-info' + (about?.poster ? ' with-poster' : '')} data-nav-group="programme">
      <OnTvBackdrop about={about} />
      <OnTvPoster about={about} className="hero-poster" />
      <div className="hero-ch">
        <Logo src={ch.logo} name={ch.name} />
        <span>{ch.num !== undefined ? ch.num + ' · ' : ''}{ch.name}</span>
      </div>
      <h1 className="hero-title">{p?.title ?? 'No programme information'}</h1>
      {p && (
        <div className="hero-meta">
          {tag ? <span className="tag">{tag}</span> : live ? <span className="live-tag">LIVE</span> : null}
          {new Date(p.start).toLocaleDateString([], { weekday: 'short' })} {fmtTime(p.start)} – {fmtTime(p.stop)}
          {' · '}{Math.round((p.stop - p.start) / 60000)} min{p.sub ? ' · ' + p.sub : ''}{p.cat ? ' · ' + p.cat : ''}
          {' '}<GameBadge epgKey={ch.epgKey} start={p.start} />
        </div>
      )}
      <OnTvFacts about={about} />
      {(p?.desc || about?.overview) && <p className="hero-desc">{p?.desc || about?.overview}</p>}
      <OnTvPeople about={about} />
      <ProgrammeActions ch={ch} block={block} lineup={lineup} favIds={favIds} />
    </div>
  )
}

const ChannelList = memo(function ChannelList ({ channels, playing, onPlay, onOpen, scrollTo }: {
  channels: Channel[]
  playing: Playing | null
  onPlay: (c: Channel) => void
  /** What can be done with a channel: a right click, a finger held on it, or `i` */
  onOpen: (c: Channel, block: Block | null) => void
  scrollTo?: { id: string, n: number } | null
}) {
  const parent = useRef<HTMLDivElement>(null)
  const v = useVirtualizer({
    count: channels.length,
    getScrollElement: () => parent.current,
    estimateSize: () => 68,
    overscan: 10,
  })
  useEffect(() => {
    if (!scrollTo) return
    const i = channels.findIndex((c) => c.id === scrollTo.id)
    if (i >= 0) v.scrollToIndex(i, { align: 'center' })
  }, [scrollTo?.n]) // eslint-disable-line react-hooks/exhaustive-deps
  useEpgVersion()
  const now = useNow(30_000)
  const [flashId, setFlashId] = useState<string | null>(null)
  useEffect(() => {
    if (!scrollTo) return
    setFlashId(scrollTo.id)
    const t = setTimeout(() => setFlashId(null), 2200)
    return () => clearTimeout(t)
  }, [scrollTo?.n]) // eslint-disable-line react-hooks/exhaustive-deps
  const open = (id: string) => {
    const ch = channels.find((c) => c.id === id)
    if (!ch) return
    const p = findAt(ch.epgKey ? epg.get(ch.epgKey) : undefined, Date.now())
    onOpen(ch, p ? { start: p.start, stop: p.stop, p } : null)
  }
  const hold = useHold(open)
  return (
    <div className="ch-list" ref={parent} data-nav-group="channels" data-nav-default>
      <div style={{ height: v.getTotalSize(), position: 'relative' }}>
        {v.getVirtualItems().map((vi) => {
          const ch = channels[vi.index]
          const list = ch.epgKey ? epg.get(ch.epgKey) : undefined
          const cur = findAt(list, now)
          const next = findNext(list, now)
          const on = playing?.id === ch.id ? playing : null
          // (an earlier programme: the line below would otherwise name the wrong one)
          const earlier = on && !(cur && playsIn(on, cur, now)) ? findAt(list, on.at || now) : undefined
          return (
            <button
              key={ch.id}
              className={'ch-row' + (on ? ' playing' : '') + (ch.id === flashId ? ' flashed' : '')}
              data-nav
              data-nav-id={ch.id}
              style={{ transform: `translateY(${vi.start}px)`, height: vi.size }} onClick={() => onPlay(ch)}
              onKeyDown={(e) => {
                if (e.key !== 'i' && e.key !== 'ContextMenu') return
                e.preventDefault()
                e.stopPropagation()
                open(ch.id)
              }}
              {...hold(ch.id)}
            >
              <Logo src={ch.logo} name={ch.name} />
              <div className="ch-row-text">
                <div className="ch-row-name">
                  {on && <PlayingMark device={on.device} />}
                  {ch.num !== undefined && <span className="muted">{ch.num} </span>}
                  {ch.locked && <span className="lock-badge" title={LOCKED_TIP}><Icon name="lock" size={11} /></span>}
                  {ch.name}
                  {(ch.variants?.length ?? 0) > 1 && (
                    <span className="ver-pill" title={versionsTip(ch.variants!.map((v) => v.quality ?? v.name))}>
                      +
                      {ch.variants!.length - 1}
                    </span>
                  )}
                </div>
                <div className="ch-row-now">
                  {earlier && <b className="ch-row-on">{fmtTime(earlier.start)} {earlier.title}</b>}
                  {earlier && <span className="muted"> · On now: </span>}
                  {cur ? cur.title : <span className="muted">No information</span>}
                  {next && <span className="muted"> · Next: {fmtTime(next.start)} {next.title}</span>}
                </div>
                {cur && (
                  <div className="bar">
                    <div style={{ width: `${((now - cur.start) / (cur.stop - cur.start)) * 100}%` }} />
                  </div>
                )}
              </div>
            </button>
          )
        })}
      </div>
      {!channels.length && <div className="guide-empty">No channels.</div>}
    </div>
  )
})
