// What can be done with a programme and its channel: watch, remind, record, favourite, hide, lock.
// The work behind the mouse's pop-up and card (ProgrammeCard.tsx), the buttons beside the player
// (ProgrammeActions.tsx) and the panel a controller gets (ProgrammeSheet.tsx).

import { ask } from '../../ui/ask'
import { offer } from '../../ui/offer'
import { askPin } from '../../ui/PinPrompt'
import type { Channel, Recording, SeriesRule } from '@broadcastr/core/types'
import type { Block } from '../../guide/blocks'
import { backend } from '../../backend'
import { player } from '../../player/controller'
import { versionIds } from '../../player/channelGuide'
import { showFull } from '../../player/fullscreen'
import { withList } from '../../player/listGroup'
import { isCouch } from '../../input/couch'
import { enterPage } from '../../input/spatial'
import { playerStore, usePlayer, watching } from '../../player/state'
import { playsIn } from '../../player/whatPlays'
import { canCatchup } from '@broadcastr/core/lib/catchup'
import { beingRecorded, toggleSchedule, scheduleState } from '../../app/scheduler'
import { closeDialog, navigate, openSettings, recordingsTab } from '../../app/nav'
import { toggleFavorite } from '../../data/queries'
import { useChannelPlaying } from '../../app/playing'
import { appStore, toast, bump } from '../../app/state'
import { mayRecordNow, saveSeriesRule } from '../../app/clashes'
import { del, get, post, ApiError } from '../../backend/http'
import { useState } from 'react'
import { useAsync, useDataVersion, useNow } from '../../lib/hooks'
import { fmtTime, errMsg } from '@broadcastr/core/lib/util'
import { programmeStore } from './store'

/** A programme on a channel: what state it is in, and everything that can be done with it */
export function useProgramme ({ ch, block, lineup, onDone }: {
  ch: Channel
  block: Block | null
  lineup: Channel[]
  onDone?: () => void
}) {
  const now = useNow(30_000)
  const schedVersion = useDataVersion('schedules', 'favorites', 'chanPrefs')
  const playing = usePlayer((s) => {
    const on = watching(s)
    return on?.kind === 'live' && versionIds(ch).includes(on.channel.id)
  })
  const p = block?.p
  const start = block?.start ?? now
  const stop = block?.stop ?? now
  const live = start <= now && stop > now
  const past = stop <= now
  const archive = !!p && canCatchup(ch, start, now)
  const [state] = useAsync(async () => ({
    fav: await backend.isFavorite(ch.id),
    ...(p ? await scheduleState(ch.id, p.start) : { remind: false, record: false }),
    hidden: !!(await backend.chanPrefs()).get(ch.id)?.hidden,
  }), [ch.id, p?.start, schedVersion], { fav: false, remind: false, record: false, hidden: false })
  // This very programme is the one being watched, here or on the device being driven
  const marked = useChannelPlaying()
  const onNow = p && marked && versionIds(ch).includes(marked.id) && playsIn(marked, p, now) ? marked : null
  // Being recorded, by the server: from another device, by a rule or from here, it is all the same. (What is still
  // recorded of the programme before, for its extra minutes, isn't this one.)
  const recVersion = useDataVersion('recordings')
  const [making] = useAsync(beingRecorded, [recVersion], [] as Recording[])
  const recordingHere = making.some((r) =>
    r.channelId === ch.id && (!p || r.programmeStart === undefined || r.programmeStart === p.start))
  /** …here: there is a picture to go to, and starting it again would only interrupt it */
  const here = p ? !!onNow && !onNow.device : playing
  /** It is on now, and watched from behind: rewound, or from the archive */
  const behind = here && live && !!onNow?.at
  /** It plays here from the archive: no need to offer that */
  const fromArchive = here && onNow?.kind === 'catchup'

  const watch = () => {
    // (the channel is open already, so it isn't opened again)
    if (!playing) player.play({ kind: 'live', channel: ch }, { lineup, ...(isCouch() ? { mode: 'full' } : {}) })
    else if (playerStore.get().atLive) { withList(ch, lineup); showFull() }
    else player.goLive()
    onDone?.()
  }
  const showPicture = () => {
    onDone?.()
    withList(ch, lineup)
    showFull()
  }
  const fromStart = () => {
    if (!p) return
    player.play({ kind: 'catchup', channel: ch, programme: p, from: p.start }, { lineup, mode: 'dock' })
    onDone?.()
  }
  const recordNow = async () => {
    if (!p) return
    try {
      if (!playing) {
        if (!await mayRecordNow(ch, p)) return
        // The server records it from its own tuner: nothing has to play here
        const r = await post<{ until: number }>('/api/recordings/start', { channelId: ch.id, fromProgrammeStart: true })
        bump(['recordings'])
        toast(`Recording ${p.title} on the server until ${fmtTime(r.until)}`)
      } else await player.startRecording({ fromProgrammeStart: true })
    } catch (e) { toast('Could not record: ' + errMsg(e), 'error') }
  }
  /** To where it can be stopped, or made longer (going there closes a dialog by itself) */
  const showRecording = () => {
    recordingsTab.set('recorded')
    navigate('recordings')
    // (or the highlight, whose place has gone, ended up in the side menu)
    if (isCouch()) enterPage()
  }
  const recordSeries = async () => {
    if (!p) return
    try {
      // (one that is turned off is turned on again, with what was chosen for it)
      const off = (await get<SeriesRule[]>('/api/rules')).find((r) => !r.enabled && isRuleFor(r, ch, p.title)
        && r.userId === appStore.get().user?.id)
      const clash = await saveSeriesRule(off ? { ...off, enabled: true } : {
        title: p.title,
        channelId: ch.id,
        channelName: ch.name,
        newOnly: true,
        keep: 0,
        padBefore: 2,
        padAfter: 5,
      })
      toast(`Recording new episodes of ${p.title} on ${ch.name}.${clash || ' Manage it under Recordings → Series.'}`)
    } catch (e) { toast(errMsg(e), 'error') }
  }
  const remind = () => p && toggleSchedule('remind', ch, p)
  const record = () => p && toggleSchedule('record', ch, { ...p, sub: p.sub ?? p.ep })
  const favourite = () => toggleFavorite(ch.id, 'live')
  const hide = async () => {
    // (with its other versions: they are one row, and the next of them would take its place)
    await backend.setChannels(versionIds(ch), { hidden: !state.hidden })
    toast(state.hidden ? 'Channel shown again' : `${ch.name} hidden. Undo in Settings → IPTV Manager.`)
  }
  return {
    p, now, live, past, archive, state, playing, onNow, here, behind, fromArchive, recordingHere, watch, showPicture,
    fromStart, recordNow, showRecording, recordSeries, remind, record, favourite, hide,
  }
}

const isRuleFor = (r: SeriesRule, ch: Channel, title: string) =>
  r.channelId === ch.id && r.title.trim().toLowerCase() === title.trim().toLowerCase()

/** The rule that records every new episode of this on this channel, if there is one, and how to do without it */
export function useSeriesRule (ch: Channel, title: string | undefined) {
  const version = useDataVersion('rules')
  const [rules] = useAsync(() => get<SeriesRule[]>('/api/rules'), [version], [] as SeriesRule[])
  const rule = title === undefined ? undefined : rules.find((r) => r.enabled && isRuleFor(r, ch, title))
  const stop = async () => {
    if (!rule) return
    if (!await ask(`Stop recording "${title}"? Recordings already made are kept.`, 'Stop recording it')) return
    await del(`/api/rules/${rule.id}`)
    bump(['rules', 'schedules'])
  }
  return { rule, stop }
}

/** Moves a channel one place in Favourites */
export async function moveFavourite (favIds: string[], id: string, by: -1 | 1) {
  await backend.moveInOrder(favIds, id, by)
  // (what is open was opened with the order as it was: the next press goes on from the new one)
  const next = favIds.filter((x) => x !== id)
  next.splice(favIds.indexOf(id) + by, 0, id)
  programmeStore.set({ favIds: next })
}

/** What locking a channel does, or what its lock does */
export const lockTip = (locked: boolean, pinSet: boolean) => locked
  ? 'Locked: this channel asks for the parental PIN before playing, and other apps are not offered it. Click to remove the lock (needs the PIN).'
  : `Lock this channel: it asks for the parental PIN before playing, and other apps are not offered it.${pinSet ? '' : ' Set a PIN first, in Settings → Parental controls.'}`

/**
 * A channel's lock, for what is open about it: the channel it was opened with stays as it was, so what was done since
 * is kept here. (It said "Lock" for one just locked, and pressed again it locked it once more.)
 */
export function useLock (ch: Channel) {
  const [done, setDone] = useState<{ id: string, was: boolean, locked: boolean } | null>(null)
  // (the list has the news by now, or it is another channel: that counts)
  const locked = done && done.id === ch.id && done.was === !!ch.locked ? done.locked : !!ch.locked
  const toggle = async () => {
    if (await toggleLock({ kind: 'channel', id: ch.id, name: ch.name, locked })) {
      setDone({ id: ch.id, was: !!ch.locked, locked: !locked })
    }
  }
  return [locked, toggle] as const
}

/** Locks a channel or a category behind the parental PIN, or takes the lock off (admins). True: it was done. */
async function toggleLock ({ kind, id, name, locked }: {
  kind: 'channel' | 'group'
  id: string
  name: string
  locked: boolean
}): Promise<boolean> {
  if (!appStore.get().server?.parentalPin) {
    offer('A lock needs a parental PIN first.', {
      label: 'Set a PIN', icon: 'lock', run: () => { closeDialog(); openSettings('parental') },
    })
    return false
  }
  const send = (pin?: string) => post('/api/parental/lock', { kind, id, locked: !locked, pin })
  try {
    try { await send() } catch (e) {
      if (!(e instanceof ApiError && e.code === 'pin_required')) throw e
      if (!await askPin(`Unlock ${name}`, (pin) => send(pin), 'Enter the parental PIN to remove the lock.')) {
        return false
      }
    }
    bump(['channels', 'groups', 'movies', 'series', 'parental'])
    toast(
      locked
        ? `${name} is no longer locked.`
        : `${name} is locked. It asks for the parental PIN before playing, and isn't offered to other apps.`
    )
    return true
  } catch (e) { toast(errMsg(e), 'error'); return false }
}

/** "Today · 5:00 PM–5:30 PM" */
export function whenIs (block: Block, now: number) {
  const day = new Date(block.start)
  const is = (t: number) => new Date(t).toDateString() === day.toDateString()
  const name = is(now) ? 'Today'
    : is(now + 86400_000) ? 'Tomorrow'
    : day.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })
  return `${name} · ${fmtTime(block.start)}–${fmtTime(block.stop)}`
}
