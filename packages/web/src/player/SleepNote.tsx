// What the sleep timer shows: the note in the last minute, and the dark screen once it has stopped.

import { useStore } from '../lib/store'
import { fmtTime } from '@broadcastr/core/lib/util'
import { padMode } from '../input/mode'
import { Icon } from '../ui/Icon'
import { sleepStore } from './sleep'

export function SleepNote () {
  const soon = useStore(sleepStore, (s) => s.soon)
  if (soon === null) return null
  return (
    <div className="sleep-note" role="status">
      <Icon name="moon" size={20} />
      <span>
        <b>Going to sleep in {soon} s</b>
        <small>{padMode() ? 'Press any button' : 'Press a key or tap'} for 15 more minutes</small>
      </span>
    </div>
  )
}

export function Asleep () {
  const asleep = useStore(sleepStore, (s) => s.asleep)
  if (!asleep) return null
  return (
    <div className="asleep" role="status">
      <div>
        <Icon name="moon" size={34} />
        <p>Good night. {asleep.title} stopped at {fmtTime(asleep.at)}.</p>
        <small>Press any button to come back.</small>
      </div>
    </div>
  )
}
