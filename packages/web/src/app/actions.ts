// What people do with the app's settings, sources and guides: told to the server, then shown.

import { errMsg } from '@broadcastr/core/lib/util'
import type { Source, EpgSource } from '@broadcastr/core/types'
import { backend } from '../backend'
import { followLeagues } from '../sports/store'
import { settingsStore, toast, bump, listsOf, appStore, type Settings } from './state'

const SPORTS_SETTINGS: (keyof Settings)[] = ['sportsLeagues', 'sportsScores', 'sportsEnabled']

export async function updateSettings (patch: Partial<Settings>) {
  const before = settingsStore.get()
  settingsStore.set(patch)
  try {
    await backend.savePrefs(patch, before)
  } catch (e) {
    toast('Could not save the setting: ' + errMsg(e), 'error')
  }
  // (the server goes by what is saved: asked any sooner, it answered for the leagues there were before)
  if (SPORTS_SETTINGS.some((k) => k in patch && patch[k] !== before[k])) followLeagues()
  const lists = listsOf(Object.fromEntries(
    Object.entries(patch).filter(([k, v]) => v !== before[k as keyof Settings])
  ))
  if (lists.length) bump(lists)
}

export async function saveSource (source: Source, opts?: { refresh?: boolean, file?: Blob }) {
  const saved = await backend.saveSource(source, opts)
  await backend.refreshSources()
  return saved
}

export async function deleteSource (id: string) {
  await backend.deleteSource(id)
  await Promise.all([backend.refreshSources(), backend.refreshEpgSources()])
  bump(['channels', 'movies', 'series', 'groups', 'programmes', 'sources'])
}

export async function saveEpgSource (epg: EpgSource, opts?: { refresh?: boolean, file?: Blob }) {
  const saved = await backend.saveEpgSource(epg, opts)
  await backend.refreshEpgSources()
  bump(['epg'])
  return saved
}

export async function deleteEpgSource (id: string) {
  await backend.deleteEpgSource(id)
  await backend.refreshEpgSources()
  bump(['epg', 'programmes'])
}

export async function orderEpgSources (ids: string[]) {
  await backend.orderEpgSources(ids)
  await backend.refreshEpgSources()
  bump(['epg'])
}

export function cancelImport (key: string) { backend.cancelImport(key) }

export function runImport (sourceId: string, opts: { file?: Blob } = {}): Promise<void> {
  return backend.importSource(sourceId, opts).catch((e) => toast(errMsg(e), 'error'))
}

export function runEpgImport (epgId: string, file?: Blob): Promise<void> {
  return backend.importEpg(epgId, file).catch((e) => toast(errMsg(e), 'error'))
}

export async function boot () {
  try {
    await backend.boot()
  } catch (e) {
    console.error(e)
    appStore.set({ ready: true, auth: 'offline', bootError: errMsg(e) })
  }
}
