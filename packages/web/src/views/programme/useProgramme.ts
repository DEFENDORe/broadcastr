// What can be done with a programme and its channel: watch, remind, record, favourite, hide, lock.
// The work behind the mouse's pop-up and card (ProgrammeCard.tsx), the buttons beside the player
// (ProgrammeActions.tsx) and the panel a controller gets (ProgrammeSheet.tsx).

import { askPin } from '../../ui/PinPrompt'
import type { Channel, SeriesRule } from '@broadcastr/core/types'
import type { Block } from '../../guide/blocks'
import { backend } from '../../backend'
import { player } from '../../player/controller'
import { versionIds } from '../../player/channelGuide'
import { showFull } from '../../player/fullscreen'
import { isCouch } from '../../input/couch'
import { playerStore, usePlayer, watching } from '../../player/state'
import { playsIn } from '../../player/whatPlays'
import { canCatchup } from '@broadcastr/core/lib/catchup'
import { toggleSchedule, scheduleState } from '../../app/scheduler'
import { toggleFavorite } from '../../data/queries'
import { useChannelPlaying } from '../../app/playing'
import { appStore, toast, bump } from '../../app/state'
import { mayRecordNow, saveSeriesRule } from '../../app/clashes'
import { post, ApiError } from '../../backend/http'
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
  const recordingHere = usePlayer((s) => s.recording?.channelId === ch.id)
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
  /** …here: there is a picture to go to, and starting it again would only interrupt it */
  const here = p ? !!onNow && !onNow.device : playing
  /** It is on now, and watched from behind: rewound, or from the archive */
  const behind = here && live && !!onNow?.at
  /** It plays here from the archive: no need to offer that */
  const fromArchive = here && onNow?.kind === 'catchup'

  const watch = () => {
    // (the channel is open already, so it isn't opened again)
    if (!playing) player.play({ kind: 'live', channel: ch }, { lineup, ...(isCouch() ? { mode: 'full' } : {}) })
    else if (playerStore.get().atLive) showFull()
    else player.goLive()
    onDone?.()
  }
  const showPicture = () => {
    onDone?.()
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
  const recordSeries = async () => {
    if (!p) return
    try {
      const clash = await saveSeriesRule({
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
    toast(state.hidden ? 'Channel shown again' : `${ch.name} hidden. Undo in Settings → Guide Manager.`)
  }
  return {
    p, now, live, past, archive, state, playing, onNow, here, behind, fromArchive, recordingHere, watch, showPicture,
    fromStart, recordNow, recordSeries, remind, record, favourite, hide,
  }
}

/** The rule that records every new episode of this on this channel, if there is one */
export const ruleFor = (rules: SeriesRule[], ch: Channel, title: string) =>
  rules.find((r) => r.enabled && r.channelId === ch.id && r.title.trim().toLowerCase() === title.trim().toLowerCase())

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

/** Locks a channel or a category behind the parental PIN, or takes the lock off (admins) */
export async function toggleLock ({ kind, id, name, locked }: {
  kind: 'channel' | 'group'
  id: string
  name: string
  locked: boolean
}) {
  if (!appStore.get().server?.parentalPin) {
    toast('Set a parental PIN first: Settings → Parental controls.', 'error')
    return
  }
  const send = (pin?: string) => post('/api/parental/lock', { kind, id, locked: !locked, pin })
  try {
    try { await send() } catch (e) {
      if (!(e instanceof ApiError && e.code === 'pin_required')) throw e
      if (!await askPin(`Unlock ${name}`, (pin) => send(pin), 'Enter the parental PIN to remove the lock.')) return
    }
    bump(['channels', 'groups', 'movies', 'series', 'parental'])
    toast(
      locked
        ? `${name} is no longer locked.`
        : `${name} is locked. It asks for the parental PIN before playing, and isn't offered to other apps.`
    )
  } catch (e) { toast(errMsg(e), 'error') }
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
