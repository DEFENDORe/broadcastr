// Reminders and recordings of games: from when to when, and which are set.

import { useEffect, useState } from 'react'
import type { Game } from '@broadcastr/core/sports/espn'
import type { WatchOption } from '@broadcastr/core/sports/match'
import { HOUR } from '@broadcastr/core/lib/util'
import { scheduleIndex, toggleSchedule } from '../../app/scheduler'
import { useApp } from '../../app/state'

/** When a stream shows the game: its guide's programme, else the game's start and time for it to run long */
function slotOf (o: WatchOption, g: Game, kind: 'remind' | 'record', title: string) {
  const long = (kind === 'record' ? (g.fights ? 6.5 : 3.5) : 3) * HOUR
  return { start: o.programme?.start ?? g.start, stop: o.programme?.stop ?? g.start + long, title }
}

/** (on a stream that has one already, it is taken off) */
export const book = (kind: 'remind' | 'record', o: WatchOption, g: Game, title: string) =>
  void toggleSchedule(kind, o.channel, slotOf(o, g, kind, title))

/** Which of a game's streams have a reminder or a recording set (by channel id) */
export function useBooked (g: Game, opts: WatchOption[]) {
  const version = useApp((s) => s.versions.schedules)
  const [booked, setBooked] = useState({ remind: new Set<string>(), record: new Set<string>() })
  useEffect(() => {
    let here = true
    scheduleIndex().then((index) => {
      if (!here) return
      const remind = new Set<string>(), record = new Set<string>()
      for (const o of opts) {
        const kinds = index.get(`${o.channel.id}|${o.programme?.start ?? g.start}`)
        if (kinds?.has('remind')) remind.add(o.channel.id)
        if (kinds?.has('record')) record.add(o.channel.id)
      }
      setBooked({ remind, record })
    }, () => undefined)
    return () => { here = false }
  }, [g.start, opts, version])
  return booked
}
