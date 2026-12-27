// Reminders from the server ("starting now on …"): a note with Watch on it, which also
// lies over a full-screen video. Not the browser's own notification: that is outside the app, and is not seen there.

import { offer } from '../ui/offer'
import { onReminder } from '../backend/events'
import { backend } from '../backend'
import { player } from '../player/controller'

export function installReminders () {
  onReminder((r) => {
    const watch = async () => {
      const ch = await backend.channel(r.channelId)
      if (ch) void player.play({ kind: 'live', channel: ch }, { mode: 'full' })
    }
    offer(`Starting now on ${r.channelName}: ${r.title}`, { label: 'Watch', icon: 'play', run: () => { void watch() } })
  })
}
