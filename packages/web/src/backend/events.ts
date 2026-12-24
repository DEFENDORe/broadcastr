// Live updates from the server (Server-Sent Events): data changes, import progress, reminders,
// recordings and tuner activity.

import { appStore, bump, toast } from '../app/state'
import type { Backend } from './backend'
import { serverLine } from './line'

let reminderHandler: (r: { title: string, channelId: string, channelName: string }) => void = () => undefined
export const onReminder = (fn: typeof reminderHandler) => { reminderHandler = fn }

export function connectEvents (backend: Backend) {
  const line = serverLine('/api/events', {
    online: (online) => { if (appStore.get().online !== online) appStore.set({ online }) },
    // Reconnected after a gap: refresh everything once
    open: (again) => {
      if (!again) return
      bump([
        'channels', 'movies', 'series', 'groups', 'programmes', 'epg', 'sources', 'schedules', 'recordings',
        'favorites', 'progress', 'chanPrefs',
      ])
    },
    message: (data) => hear(backend, data),
  })
  line.open()
  // (`pageshow`: a phone may bring the page back as it was, without ever having called it hidden)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) line.back() })
  window.addEventListener('pageshow', (e) => { if (e.persisted) line.back() })
  window.addEventListener('online', () => line.back())
}

function hear (backend: Backend, data: string) {
  let m: any
  try { m = JSON.parse(data) } catch { return }
  switch (m.type) {
    case 'changed': {
      const t: string[] = m.tables
      if (t.includes('sources')) void backend.refreshSources()
      if (t.includes('epg')) void backend.refreshEpgSources()
      if (t.includes('serverSettings')) void backend.refreshTmdb()
      bump(t)
      break
    }
    case 'hello':
      void import('../app/freshPage').then(({ servedBuild }) => servedBuild(m.web))
      void import('../app/driven').then(({ connected }) => connected(m.client))
      void import('../app/remotes').then(({ lookAround }) => lookAround())
      void import('../app/together').then(({ reconnected }) => reconnected(m.client))
      break
    case 'imports':
      appStore.set({ imports: m.imports })
      break
    case 'toast':
      toast(m.text, m.kind)
      break
    case 'reminder':
      reminderHandler(m)
      break
    case 'recording':
      bump(['recordings'])
      if (m.status === 'done') toast(`Recorded: ${m.title}`)
      else if (m.status === 'failed') toast(`Recording failed: ${m.title}`, 'error')
      break
    case 'tuners':
      bump(['tuners'])
      break
    case 'takeover':
      void import('../app/clashes').then(({ onTakeover }) => onTakeover(m))
      break
    case 'remotes':
      void import('../app/remotes').then(({ heardOf }) => heardOf(m.devices))
      break
    case 'remote':
      void import('../app/driven').then(({ obey }) => obey(m.command, m.by))
      break
    case 'beat':
      void import('../app/together').then(({ heardBeat }) => heardBeat(m.device, m.beat))
      break
    case 'pace':
      void import('../app/together').then(({ heardPace }) => heardPace(m.beat))
      break
    case 'followed':
      void import('../app/together').then(({ followed }) => followed(m.by, m.names))
      break
    case 'unfollowed':
      void import('../app/together').then(({ unfollowed }) => unfollowed(m.device))
      break
    case 'converter':
      void import('../player/controller').then(({ player }) => player.convertAnew())
      break
    case 'archive':
      void import('../player/controller').then(({ player }) => player.archiveWaits(m.lane, m.waiting))
      break
    case 'stopped':
      void import('../player/controller').then(({ player }) => player.onStoppedEvent(m))
      break
  }
}
