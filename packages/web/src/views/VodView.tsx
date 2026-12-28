// Movies & Series, two ways, with a switch between them that is kept on the device: browsed as a media centre
// (vod/Discover.tsx: a picture, rows to wander along, no list of categories; the whole of a row opens as a list,
// and Back returns to the rows), or by category, with the list of them beside a grid (TitleGrid.tsx). And the
// detail pages.

import { useMemo, useState, useDeferredValue } from 'react'
import { discoverFor, groupsFor, search, vodFor } from '../data/queries'
import { useAsync, useDataVersion, useSticky } from '../lib/hooks'
import { GroupPanel } from '../ui/GroupPanel'
import { Failed } from '../ui/Failed'
import { Icon } from '../ui/Icon'
import { SearchField } from '../ui/SearchField'
import { DockHero } from '../ui/DockHero'
import { ContinueGrid } from '../ui/ContinueRow'
import { nameOf } from '../data/continuing'
import { TitleGrid, LayoutSwitch, type Layout } from './vod/TitleGrid'
import { backend } from '../backend'
import { useStore } from '../lib/store'
import { goBack, openShelf, useNav } from '../app/nav'
import type { ContinueItem } from '@broadcastr/core/prefs'
import type { Movie, Series } from '@broadcastr/core/types'
import { useApp, useSettings } from '../app/state'
import { Discover } from './vod/Discover'
import { matchStore } from './vod/MatchDialog'
import { MovieDetail } from './vod/MovieDetail'
import { SeriesDetail } from './vod/SeriesDetail'

export function VodView ({ kind }: { kind: 'movie' | 'series' }) {
  const detail = useNav((s) => s.detail)
  // A fixed TMDB match reloads the detail page
  const matched = useStore(matchStore, (m) => m.n)
  if (detail && (detail.kind === kind)) {
    return detail.kind === 'series'
      ? <SeriesDetail key={detail.id + ':' + matched} id={detail.id} />
      : <MovieDetail key={detail.id + ':' + matched} id={detail.id} />
  }
  return <VodBrowse kind={kind} />
}

function VodBrowse ({ kind }: { kind: 'movie' | 'series' }) {
  // (picks: what is popular arrives a moment after the list was first asked for)
  const version = useDataVersion(
    kind === 'movie' ? 'movies' : 'series', 'groups', 'sources', 'favorites', 'mygroups', 'picks'
  )
  const [categories, categoriesComing, categoriesFailed] = useAsync(() => groupsFor(kind), [version], [])
  // What you were in the middle of is a category of its own, first in the list, while there is any
  const progress = useDataVersion('progress', 'movies', 'series')
  const [unfinished] = useAsync(
    () => backend.continueItems([kind === 'movie' ? 'movie' : 'episode'], CONTINUE_MAX),
    [progress, kind],
    [] as ContinueItem[]
  )
  // Discover: the rows (null while they are on their way; none where TMDB is off or the profile does without)
  const tmdb = useApp((s) => s.tmdb)
  // A kids profile that sees no titles without a rating: most have none yet, which an empty page has to say
  const unrated = useApp((s) => !!s.user?.kids && !!s.user.maxRating && !s.user.allowUnrated)
  const wanted = useSettings((s) => s.showPicks) !== false
  const offered = tmdb && wanted
  const rowsVersion = useDataVersion(
    kind === 'movie' ? 'movies' : 'series', 'sources', 'favorites', 'matches', 'picks'
  )
  const [rows] = useAsync(
    () => (offered ? discoverFor(kind).catch(() => []) : Promise.resolve([])),
    [offered, kind, rowsVersion],
    null
  )
  const storeKey = `broadcastr.${kind}Group`
  const [groupKey, setGroupKey] = useState<string | null>(() => localStorage.getItem(storeKey))
  const groups = useMemo(() => {
    if (!unfinished.length) return categories
    return [{ key: CONTINUE, name: 'Continue watching', count: unfinished.length, icon: 'play' }, ...categories]
  }, [categories, unfinished.length])
  // Which of the two ways: as a media centre while there are rows for it (or they are on their way)
  // (browsed unless somebody chose the categories with the switch)
  const [mode, setMode] = useSticky<Mode>(`${kind}.way`, 'browse', true)
  const canBrowse = rows === null ? offered : rows.length > 0
  const browsing = canBrowse && mode === 'browse'
  // (the whole of one of its rows, open as a list)
  const shelf = useNav((s) => s.shelf) ?? null
  const [sort, setSort] = useSticky<'provider' | 'name' | 'added'>(`${kind}.sort`, 'provider', true)
  // How the titles are laid out: kept on this device (a phone and a TV want different ones), per page
  const [layout, setLayout] = useSticky<Layout>(`${kind}.layout`, 'medium', true)
  const [filter, setFilter] = useSticky(`${kind}.filter`, '')
  const deferredFilter = useDeferredValue(filter)
  const [groupsOpen, setGroupsOpen] = useState(false)
  const known = (key: string) => groups.find((g) => g.key === key)?.key
  // Somewhere to start: where you last were, else what's new
  const activeKey = browsing ? shelf?.key ?? null
    : (groupKey && known(groupKey))
      ?? known('recent')
      ?? categories.find((g) => !g.heading)?.key
      ?? groups.find((g) => !g.heading)?.key
      ?? null
  const continuing = activeKey === CONTINUE
  const discovering = browsing && !shelf
  // Browse has a search of its own: what is typed takes the place of the rows, with what it finds of this kind
  const [find, setFind] = useSticky(`${kind}.find`, '')
  const asked = useDeferredValue(find).trim()
  const finding = discovering && asked.length >= 2
  const [found, looking, findFailed] = useAsync(
    () => (finding ? search(asked) : Promise.resolve(null)),
    [finding, asked, version],
    null
  )
  const hits = (kind === 'movie' ? found?.movies : found?.series) ?? []
  const choose = (k: string) => {
    setGroupKey(k)
    localStorage.setItem(storeKey, k)
    setGroupsOpen(false)
    setFilter('')
  }
  // Your own titles' matches (title and poster) refresh the list too, in place
  const libArt = useDataVersion('matches')
  const [{ of: listed, items }, loading, itemsFailed] = useAsync(
    // (plots are only sent for the layout that shows them)
    async () => ({
      of: activeKey,
      items: activeKey && !continuing && !discovering ? await vodFor(kind, activeKey, sort, layout === 'list') : [],
    }),
    [activeKey, sort, version, libArt, kind, layout === 'list'],
    { of: null as string | null, items: [] as (Movie | Series)[] }
  )
  // (what is here of this category already stays when it can't be had again; another category's doesn't)
  const failed = categories.length || browsing ? (listed === activeKey ? null : itemsFailed) : categoriesFailed
  // (the categories themselves may still be on their way: until they are here nothing is known to be missing)
  const coming = loading || (categoriesComing && !categories.length)
  const shown = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase()
    return q ? items.filter((i) => i.name.toLowerCase().includes(q)) : items
  }, [items, deferredFilter])
  const resume = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase()
    const name = (it: ContinueItem) => nameOf(it).toLowerCase()
    return q ? unfinished.filter((it) => name(it).includes(q)) : unfinished
  }, [unfinished, deferredFilter])
  const page = kind === 'movie' ? 'Movies' : 'Series'
  const groupName = browsing ? shelf?.name ?? page : groups.find((g) => g.key === activeKey)?.name ?? ''
  const ways = canBrowse && <ModeSwitch value={browsing ? 'browse' : 'groups'} onChange={setMode} />

  return (
    <div className={'vod-view' + (browsing ? ' browse' : '')}>
      {!browsing && (
        <GroupPanel
          title="Categories"
          groups={groups}
          selected={activeKey}
          open={groupsOpen}
          onClose={() => setGroupsOpen(false)}
          loading={categoriesComing && !categories.length}
          failed={!!categoriesFailed}
          onSelect={choose}
        />
      )}
      <section className="vod-main" data-nav-section="main" data-nav-leave={(browsing && !!shelf) || undefined}>
        <DockHero />
        <div className="toolbar" data-nav-group="toolbar">
          {!browsing && (
            <button title="Choose a category" className="btn ghost groups-toggle" onClick={() => setGroupsOpen(true)}>
              <Icon name="menu" size={18} />
              <span>{groupName || 'Categories'}</span>
            </button>
          )}
          {browsing && shelf && (
            <button className="btn ghost shelf-back" onClick={() => goBack()} title={`Back to ${page}`}>
              <Icon name="arrowLeft" size={18} />
              <span>{page}</span>
            </button>
          )}
          <h2 className="toolbar-title">
            {groupName}
            {!discovering && !failed && (
              <span className="muted"> {(continuing ? resume : shown).length.toLocaleString()}</span>
            )}
          </h2>
          <span className="grow" />
          {!discovering && <SearchField
            size="small"
            value={filter}
            onChange={setFilter}
            placeholder="Filter"
            label="Filter this category"
          />}
          {!continuing && !discovering && <LayoutSwitch value={layout} onChange={setLayout} />}
          {discovering && (
            <SearchField
              size="small"
              value={find}
              onChange={setFind}
              placeholder={`Search ${page.toLowerCase()}`}
              label={`Search ${page.toLowerCase()}`}
            />
          )}
          {discovering && ways}
          {!continuing && !discovering && (
            // (on a phone the list hides behind an icon, as the guide's clock does: the category's name has the room)
            <label className="sort-pick">
              <Icon name="swap" size={18} />
              <select
                title="The order of this category: your provider's own, A–Z, or most recently added first"
                value={sort}
                onChange={(e) => setSort(e.target.value as 'provider')}
                aria-label="Sort"
              >
                <option value="provider">Default order</option>
                <option value="name">A–Z</option>
                <option value="added">Newest</option>
              </select>
            </label>
          )}
          {!discovering && ways}
        </div>
        {finding
          ? (
            <>
              {found?.meant && !looking && !findFailed && (
                <p className="muted pad meant">Nothing is called “{asked}”. Showing <b>{found.meant}</b>.</p>
              )}
              {findFailed
                ? <Failed failed={findFailed} says="The search didn’t work." />
                : (
                  <TitleGrid
                    layout={layout}
                    items={hits}
                    listKey={`find|${asked}`}
                    category={page}
                    kind={kind}
                    loading={looking && !hits.length}
                    empty={looking ? '' : `No ${page.toLowerCase()} called “${asked}”.`}
                  />
                )}
            </>
          )
          : discovering
          ? (
            <Discover
              kind={kind} rows={rows} resume={unfinished}
              onAll={(r) => openShelf({ key: r.key, name: r.name })}
            />
          )
          : continuing
          ? <ContinueGrid items={resume} group={'continue-' + kind} empty="Nothing here matches that filter." />
          : failed
          ? <Failed failed={failed} what={groups.length ? 'This category' : 'The categories'} />
          : (
            <TitleGrid
              layout={layout}
              items={shown}
              listKey={`${activeKey}|${sort}|${deferredFilter}`}
              category={groupName}
              kind={kind}
              loading={coming}
              empty={coming ? ''
                : groups.length && unrated ? NOT_RATED
                : groups.length ? 'Nothing in this category.'
                : `No ${kind === 'movie' ? 'movies' : 'series'} yet. Add a source in Settings.`}
            />
          )}
      </section>
    </div>
  )
}

const NOT_RATED = 'Nothing here is rated for this profile yet. Titles without an age rating are hidden. '
  + 'A grown-up can allow them in Settings → Profiles.'

type Mode = 'browse' | 'groups'

/** As a media centre, or by category with the list of them */
function ModeSwitch ({ value, onChange }: { value: Mode, onChange: (v: Mode) => void }) {
  const way = (id: Mode, icon: string, label: string, tip: string) => (
    <button
      role="radio" aria-checked={value === id} aria-label={label} title={tip}
      className={value === id ? 'on' : ''} onClick={() => onChange(id)}
    >
      <Icon name={icon} size={17} />
    </button>
  )
  return (
    <div className="seg small mode-seg" role="radiogroup" aria-label="How this page is laid out">
      {way('browse', 'rows', 'Browse', 'Browse: rows of what is popular, new and of each genre')}
      {way('groups', 'list', 'Categories', 'Categories: the list of categories beside their titles')}
    </div>
  )
}

/** The key of the "Continue watching" category, and the most it lists (the latest first) */
const CONTINUE = 'continue'
const CONTINUE_MAX = 60
