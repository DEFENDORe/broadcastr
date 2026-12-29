// Recording the channel that is on: the server does it, from here on or from the beginning of the programme.

import type { Recording } from '@broadcastr/core/types'
import { toast, bump } from '../app/state'
import { post } from '../backend/http'
import { errMsg } from '@broadcastr/core/lib/util'
import { playerStore } from './state'
import type { PlayerController } from './controller'

const set = playerStore.set
const get = playerStore.get

export class RecordingNow {
  constructor (private readonly player: PlayerController) {}

  /** Recorded by the server from the channel's tuner (keeps going with this app closed) */
  async start (opts: { fromProgrammeStart?: boolean, minutes?: number } = {}) {
    const s = get()
    if (s.item?.kind !== 'live') { toast('Recording works on live channels.', 'error'); return }
    try {
      // (from what is on screen, if that is noticeably behind: also when it counts as live)
      const { ts } = this.player
      const from = ts && s.liveEdge - s.position > 8000 ? Math.round(ts.playheadTime) : undefined
      const r = await post<Recording & { until: number }>('/api/recordings/start', {
        channelId: s.item.channel.id,
        fromProgrammeStart: opts.fromProgrammeStart,
        minutes: opts.minutes,
        from: opts.fromProgrammeStart ? undefined : from,
      })
      set({ recording: { id: r.id, channelId: r.channelId, started: r.started, until: r.until, title: r.title } })
      bump(['recordings'])
      toast(`Recording on the server until ${new Date(r.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. It continues if you close the app.`)
    } catch (e) { toast('Could not start recording: ' + errMsg(e), 'error') }
  }

  async stop () {
    const r = get().recording
    if (!r) return
    set({ recording: null })
    try {
      await post(`/api/recordings/${r.id}/stop`)
    } catch (e) {
      toast('Could not stop the recording: ' + errMsg(e), 'error')
      bump(['recordings'])
      return
    }
    bump(['recordings'])
    toast('Recording saved. Find it under Recordings.')
  }
}
