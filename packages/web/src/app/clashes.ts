// Recordings and the provider's streams: says so when there are more recordings at a time than the
// provider allows streams, offers what can be done about it, and puts the server's question to
// whoever is watching when a recording needs their stream. Who gives way is decided on the server
// (record/scheduler.ts).

import type { Channel, ClashWith, Programme, RecordingCheck, Schedule, SeriesRule } from '@broadcastr/core/types'
import { backend } from '../backend'
import { post } from '../backend/http'
import { askWhich, type Answer } from '../ui/Question'
import { offer } from '../ui/offer'
import { fmtTime, errMsg } from '@broadcastr/core/lib/util'
import { bump, toast } from './state'

type Showing = Pick<Programme, 'start' | 'stop' | 'title'> & { sub?: string }

/** `beside`: the title they are named next to (the same programme on two channels needs the channel too) */
const names = (list: ClashWith[], beside?: string) =>
  list.map((c) =>
    c.title === beside ? `${c.title} on ${c.channelName}` : c.title).join(list.length > 2 ? ', ' : ' and ')
const streams = (n: number) => `${n} stream${n === 1 ? '' : 's'} at a time`

/** "today at 11:00 PM", "Friday at 8:00 PM" */
export function whenAt (t: number) {
  const is = (other: number) => new Date(other).toDateString() === new Date(t).toDateString()
  const week = t - Date.now() < 6 * 86400_000
  const day = is(Date.now()) ? 'today' : is(Date.now() + 86400_000) ? 'tomorrow'
    : new Date(t).toLocaleDateString(
      [],
      week ? { weekday: 'long' } : { weekday: 'short', month: 'short', day: 'numeric' }
    )
  return `${day} at ${fmtTime(t)}`
}

const check = (channelId: string, p: Showing, now = false) =>
  post<RecordingCheck>('/api/schedules/check', {
    channelId,
    start: p.start,
    stop: p.stop,
    title: p.title,
    sub: p.sub,
    now,
  })

async function cancel (c: ClashWith) {
  // (a recording started by hand isn't on the schedule: it is stopped)
  if (c.id.startsWith('record:')) await backend.cancelSchedule(c.id, true)
  else await post(`/api/recordings/${encodeURIComponent(c.id)}/stop`)
}

async function recordLater (later: NonNullable<RecordingCheck['later']>) {
  const ch = await backend.channel(later.channelId)
  if (!ch) return
  await backend.toggleSchedule('record', ch, later, true)
  toast(`Will record ${later.title} ${whenAt(later.start)} on ${later.channelName}.`)
}

/** It clashes, but nothing is lost: whichever gets no stream is saved from catch-up afterwards */
export const covered = (s: Schedule) =>
  !!s.clash?.length && (!!s.catchup || s.clash.every((c) => c.catchup && c.start >= s.start))

/** In words, for the list of what's coming up */
export function clashText (s: Schedule) {
  const others = names(s.clash ?? [], s.title)
  if (s.catchup) {
    return `At the same time as ${others}. If this one gets no stream, it is saved from catch-up afterwards.`
  }
  if (covered(s)) return `At the same time as ${others}, saved from catch-up afterwards.`
  return `Clashes with ${others}: your provider doesn't allow enough streams for both.`
}

/**
 * What becomes of two recordings at once, or nothing when one of them would be lost altogether.
 * `whole`: nothing of either is lost. `catchup`: this one can be had from the provider's archive afterwards.
 * (Of two that start together,
 * the server makes the one that can't be had that way.)
 */
function bothHint (p: Showing, others: ClashWith[], catchup: boolean): { hint: string, whole?: boolean } | undefined {
  const before = others.filter((o) => o.start < p.start || (o.start === p.start && (catchup || !o.catchup)))
  const last = Math.max(...before.map((o) => o.stop))
  if (!before.length && others.every((o) => o.catchup)) {
    return { whole: true, hint: `This one is recorded, and ${names(others, p.title)} saved from catch-up afterwards.` }
  }
  if (before.length && catchup) {
    return {
      whole: true,
      hint: `${names(others, p.title)} ${others.length === 1 ? 'is' : 'are'} recorded, and this one is saved from catch-up afterwards.`,
    }
  }
  if (!before.length) return { hint: `This one is recorded, and ${names(others, p.title)} from when it ends.` }
  if (last >= p.stop) return undefined
  return { hint: `This one is recorded from ${fmtTime(last)}, when there is a stream for it.` }
}

/**
 * Sets a recording, unless it clashes with others: then the choice is the person's.
 * `booked`: it is on the schedule already, and this is to sort the clash out.
 */
async function settle (channelId: string, p: Showing, set: () => Promise<unknown>, booked?: Schedule) {
  const c = await check(channelId, p)
  if (!c.clashes.length) { if (!booked) await set(); return }
  const other = names(c.clashes, p.title)
  const mine = c.clashes.some((x) => x.title === p.title) ? 'this one' : p.title
  const answers: Answer<'later' | 'replace' | 'both' | 'drop'>[] = []
  const both = booked ? undefined : bothHint(p, c.clashes, c.catchup)
  const keepBoth = both && { value: 'both' as const, icon: 'plus' as const, label: 'Keep both', hint: both.hint }
  if (keepBoth && both.whole) answers.push(keepBoth)
  if (c.later) {
    answers.push({
      value: 'later',
      icon: 'clock',
      label: `Record it ${whenAt(c.later.start)} instead`,
      hint: `The same thing again, on ${c.later.channelName}. Nothing else is recorded then.`,
    })
  }
  answers.push({ value: 'replace', icon: 'record', label: `Record ${mine}`, hint: `${other} will not be recorded this time.` })
  if (keepBoth && !both.whole) answers.push(keepBoth)
  answers.push({
    value: 'drop',
    icon: 'close',
    label: c.clashes.length === 1 ? `Record ${other}` : 'Record the others',
    hint: `${mine === p.title ? p.title : 'This one'} will not be recorded this time.`,
  })
  const one = c.clashes[0]
  const choice = await askWhich({
    title: both?.whole ? 'Two recordings at the same time' : "These can't both be recorded",
    body: `Your provider allows ${streams(c.limit)}, and ${other} ${c.clashes.length === 1 ? `(${one.channelName}, ${fmtTime(one.start)}–${fmtTime(one.stop)}) is` : 'are'} set to record at the same time.`,
    answers,
  })
  if (choice === 'replace') for (const o of c.clashes) await cancel(o)
  if (booked && (choice === 'later' || choice === 'drop')) await backend.cancelSchedule(booked.id, true)
  if (choice === 'later') await recordLater(c.later!)
  if (!booked && (choice === 'replace' || choice === 'both')) await set()
}

/** Books a recording. Asks first if it can't be made alongside the others. */
export async function bookRecording (channelId: string, p: Showing, set: () => Promise<unknown>) {
  try { await settle(channelId, p, set) } catch (e) { toast(errMsg(e), 'error') }
}

/** Sorts out a clash from the list of what's coming up */
export async function fixClash (s: Schedule) {
  try { await settle(s.channelId, s, async () => undefined, s) } catch (e) { toast(errMsg(e), 'error') }
}

/** Before recording what is on now: whether that stops something. False: better not. */
export async function mayRecordNow (ch: Channel, p: Showing): Promise<boolean> {
  const c = await check(ch.id, { ...p, start: Date.now() }, true).catch(() => null)
  if (!c) return true
  const running = c.clashes.filter((x) => x.start <= Date.now())
  if (!running.length && !c.stops) return true
  const what = running.length ? names(running) : c.stops!
  const yes = await askWhich({
    title: `Record ${p.title} now?`,
    body: running.length
      ? `Your provider allows ${streams(c.limit)}, and ${what} is being recorded.`
      : `Your provider allows ${streams(c.limit)}, and ${what} is using it.`,
    answers: [
      { value: false, icon: 'close', label: 'Leave it', hint: `${what} carries on.` },
      {
        value: true,
        icon: 'record',
        label: `Record ${p.title}`,
        hint: running.length ? `${what} stops. What was recorded so far is kept.` : `${what} stops playing.`,
      },
    ],
  })
  if (yes) for (const o of running) await cancel(o)
  return !!yes
}

/** Saves a series rule, and says when some of its episodes clash. Returns the sentence for that, if any. */
export async function saveSeriesRule (r: Partial<SeriesRule>): Promise<string> {
  const rule = await post<SeriesRule>('/api/rules', r)
  bump(['rules', 'schedules'])
  const n = (await backend.schedules().catch(() => [])).filter((s) =>
    s.ruleId === rule.id && s.clash?.length && !covered(s)).length
  return n
    ? ` ${n === 1 ? 'One episode clashes' : `${n} episodes clash`} with another recording: see Recordings → Coming up.`
    : ''
}

/** From the server: a recording is about to need the stream somebody is watching */
export interface Takeover {
  scheduleId: string
  title: string
  channelName: string
  start: number
  /** When it begins if nobody answers (`goesAhead`) */
  at: number
  goesAhead: boolean
  /** If it gives way, it is saved from the provider's archive afterwards */
  catchup: boolean
  watching: { kind: 'live' | 'vod' | 'catchup', title: string, channelId?: string, itemId?: string, sourceId: string }
}

export async function onTakeover (t: Takeover) {
  const { playerStore } = await import('../player/state')
  const it = playerStore.get().item
  const w = t.watching
  // (the server tells every device of this person: only the one that is watching asks)
  const here = it?.kind === 'live' ? it.channel.id === w.channelId
    : it?.kind === 'movie' ? it.movie.id === w.itemId
      : it?.kind === 'episode' ? it.episode.id === w.itemId
        : it?.kind === 'catchup' && w.kind === 'catchup' && it.channel.sourceId === w.sourceId
  if (!here) return
  const what = w.kind === 'catchup' ? 'what you are watching' : w.title
  const record = await askWhich({
    title: `${t.title} is about to record`,
    body: `It starts at ${fmtTime(t.start)} on ${t.channelName} and needs the stream you are using for ${what}. ` +
      (t.goesAhead
        ? `Without an answer, the recording goes ahead at ${fmtTime(t.at)}.`
        : 'Without an answer, it waits until you stop watching.'),
    answers: [
      {
        value: true,
        icon: 'record',
        label: 'Record it',
        hint: `${w.kind === 'catchup' ? 'What you are watching' : w.title} stops when the recording begins.`,
      },
      {
        value: false,
        icon: 'play',
        label: 'Keep watching',
        hint: t.catchup ? `${t.title} is saved from catch-up afterwards.` : `${t.title} is not recorded this time.`,
      },
    ],
    first: t.goesAhead,
    until: t.goesAhead ? t.at : Date.now() + 120_000,
  })
  if (record === undefined) return
  try {
    const r = await post<{ later?: RecordingCheck['later'], catchup?: boolean }>(
      `/api/schedules/${encodeURIComponent(t.scheduleId)}/answer`,
      { record }
    )
    const { later } = r
    if (later) {
      offer(`${later.title} is on again ${whenAt(later.start)}.`, {
        label: 'Record it then',
        icon: 'record',
        run: () => { void recordLater(later).catch((e) => toast(errMsg(e), 'error')) },
      })
    } else if (!record) {
      toast(
        r.catchup ? `${t.title} will be saved from catch-up afterwards.` : `${t.title} will not be recorded this time.`
      )
    }
  } catch (e) { toast(errMsg(e), 'error') }
}
