// Live updates from the server (Server-Sent Events): data changes, import progress, reminders,
// recordings and tuner activity.

import { appStore, bump, toast } from '../app/state'
import type { Backend } from './backend'
import { get } from './http'
import { serverLine, type Line } from './line'

let reminderHandler: (r: { title: string, channelId: string, channelName: string }) => void = () => undefined
export const onReminder = (fn: typeof reminderHandler) => { reminderHandler = fn }

/** The page's one connection, however often somebody signs in */
let kept: Line | undefined

export function connectEvents (backend: Backend) {
  // Signed in again on a page that never started anew (the sign-in had ended: a new password on another device).
  // The connection it has calls again at once; a second one beside it had everything the server says heard twice.
  if (kept) { kept.open(); return }
  const line = kept = serverLine('/api/events', {
    online: (online) => {
      if (appStore.get().online !== online) appStore.set({ online })
      // Not there, or is this page's sign-in over (a new password on another device ends its connection, and the
      // next one is refused)? A small question tells: told to sign in, the page goes there (http.ts) and doesn't
      // say for minutes that the server can't be reached.
      if (!online) void get('/api/remotes/clock').catch(() => undefined)
    },
    // Reconnected after a gap: refresh everything once
    open: (again) => {
      if (!again) return
      // What the app keeps itself is fetched at sign-in and when the server says it changed, and what it said in
      // the gap was never heard: a phone put away while its channels loaded said "Loading… 62%" for ever
      const missed = () => undefined
      void backend.refreshSources().catch(missed)
      void backend.refreshEpgSources().catch(missed)
      void backend.refreshTmdb().catch(missed)
      void backend.refreshMe().catch(missed)
      // (unless the server has said how the imports stand meanwhile: that is newer than this answer)
      const had = appStore.get().imports
      void get('/api/imports').then((imports) => {
        if (appStore.get().imports === had) appStore.set({ imports })
      }).catch(missed)
      bump([
        'channels', 'movies', 'series', 'groups', 'programmes', 'epg', 'sources', 'schedules', 'recordings',
        'favorites', 'progress', 'chanPrefs', 'mygroups', 'rules', 'pins', 'parental', 'libraries', 'picks', 'plays',
        'users', 'matches', 'serverSettings', 'tuners', 'devices', 'update', 'backups', 'shifts', 'remote',
        'signIns', 'episodes', 'art',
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
      if (t.includes('serverSettings')) {
        void backend.refreshTmdb()
      }
      // (whose settings, whose role and what it may see, and how the server makes its lists: one answer has them all)
      if (['prefs', 'users', 'serverSettings'].some((x) => t.includes(x))) {
        void backend.refreshMe().catch(() => undefined)
      }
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
