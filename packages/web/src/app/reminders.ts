// Reminders from the server ("starting now on …"): a toast with Watch, and a system notification.

import { offer } from '../ui/offer'
import { onReminder } from '../backend/events'
import { backend } from '../backend'
import { player } from '../player/controller'

export function installReminders () {
    onReminder(async (r) => {
    const watch = async () => {
      const ch = await backend.channel(r.channelId)
      if (ch) void player.play({ kind: 'live', channel: ch }, { mode: 'full' })
    }
    offer(`Starting now on ${r.channelName}: ${r.title}`, { label: 'Watch', icon: 'play', run: () => { void watch() } })
    if ('Notification' in window && Notification.permission === 'granted') {
      const n = new Notification(r.title, { body: `Starting now on ${r.channelName}`, tag: r.channelId + r.title })
      n.onclick = () => {
        window.focus()
        void watch()
        n.close()
      }
    }
  })
}
