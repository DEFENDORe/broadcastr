// What can be done with a programme and its channel, as a card: what it is at the top, then a line for each thing
// to do. The guide's pop-up is the short one (ProgrammeMenu.tsx); "More…" opens it out into the whole card
// (ProgrammeDialog.tsx), which has the full description and what can be done with the channel. A controller gets
// a panel of its own (ProgrammeSheet.tsx).

import { useLayoutEffect, useRef, useState } from 'react'
import type { Channel } from '@broadcastr/core/types'
import { errMsg } from '@broadcastr/core/lib/util'
import { openDialog, openTitle } from '../../app/nav'
import { versionIds } from '../../player/channelGuide'
import { toast, useApp, useIsAdmin } from '../../app/state'
import type { Block } from '../../guide/blocks'
import { Icon } from '../../ui/Icon'
import { Logo } from '../../ui/Logo'
import { PlayingTag } from '../../ui/PlayingMark'
import { GameBadge } from './ProgrammeActions'
import { detailsName, ProgrammeDetails, useGameOf } from './Details'
import {
  OnTvCast, OnTvCastWaiting, OnTvFacts, OnTvFactsWaiting, OnTvPoster, OnTvPosterWaiting, useOnTvKnown,
} from './OnTv'
import { programmeStore } from './store'
import { lockTip, moveFavourite, useLock, useProgramme, useSeriesRule, whenIs } from './useProgramme'

/** Between the card and the edge of the screen */
const EDGE = 8

/**
 * Where a card goes that floats over the page: `fit` says, given its size. Asked again whenever the card or the
 * window changes size. Undefined until it is known.
 */
export function usePlace (fit: ((width: number, height: number) => { left: number, top: number }) | null) {
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef(fit)
  latest.current = fit
  const [place, setPlace] = useState<{ left: number, top: number }>()
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const put = () => {
      const want = latest.current?.(el.offsetWidth, el.offsetHeight)
      if (!want) return
      const left = Math.max(EDGE, Math.min(want.left, window.innerWidth - el.offsetWidth - EDGE))
      const top = Math.max(EDGE, Math.min(want.top, window.innerHeight - el.offsetHeight - EDGE))
      setPlace((p) => (p?.left === left && p.top === top ? p : { left, top }))
    }
    put()
    const sizes = new ResizeObserver(put)
    sizes.observe(el)
    window.addEventListener('resize', put)
    return () => { sizes.disconnect(); window.removeEventListener('resize', put) }
  }, [])
  return { ref, place }
}

/** One thing to do. `on`: it is set, and choosing it undoes it. */
function Item ({ icon, name, tip, on, run }: {
  icon: string
  name: string
  tip?: string
  on?: boolean
  run: () => void
}) {
  return (
    <button role="menuitem" data-nav className={on ? 'on' : ''} title={tip} onClick={run}>
      <Icon name={icon} size={16} filled={icon === 'star' && on} />
      <span className="grow">{name}</span>
    </button>
  )
}

export function ProgrammeCard ({ ch, block, lineup, favIds, onMore, onDone }: {
  ch: Channel
  block: Block | null
  lineup: Channel[]
  favIds: string[] | null
  /** The short card, with "More…", which does this. Without it: the whole card. */
  onMore?: () => void
  onDone: () => void
}) {
  const a = useProgramme({ ch, block, lineup })
  const { p, live, past, archive, state, here, behind } = a
  const series = useSeriesRule(ch, p?.title)
  const isAdmin = useIsAdmin()
  const pinSet = useApp((s) => !!s.server?.parentalPin)
  const [locked, toggleLock] = useLock(ch)
  const whole = !onMore
  const go = async (fn: () => unknown) => { try { await fn() } catch (e) { toast(errMsg(e), 'error') } }
  /** Chosen: the card goes, and it is done */
  const act = (fn: () => unknown) => () => { onDone(); void go(fn) }
  const through = live && block ? Math.min(100, (a.now - block.start) / (block.stop - block.start) * 100) : null
  const place = favIds ? favIds.indexOf(ch.id) : -1
  // (the whole card has what TMDB knows of a film or a show; the short one is a menu, and stays one)
  const known = useOnTvKnown(whole ? p : null, true)
  const about = known ?? null
  /** TMDB is being asked: its room is kept meanwhile */
  const asking = known === undefined
  const game = useGameOf(ch.epgKey, p?.start)
  const more = p ? detailsName(game, about) : null
  const [details, setDetails] = useState(false)

  return (
    <>
      <header className={'pmenu-head' + (about?.poster || asking ? ' with-poster' : '')}>
        {asking
          ? <OnTvPosterWaiting className="pmenu-poster" />
          : <OnTvPoster about={about} className="pmenu-poster" />}
        <div className="pmenu-ch">
          <Logo src={ch.logo} name={ch.name} />
          <span>{ch.num !== undefined ? ch.num + ' · ' : ''}{ch.name}</span>
          <button className="ib pmenu-close" onClick={onDone} aria-label="Close" title="Close">
            <Icon name="close" size={16} />
          </button>
        </div>
        <h2 className="pmenu-title">{p?.title ?? 'No programme information'}</h2>
        {block && p && (
          <div className="pmenu-when">
            {live && <span className="live-tag">LIVE</span>}
            {a.onNow && <PlayingTag device={a.onNow.device} />}
            {[whenIs(block, a.now), p.sub, whole && p.cat].filter(Boolean).join(' · ')}
          </div>
        )}
        {through !== null && p && <div className="pmenu-bar"><div style={{ width: through + '%' }} /></div>}
        {whole && <GameBadge epgKey={ch.epgKey} start={p?.start} />}
        {asking ? <OnTvFactsWaiting /> : <OnTvFacts about={about} />}
        {(p?.desc || about?.overview) && <p className="pmenu-desc">{p?.desc || about?.overview}</p>}
        {asking ? <OnTvCastWaiting /> : <OnTvCast about={about} />}
      </header>
      <div className="pmenu-items" role="menu">
        {more && (
          <Item
            icon={game ? 'trophy' : 'info'}
            name={more + '…'}
            tip={game ? 'The score, and the game’s and the players’ numbers' : 'Who is in it, and what TMDB knows of it'}
            run={() => setDetails(true)}
          />
        )}
        {about?.here && (
          <Item
            icon="library"
            name={about.kind === 'movie' ? 'In your movies' : 'In your series'}
            tip={`${about.title} is among your ${about.kind === 'movie' ? 'movies' : 'series'}: open its page`}
            run={() => { onDone(); openTitle(about.kind, about.here!) }}
          />
        )}
        {here && (
          <Item icon="fullscreen" name="Full screen" tip="Show the picture full screen (F)" run={act(a.showPicture)} />
        )}
        {(live || !p) && (!here || behind) && (
          <Item
            icon={behind || a.playing ? 'live' : 'play'}
            name={behind || a.playing ? 'Go live' : 'Watch'}
            tip={behind || a.playing ? 'Skip ahead to what is on right now' : `Play ${ch.name} now`}
            run={act(a.watch)}
          />
        )}
        {live && archive && !a.fromArchive && (
          <Item
            icon="catchup"
            name="Watch from the start"
            tip="Play this programme from its beginning, from your provider's archive (catch-up)"
            run={act(a.fromStart)}
          />
        )}
        {live && p && a.recordingHere && (
          <Item
            icon="record"
            name="Recording now"
            on
            tip="The server is recording this. Go to Recordings to stop it, or to record for longer."
            run={() => { if (onMore) onDone(); a.showRecording() }}
          />
        )}
        {live && p && !a.recordingHere && (
          <Item
            icon="record"
            name="Record"
            tip="Record this programme until it ends. The server does it, so it carries on if you change channel or close the app. Find it under Recordings."
            run={act(a.recordNow)}
          />
        )}
        {past && archive && !a.fromArchive && (
          <Item
            icon="play"
            name="Watch (catch-up)"
            tip="This has already been shown. Play it from your provider's archive."
            run={act(a.fromStart)}
          />
        )}
        {past && archive && (
          <Item
            icon="record"
            name={state.record ? 'Cancel recording' : 'Record (catch-up)'}
            on={state.record}
            tip="Save this from your provider's archive with your recordings. The server does it when nobody needs the stream."
            run={act(a.record)}
          />
        )}
        {!live && !past && p && (
          <>
            <Item
              icon="bell"
              name={state.remind ? 'Cancel reminder' : 'Remind me'}
              on={state.remind}
              tip="Tell me when this programme is about to start"
              run={act(a.remind)}
            />
            <Item
              icon="record"
              name={state.record ? 'Cancel recording' : 'Record'}
              on={state.record}
              tip="Record it when it airs. The server does it by itself: the app does not need to be open."
              run={act(a.record)}
            />
          </>
        )}
        {!past && p && (
          <Item
            icon="series"
            name={series.rule ? 'Stop recording the series' : 'Record every new episode'}
            on={!!series.rule}
            tip={series.rule
              ? 'Every new episode is recorded. Stop that: recordings already made are kept.'
              : 'Record every new episode of this programme on this channel from now on. Change or stop it under Recordings → Series.'}
            run={act(series.rule ? series.stop : a.recordSeries)}
          />
        )}
        {!live && p && (
          <Item
            icon="live"
            name={`Watch ${ch.name} now`}
            tip="Leave this programme and watch what is on this channel right now"
            run={act(a.watch)}
          />
        )}
        <div className="pmenu-sep" />
        {onMore && (
          <Item
            icon="info"
            name="More…"
            tip="The full description, and channel actions: favourite, guide match, hide, lock"
            run={onMore}
          />
        )}
        {whole && (
          <Item
            icon="star"
            name={state.fav ? 'Remove channel from Favourites' : 'Add channel to Favourites'}
            on={state.fav}
            tip="Your Favourites group is at the top of the channel groups"
            run={() => void go(a.favourite)}
          />
        )}
        {whole && (
          <Item
            icon="clock"
            name="Record by time…"
            tip="Record this channel from one time to another, whatever is on"
            run={() => openDialog({ kind: 'byTime', channel: ch })}
          />
        )}
        {whole && place > 0 && (
          <Item icon="up" name="Move up in Favourites" run={() => void go(() => moveFavourite(favIds!, ch.id, -1))} />
        )}
        {whole && place >= 0 && place < favIds!.length - 1 && (
          <Item
            icon="down"
            name="Move down in Favourites"
            run={() => void go(() => moveFavourite(favIds!, ch.id, 1))}
          />
        )}
        {whole && isAdmin && (
          <Item
            icon="folder"
            name="Groups…"
            tip="Put this channel in a custom group, or take it out: for everybody"
            run={() => openDialog({ kind: 'putInGroups', of: 'live', ids: versionIds(ch), name: ch.name })}
          />
        )}
        {whole && isAdmin && (
          <Item
            icon="link"
            name="Guide match…"
            tip="Choose which guide channel this channel's programmes come from, when the automatic match is wrong or missing"
            run={() => { programmeStore.set({ ch, block, lineup, favIds }); openDialog({ kind: 'guideMatch' }) }}
          />
        )}
        {whole && isAdmin && (
          <Item
            icon={locked ? 'lock' : 'unlock'}
            name={locked ? 'Unlock channel' : 'Lock channel'}
            on={locked}
            tip={lockTip(locked, pinSet)}
            run={act(toggleLock)}
          />
        )}
        {whole && isAdmin && (
          <Item
            icon="hide"
            name={state.hidden ? 'Show channel again' : 'Hide channel'}
            on={state.hidden}
            tip={state.hidden ? 'Show this channel in the guide and lists again'
              : 'Take this channel out of the guide and channel lists, for everybody. Bring it back in Settings → IPTV Manager.'}
            run={act(a.hide)}
          />
        )}
      </div>
      {details && p && (
        <ProgrammeDetails epgKey={ch.epgKey} p={p} about={about} onClose={() => setDetails(false)} />
      )}
    </>
  )
}
