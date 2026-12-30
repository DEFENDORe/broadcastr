// Everything the UI asks of the broadcastr server, one method per question. The rest of the client uses
// the one object made from it (index.ts) and doesn't deal with addresses or requests.

import type { DiscoverRow } from '@broadcastr/core/lib/discover'
import type { GameStats } from '@broadcastr/core/sports/stats'
import type { TeamPick } from '@broadcastr/core/sports/teams'
import { unpackOptions } from '@broadcastr/core/sports/sent'
import type {
  Channel, Movie, Series, Episode, Programme, Source, EpgSource, Progress, Schedule, Recording, ItemKind,
  ChannelPref, Play, ManagedChannel, ManagedChannels, ManagedFilter, User,
} from '@broadcastr/core/types'
import {
  DEFAULT_PREFS, LIST_PREFS, PREF_KEYS, listChange, type GroupEntry, type ContinueItem, type ListChanges,
  type ListPref, type UserPrefs, type MyGroup, type MyGroupItems,
} from '@broadcastr/core/prefs'
import type { Art } from '@broadcastr/core/lib/artInfo'
import type { Details, Person, EpisodeInfo, OnTv, Rec } from '@broadcastr/core/lib/tmdb'
import type { OnNow, ProgrammeHit, SearchResults, SportsData, SportsScores, TmdbStatus } from './types'
import { ApiError, api, get, getKept, post, patch, del, q, enc, setAuthLost } from './http'
import { appStore, settingsStore, bump, listsOf, toast, type Settings } from '../app/state'
import { describeDevice } from './device'
import { connectEvents } from './events'

const ID = (id: string) => enc(id)

/** How long (ms) the server may take over the first question: gone without a word, a browser waits for minutes */
const FIRST = 12_000
const answered = <T,>(ask: Promise<T>) => new Promise<T>((resolve, reject) => {
  const t = setTimeout(() => reject(new Error("The broadcastr server isn't answering.")), FIRST)
  ask.then(resolve, reject).finally(() => clearTimeout(t))
})

export class Backend {
  private tmdb = false
  /** Whose page this is, once somebody has signed in */
  private was?: string

  /** First thing: who is here? Goes on to the sign-in or first-run page where that is needed */
  async boot () {
    setAuthLost(() => {
      if (appStore.get().auth !== 'ok') return
      appStore.set({ auth: 'login', ready: true })
      // (nothing goes on playing behind the list of profiles)
      void import('../player/controller').then(({ player }) => player.stop())
    })
    // (asked together, as the answer to the first is mostly that somebody is signed in; if not, it is a refusal)
    const mine = get('/api/me').catch(() => undefined)
    const status = await answered(get('/api/status'))
    appStore.set({ server: status })
    if (status.setup) { appStore.set({ auth: 'setup', ready: true }); return }
    if (!status.me) {
      appStore.set({ auth: 'login', ready: true })
      return
    }
    await this.signedIn(status.me ? await mine : undefined)
  }

  /** After sign-in (or setup): load this user's world */
  async signedIn (known?: Awaited<ReturnType<typeof get>>) {
    const me = known ?? await get('/api/me')
    // Somebody else was here before: their lists, favourites and what they were playing go with the page
    if (this.was && this.was !== me.user.id) { location.reload(); return }
    this.was = me.user.id
    settingsStore.set({ ...settingsStore.get(), ...DEFAULT_PREFS, ...me.prefs })
    appStore.set({ user: me.user, streamToken: me.streamToken })
    const [sources, epgSources, imports, tmdb] = await Promise.all([
      this.loadSources(),
      this.loadEpgSources(),
      get('/api/imports'),
      this.tmdbStatus(),
    ])
    this.tmdb = tmdb.on
    appStore.set({ sources, epgSources, imports, tmdb: tmdb.on, auth: 'ok', ready: true })
    connectEvents(this)
    void post('/api/devices/me', describeDevice()).catch(() => undefined)
  }

  async refreshSources () {
    const sources = await this.loadSources()
    sources.sort((a, b) => a.name.localeCompare(b.name))
    appStore.set({ sources })
  }

  async refreshEpgSources () { appStore.set({ epgSources: await this.loadEpgSources() }) }

  async refreshTmdb () { this.tmdb = (await this.tmdbStatus()).on; appStore.set({ tmdb: this.tmdb }) }

  /** Settings of this page that are on their way to the server, and how many ever were */
  private saving = 0
  private sent = 0
  private asking = false
  private askAgain = false

  /**
   * The profile was changed elsewhere: its settings on another of its devices, or its role and what it may see by an
   * admin. (How the lists are made is the server's, the IPTV Manager, and comes with the settings.) Only what is
   * another now is taken over, so a page that hears of its own change does nothing.
   */
  async refreshMe () {
    this.askAgain = true
    if (this.asking) return
    this.asking = true
    try {
      while (this.askAgain && !this.saving) {
        this.askAgain = false
        const { sent } = this
        const me = await get<{ user: User, prefs: UserPrefs, streamToken: string }>('/api/me')
        // (something was changed here meanwhile: the answer is older than that, and would undo it on the screen)
        if (sent !== this.sent) this.askAgain = true
        else this.takeOver(me)
      }
    } finally { this.asking = false }
  }

  private takeOver (me: { user: User, prefs: UserPrefs, streamToken: string }) {
    // (somebody else signed in, in another tab of this browser: as in `signedIn`, none of it is this page's)
    if (this.was && this.was !== me.user.id) { location.reload(); return }
    const had = settingsStore.get()
    const news = Object.fromEntries(PREF_KEYS.filter((k) => JSON.stringify(me.prefs[k]) !== JSON.stringify(had[k]))
      .map((k) => [k, me.prefs[k]])) as Partial<Settings>
    settingsStore.set(news)
    const was = appStore.get().user
    // (when it was last seen changes all the time, and nothing shows it here)
    const about = (u: User | null) => u && JSON.stringify([u.name, u.color, u.role, u.kids, u.maxRating, u.allowUnrated,
      u.hasPassword])
    if (about(was) !== about(me.user)) appStore.set({ user: me.user })
    if (me.streamToken !== appStore.get().streamToken) appStore.set({ streamToken: me.streamToken })
    const sees = (u: User | null) => JSON.stringify([!!u?.kids, u?.maxRating, u?.allowUnrated])
    const lists = new Set(listsOf(news))
    if (sees(was) !== sees(me.user)) {
      // Everything it is shown is made anew: titles a kids profile may no longer see stayed until the TV was restarted
      for (const t of ['channels', 'groups', 'movies', 'series', 'favorites', 'progress', 'picks', 'recordings',
        'schedules']) lists.add(t)
    }
    if (lists.size) bump([...lists])
    // (an admin is told more of a provider than others are)
    if (was?.role !== me.user.role) {
      void this.refreshSources().catch(() => undefined)
      void this.refreshEpgSources().catch(() => undefined)
    }
  }

  /** `before`: the settings as they were, to say of a list what was put in and taken out */
  async savePrefs (patchPrefs: Partial<Settings>, before: Settings) {
    const body: Partial<UserPrefs> & { lists?: ListChanges } = {}
    const lists: ListChanges = {}
    for (const k of PREF_KEYS) {
      if (!(k in patchPrefs)) continue
      const list = LIST_PREFS.find((x): x is ListPref => x === k)
      if (list) lists[list] = listChange(before[list], patchPrefs[list] ?? [])
      else (body as Record<string, unknown>)[k] = patchPrefs[k]
    }
    if (Object.keys(lists).length) body.lists = lists
    if (!Object.keys(body).length) return
    this.sent++
    this.saving++
    try { await patch('/api/me/prefs', body) } finally {
      this.sent++
      // (what was heard of while this was on its way is asked for now)
      if (!--this.saving && this.askAgain) void this.refreshMe().catch(() => undefined)
    }
  }

  // ---------------------------------------------------------------- sources & guides

  loadSources () { return get<Source[]>('/api/sources') }
  async saveSource (s: Source, opts: { refresh?: boolean, file?: Blob } = {}) {
    const saved = await post<Source>('/api/sources', { ...s, refresh: opts.refresh && !opts.file })
    if (opts.file) await api(`/api/sources/${ID(saved.id)}/upload`, { method: 'POST', body: opts.file })
    return saved
  }
  async deleteSource (id: string) { await del(`/api/sources/${ID(id)}`) }
  async importSource (id: string, opts: { file?: Blob } = {}) {
    if (opts.file) await api(`/api/sources/${ID(id)}/upload`, { method: 'POST', body: opts.file })
    else await post(`/api/sources/${ID(id)}/refresh`)
  }
  cancelImport (key: string) {
    void (key.startsWith('epg:')
      ? post(`/api/epg/${ID(key.slice(4))}/cancel`)
      : post(`/api/sources/${ID(key)}/cancel`)).catch(() => undefined)
  }
  /** What an Xtream provider has and can do; the source need not be saved. May take a while. */
  providerOffers (s: Source, signal?: AbortSignal) {
    return api<Pick<Source, 'account' | 'offers'>>('/api/sources/offers', { method: 'POST', json: s, signal })
  }
  async testSource (s: Source) { return (await post<{ message: string }>('/api/sources/test', s)).message }
  loadEpgSources () { return get<EpgSource[]>('/api/epg') }
  async saveEpgSource (e: EpgSource, opts: { refresh?: boolean, file?: Blob } = {}) {
    const { file, ...rest } = e as EpgSource & { file?: Blob }
    const saved = await post<EpgSource>('/api/epg', { ...rest, refresh: opts.refresh && !opts.file && !file })
    const f = opts.file ?? file
    if (f) await api(`/api/epg/${ID(saved.id)}/upload?${q({ name: (f as File).name })}`, { method: 'POST', body: f })
    return saved
  }
  async deleteEpgSource (id: string) { await del(`/api/epg/${ID(id)}`) }
  async orderEpgSources (ids: string[]) { await post('/api/epg/order', { ids }) }
  async importEpg (id: string, file?: Blob) {
    if (file) await api(`/api/epg/${ID(id)}/upload?${q({ name: (file as File).name })}`, { method: 'POST', body: file })
    else await post(`/api/epg/${ID(id)}/refresh`)
  }

  // ---------------------------------------------------------------- browsing

  groups (kind: ItemKind) { return get<GroupEntry[]>(`/api/groups?${q({ kind })}`) }
  /** … as the IPTV Manager lists them: with those left out of the lineup, marked (admins) */
  managedGroups (kind: ItemKind) { return get<GroupEntry[]>(`/api/manage/groups?${q({ kind })}`) }
  /** A provider's group left out of the lineup, or back in it: for everybody (admins) */
  async hideGroup (id: string, hidden: boolean) { await this.hideGroups([id], hidden) }
  async hideGroups (ids: string[], hidden: boolean) {
    await post('/api/manage/group', { ids, hidden })
    bump(['groups', 'channels', 'movies', 'series'])
  }
  channels (groupKey: string, sort: 'provider' | 'name') {
    return getKept<Channel[]>(`/api/channels?${q({ group: groupKey, sort })}`)
  }
  async channel (id: string) { try { return await get<Channel>(`/api/channels/${ID(id)}`) } catch { return undefined } }
  /** Every stream of a channel, the default one first */
  streams (id: string) { return get<Channel[]>(`/api/channels/${ID(id)}/streams`) }
  async channelGroupKey (ch: Channel) {
    try { return (await get<{ groupKey: string }>(`/api/channels/${ID(ch.id)}`)).groupKey } catch { return 'all' }
  }
  /** `plots`: with each title's plot, for a list that shows it */
  vod (kind: 'movie' | 'series', groupKey: string, sort: 'provider' | 'name' | 'added', plots = false) {
    return getKept<(Movie | Series)[]>(`/api/vod?${q({ kind, group: groupKey, sort, plots: plots ? 1 : undefined })}`)
  }
  /** Discover: rows of what is watched, new and well thought of, and by genre, of the titles there are */
  discover (kind: 'movie' | 'series') {
    return get<DiscoverRow<Movie | Series>[]>(`/api/vod/discover?${q({ kind })}`)
  }
  async movie (id: string) { try { return await get<Movie>(`/api/movies/${ID(id)}`) } catch { return undefined } }
  async series (id: string) { try { return await get<Series>(`/api/series/${ID(id)}`) } catch { return undefined } }
  /** A title for its page. Undefined: it isn't there (any more); it fails when the server didn't answer. */
  async title<T extends Movie | Series> (kind: 'movie' | 'series', id: string): Promise<T | undefined> {
    try { return await get<T>(`/api/${kind === 'movie' ? 'movies' : 'series'}/${ID(id)}`) } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return undefined
      throw e
    }
  }
  /** Its page is open: the server looks into the file now, if it can, so Play starts sooner */
  lookAhead (kind: 'movie' | 'episode', id: string, signal: AbortSignal) {
    return api('/api/play/ahead', { method: 'POST', json: { kind, id }, signal })
  }
  /** A show's page is open (these are its copies): which of its episodes were new to this person */
  seriesSeen (ids: string[]) { return post<{ season: number, episode: number }[]>('/api/series/seen', { ids }) }
  episodes (seriesId: string, opts: { refresh?: boolean } = {}) {
    return get<Episode[]>(`/api/series/${ID(seriesId)}/episodes${opts.refresh ? '?refresh=1' : ''}`)
  }
  versions<T extends Movie | Series> (kind: 'movie' | 'series', item: T) {
    return get<T[]>(`/api/versions?${q({ kind, id: item.id })}`)
  }
  search (s: string) {
    return get<SearchResults>(`/api/search?${q({ q: s })}`)
  }
  /** The same with TMDB's names, posters and order, when the first answer said there is `more`. Null: not now. */
  searchBetter (s: string) { return get<SearchResults | null>(`/api/search/better?${q({ q: s })}`) }
  searchProgrammes (s: string) { return get<ProgrammeHit[]>(`/api/search/programmes?${q({ q: s })}`) }
  programmes (keys: string[], from: number, to: number) {
    return post<Record<string, Programme[]>>('/api/programmes', { keys, from, to })
  }
  guideChannels () { return get<{ key: string, name: string, source: string }[]>('/api/guide/channels') }
  /** What each of these guide channels says is on now (null: nothing) */
  guideNow (keys: string[]): Promise<OnNow> {
    return keys.length ? post<OnNow>('/api/guide/now', { keys }) : Promise.resolve({})
  }
  /** The same of every guide channel there is, as words to search (admins) */
  guideNowAll () { return get<Record<string, string>>('/api/guide/now') }
  /** The guide a channel has at this moment; it is given with its versions */
  async guideOf (ids: string[]) { return (await post<{ epgKey?: string }>('/api/guide/of', { ids })).epgKey }
  /** Chooses a channel's guide by hand, for all its versions: '' for none, undefined for automatic again */
  async setGuide (ids: string[], epgKey: string | undefined) {
    await post('/api/guide/match', { ids, epgKey: epgKey ?? null })
    bump(['pins', 'channels'])
  }
  /** By how many minutes one guide channel's times are moved, and moving them: for everybody (admins) */
  async guideShift (epgKey: string) {
    return (await get<{ minutes: number }>(`/api/guide/shift?${q({ key: epgKey })}`)).minutes
  }
  async setGuideShift (epgKey: string, minutes: number) {
    await post('/api/guide/shift', { epgKey, minutes })
    bump(['epg', 'shifts'])
  }
  /** How many channels have a guide chosen by hand (admins) */
  async guidesByHand () { return (await get<{ channels: number }>('/api/guide/match')).channels }
  /** Guide keys of channels showing sport right now */
  /** The guide channels with each kind of programme on right now */
  kindsNow () { return get<Record<string, string[]>>('/api/guide/kinds-now') }

  // ---------------------------------------------------------------- user state

  private favCache: { v: string, set: Promise<Set<string>> } | null = null
  isFavorite (id: string) {
    const v = String(appStore.get().versions.favorites || 0)
    if (!this.favCache || this.favCache.v !== v) {
      const set = get<{ itemId: string }[]>('/api/favorites').then((l) => new Set(l.map((f) => f.itemId)))
      this.favCache = { v, set }
      // A failed request is not an answer: ask again next time
      set.catch(() => { if (this.favCache?.set === set) this.favCache = null })
    }
    return this.favCache.set.then((s) => s.has(id))
  }
  async toggleFavorite (id: string, kind: ItemKind) {
    const r = await post<{ on: boolean }>('/api/favorites/toggle', { itemId: id, kind })
    bump(['favorites'])
    return r.on
  }

  private prefCache: { v: string, map: Promise<Map<string, ChannelPref>> } | null = null
  chanPrefs () {
    const v = String(appStore.get().versions.chanPrefs || 0)
    if (!this.prefCache || this.prefCache.v !== v) {
      const map = get<ChannelPref[]>('/api/chanprefs').then((l) => new Map(l.map((p) => [p.id, p])))
      this.prefCache = { v, map }
      map.catch(() => { if (this.prefCache?.map === map) this.prefCache = null })
    }
    return this.prefCache.map
  }
  async moveInOrder (ids: string[], id: string, dir: -1 | 1) {
    await post('/api/chanprefs/move', { ids, id, dir })
    bump(['chanPrefs', 'channels'])
  }
  async resetChannelPrefs (what: 'hidden' | 'order' | 'guide' | 'version' | 'joined' | 'look' | 'groups') {
    await post('/api/chanprefs/reset', { what })
    bump(['chanPrefs', 'channels', 'pins'])
  }
  /** What a channel is called and the picture it has, for all its versions: '' is the provider's own (admins) */
  async setLook (ids: string[], look: { name?: string, logo?: string }) {
    await post('/api/manage/look', { ids, ...look })
    bump(['channels', 'looks'])
  }
  /** Pictures a channel could have: those of channels called the same */
  channelPictures (id: string) { return get<string[]>(`/api/manage/pictures?id=${enc(id)}`) }
  /** The order somebody put a list in (a group's channels, or the groups of a kind): none is the provider's again */
  async setOrder (list: string, ids: string[]) {
    await post('/api/order', { list, ids })
    bump(list.startsWith('groups:') ? ['groups'] : ['chanPrefs', 'channels'])
  }
  /** The lists that have an order of somebody's own */
  ordered () { return get<string[]>('/api/order') }
  /** One of those channels, by any of its versions */
  managedChannel (id: string) { return get<ManagedChannel>(`/api/manage/channel?id=${enc(id)}`) }
  /** Channels that are one where their names don't show it, each given as all its versions: for everybody (admins) */
  async joinChannels (ids: string[]) {
    await post('/api/manage/join', { ids })
    bump(['channels'])
  }
  /** A channel that was joined to others is by itself again */
  async takeApart (ids: string[]) {
    await post('/api/manage/apart', { ids })
    bump(['channels'])
  }
  /** One stream of a channel isn't that channel after all: it is one of its own, for everybody (admins) */
  async takeOut (id: string) {
    await post('/api/manage/alone', { id })
    bump(['channels'])
  }
  /** Settings → Channels: the channels called `q`, of one kind, each with what was chosen for it by hand */
  // The groups a profile makes itself: those of one kind (`having`: and whether any of these is in each), one
  // with what is in it, and changing them
  myGroups (kind: ItemKind, having: string[] = []) {
    return get<MyGroup[]>(`/api/mygroups?${q({ kind, item: having.join(',') })}`)
  }
  groupItems (id: string) { return get<MyGroupItems>(`/api/mygroups/${enc(id)}`) }
  async makeGroup (kind: ItemKind, name: string, items: string[] = []) {
    const { id } = await post<{ id: string }>('/api/mygroups', { kind, name, items })
    bump(['mygroups'])
    return id
  }
  async renameGroup (id: string, name: string) {
    await patch(`/api/mygroups/${enc(id)}`, { name })
    bump(['mygroups'])
  }
  async removeGroup (id: string, kind: ItemKind) {
    await del(`/api/mygroups/${enc(id)}`)
    bump(['mygroups', kind === 'live' ? 'channels' : kind === 'movie' ? 'movies' : 'series'])
  }
  async setGroupItems (id: string, kind: ItemKind, ids: string[], on: boolean) {
    await post(`/api/mygroups/${enc(id)}/items`, { ids, on })
    bump(['mygroups', kind === 'live' ? 'channels' : kind === 'movie' ? 'movies' : 'series'])
  }
  manageChannels (q: string, show: ManagedFilter, limit: number) {
    return get<ManagedChannels>(`/api/manage/channels?show=${show}&limit=${limit}&q=${enc(q)}`)
  }
  /**
   * A channel, given as all its versions: hides or shows it, or says which version plays first (null: the one
   * the settings pick)
   */
  async setChannels (ids: string[], patch: { hidden?: boolean, first?: string | null, archive?: string | null }) {
    await post('/api/manage/channels', { ids, ...patch })
    bump(['chanPrefs', 'channels'])
  }
  /** Where the file of a movie of your own is, or those of a show's episodes, by item (admins) */
  async libraryFiles (kind: 'movie' | 'series', id: string) {
    return (await get<{ files: Record<string, string> }>(`/api/library/files?kind=${kind}&id=${ID(id)}`)).files
  }
  async progress (id: string): Promise<Progress | undefined> { return (await this.progressMany([id]))[id] }
  progressMany (ids: string[]): Promise<Record<string, Progress>> {
    return ids.length ? post<Record<string, Progress>>('/api/progress/lookup', { ids }) : Promise.resolve({})
  }
  async saveProgress (p: Progress, notify: boolean, seen?: [number, number][]) {
    await post('/api/progress', { ...p, notify, seen })
  }
  async deleteProgress (ids: string[]) { await post('/api/progress/delete', { ids }); bump(['progress']) }
  /** Says of these that they were seen to the end, or not at all */
  async markWatched (kind: Progress['kind'], ids: string[], watched: boolean) {
    await post('/api/progress/mark', { kind, ids, watched })
    bump(['progress'])
  }
  /** Home's own rows for this profile, from what it watched */
  forYou () {
    return get<{
      key: string, name: string, kind: 'movie' | 'series', items: (Movie | Series)[]
    }[]>('/api/home/for-you')
  }
  /** "Continue watching": unfinished movies and recordings, and for series the episode in progress or the next one */
  continueItems (kinds: Progress['kind'][] = ['movie', 'episode', 'recording'], limit = 24) {
    return get<ContinueItem[]>(`/api/continue?${q({ kinds: kinds.join(','), limit })}`)
  }
  async hideContinue (it: ContinueItem) {
    await post(
      '/api/continue/hide',
      { kind: it.kind, id: it.kind === 'movie' ? it.movie.id : it.kind === 'episode' ? it.series.id : it.recording.id }
    )
    bump(['progress'])
  }
  plays () { return get<Play[]>('/api/plays') }
  async savePlay (p: Play, final: boolean) { await post('/api/plays', { play: p, final }) }
  async clearHistory () { await del('/api/plays'); bump(['plays']) }

  // ---------------------------------------------------------------- posters & details

  tmdbOn () { return this.tmdb }
  enrich (kind: 'movie' | 'series', item: Movie | Series) { return get<Art>(`/api/art/${kind}/${ID(item.id)}`) }
  private posterQueue = new Map<string, { kind: 'movie' | 'series', resolve: (v: string | undefined) => void }[]>()
  private posterTimer: ReturnType<typeof setTimeout> | null = null
  /**
   * A TMDB poster for a card with a missing or weak one. Cards ask one at a time; the server gets one request
   * for all that ask at once.
   */
  posterFor (kind: 'movie' | 'series', id: string): Promise<string | undefined> {
    return new Promise((resolve) => {
      const l = this.posterQueue.get(id) ?? []
      l.push({ kind, resolve })
      this.posterQueue.set(id, l)
      if (!this.posterTimer) this.posterTimer = setTimeout(() => this.flushPosters(), 60)
    })
  }
  private async flushPosters () {
    this.posterTimer = null
    const batch = [...this.posterQueue]
    this.posterQueue.clear()
    for (const kind of ['movie', 'series'] as const) {
      const ids = batch.filter(([, l]) => l[0].kind === kind).map(([id]) => id)
      for (let i = 0; i < ids.length; i += 60) {
        const part = ids.slice(i, i + 60)
        const res = await post<Record<string, string>>('/api/art/posters', {
          kind,
          ids: part,
        }).catch(() => ({} as Record<string, string>))
        for (const id of part) for (const w of batch.find(([x]) => x === id)![1]) w.resolve(res[id])
      }
    }
  }
  details (kind: 'movie' | 'series', item: Movie | Series) {
    return get<Details
      | null>(`/api/details/${kind}/${ID(item.id)}?${q({ region: (navigator.language.split('-')[1] || 'US').toUpperCase() })}`)
  }
  /** What TMDB knows of a programme that is on TV, if it plainly is a film or a show of its */
  onTv (title: string, minutes: number) {
    const region = (navigator.language.split('-')[1] || 'US').toUpperCase()
    return get<OnTv | null>(`/api/tmdb/programme?${q({ title, minutes, region })}`)
  }
  seasonInfo (seriesId: string, tmdbId: number, season: number) {
    return get<Record<number, EpisodeInfo>>(`/api/tmdb/season?${q({ series: seriesId, tmdb: tmdbId, season })}`)
  }
  person (id: number) { return get<Person | null>(`/api/tmdb/person/${id}`) }
  async inLibrary (recs: Rec[]) {
    const r = await post<Record<string, string>>('/api/tmdb/inlibrary', { recs })
    return new Map(Object.entries(r).map(([k, v]) => [Number(k), v]))
  }
  tmdbStatus () { return get<TmdbStatus>('/api/tmdb/status') }
  async clearTmdbCache () { await post('/api/tmdb/clear') }

  // ---------------------------------------------------------------- reminders & recordings

  schedules () { return get<Schedule[]>('/api/schedules') }
  /** `on`: it is to be set, also if it is already (it isn't taken off then) */
  /** A channel from one time to another, whatever is on */
  async recordByTime (ch: Channel, p: { start: number, stop: number, title: string }) {
    await post('/api/schedules/toggle', { ...p, kind: 'record', channelId: ch.id, byTime: true })
    bump(['schedules'])
  }
  async toggleSchedule (kind: 'remind' | 'record', ch: Channel, p: {
    start: number
    stop: number
    title: string
    sub?: string
  }, on?: boolean) {
    const r = await post<{ on: boolean }>('/api/schedules/toggle', {
      kind,
      channelId: ch.id,
      start: p.start,
      stop: p.stop,
      title: p.title,
      sub: p.sub,
      on,
    })
    bump(['schedules'])
    if (r.on) {
      toast(
        kind === 'remind'
          ? `Reminder set for ${new Date(p.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`
          : `Will record ${p.title}. The server records it even with this app closed.`
      )
    // (or "Reminder set" stayed on the screen for one that had just been taken off)
    } else toast(kind === 'remind' ? 'Reminder taken off.' : `${p.title} will not be recorded.`)
    return r.on
  }
  /** `showing`: it makes way for something else; a series rule may record it when it is on again */
  async cancelSchedule (id: string, showing = false) {
    await del(`/api/schedules/${ID(id)}${showing ? '?showing=1' : ''}`)
    bump(['schedules'])
  }
  async swapSchedule (s: Schedule) { await post(`/api/schedules/${ID(s.id)}/swap`); bump(['schedules']) }
  async clearFinishedSchedules () { await post('/api/schedules/clear'); bump(['schedules']) }
  recordings () { return get<(Recording & { active?: boolean, size?: number })[]>('/api/recordings') }
  async deleteRecording (id: string) { await del(`/api/recordings/${ID(id)}`); bump(['recordings']) }
  recordingUrl (r: Recording) { return `/api/recordings/${ID(r.id)}/file?download=1` }

  // ---------------------------------------------------------------- sports

  /**
   * The scores, and where each game can be watched. The second is most of the answer and changes seldom: say
   * which one is here already (`have`, the last answer's `tag`) and it only comes when it is another.
   */
  async sports (have?: string): Promise<SportsScores & Partial<SportsData> & { tag: string }> {
    const r = await get(`/api/sports?${q({ tz: new Date().getTimezoneOffset(), ...(have ? { have } : {}) })}`)
    return {
      games: r.games,
      tomorrow: r.tomorrow,
      yesterday: r.yesterday,
      older: r.older ?? [],
      error: r.error,
      tag: r.tag ?? '',
      ...(r.watch ? {
        options: unpackOptions(r),
        progGame: new Map<string, string>(r.progGame),
        replayed: new Map<string, string>(r.replayed ?? []),
      } : {}),
    }
  }

  /** One game's score by period, who scored, team numbers and players */
  gameStats (gameId: string): Promise<GameStats> { return get(`/api/sports/game?${q({ id: gameId })}`) }

  sportsTeams (league: string): Promise<TeamPick[]> { return get(`/api/sports/teams?${q({ league })}`) }

  // ---------------------------------------------------------------- backup

  async backup () { return new Blob([JSON.stringify(await get('/api/backup'), null, 2)], { type: 'application/json' }) }
  async restore (data: unknown) {
    const r = await post<{
      sources: number, libraries?: { back: number, foldersMissing: number }
    }>('/api/restore', data)
    bump(['favorites', 'progress', 'chanPrefs', 'channels', 'sources'])
    const missing = r.libraries?.foldersMissing ?? 0
    return (r.sources
      ? `Restored ${r.sources} source${r.sources === 1 ? '' : 's'}. Loading ${r.sources === 1 ? 'it' : 'them'} now…`
      : 'Restored your favourites, positions and settings.')
      + (missing ? ` ${missing} library folder${missing === 1 ? ' isn’t' : 's aren’t'} on this computer and `
        + `${missing === 1 ? 'was' : 'were'} left out: see Settings → Media library.` : '')
  }
}
