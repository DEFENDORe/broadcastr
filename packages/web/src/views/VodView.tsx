// Movies & Series: browsing by category (the grid and list are in TitleGrid.tsx) and the detail pages.

import { useMemo, useState, useDeferredValue } from 'react'
import { groupsFor, vodFor } from '../data/queries'
import { useAsync, useDataVersion, useSticky } from '../lib/hooks'
import { GroupPanel } from '../ui/GroupPanel'
import { Icon } from '../ui/Icon'
import { SearchField } from '../ui/SearchField'
import { DockHero } from '../ui/DockHero'
import { ContinueGrid } from '../ui/ContinueRow'
import { TitleGrid, LayoutSwitch, type Layout } from './vod/TitleGrid'
import { backend } from '../backend'
import { useStore } from '../lib/store'
import { useNav, openDialog } from '../app/nav'
import { toast, useSettings } from '../app/state'
import { updateSettings } from '../app/actions'
import { isOwnSource } from '@broadcastr/core/lib/util'
import { ARRANGE } from './groups/Arrange'
import { isCategoryKey, type ContinueItem } from '@broadcastr/core/prefs'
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
  const [categories, categoriesComing] = useAsync(() => groupsFor(kind), [version], [])
  // What you were in the middle of is a category of its own, first in the list, while there is any
  const progress = useDataVersion('progress', 'movies', 'series')
  const [unfinished] = useAsync(
    () => backend.continueItems([kind === 'movie' ? 'movie' : 'episode'], CONTINUE_MAX),
    [progress, kind],
    [] as ContinueItem[]
  )
  const groups = useMemo(() => {
    if (!unfinished.length) return categories
    return [{ key: CONTINUE, name: 'Continue watching', count: unfinished.length, icon: 'play' }, ...categories]
  }, [categories, unfinished.length])
  const storeKey = `broadcastr.${kind}Group`
  const [groupKey, setGroupKey] = useState<string | null>(() => localStorage.getItem(storeKey))
  const [sort, setSort] = useSticky<'provider' | 'name' | 'added'>(`${kind}.sort`, 'provider', true)
  // How the titles are laid out: kept on this device (a phone and a TV want different ones), per page
  const [layout, setLayout] = useSticky<Layout>(`${kind}.layout`, 'medium', true)
  const [filter, setFilter] = useSticky(`${kind}.filter`, '')
  const deferredFilter = useDeferredValue(filter)
  const [groupsOpen, setGroupsOpen] = useState(false)
  const known = (key: string) => groups.find((g) => g.key === key)?.key
  // Somewhere to start: where you last were, else your own library, else what's new
  const activeKey = (groupKey && known(groupKey))
    ?? known('mine')
    ?? known('recent')
    ?? categories[0]?.key
    ?? groups[0]?.key
    ?? null
  const continuing = activeKey === CONTINUE
  // Your own titles' matches (title and poster) refresh the list too, in place
  const libArt = useDataVersion('matches')
  const [items, loading] = useAsync(
    // (plots are only sent for the layout that shows them)
    () => activeKey && !continuing ? vodFor(kind, activeKey, sort, layout === 'list') : Promise.resolve([]),
    [activeKey, sort, version, libArt, kind, layout === 'list'],
    []
  )
  // (the categories themselves may still be on their way: until they are here nothing is known to be missing)
  const coming = loading || (categoriesComing && !categories.length)
  const shown = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase()
    return q ? items.filter((i) => i.name.toLowerCase().includes(q)) : items
  }, [items, deferredFilter])
  const resume = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase()
    const name = (it: ContinueItem) => (it.kind === 'movie' ? it.movie : it.series).name.toLowerCase()
    return q ? unfinished.filter((it) => name(it).includes(q)) : unfinished
  }, [unfinished, deferredFilter])
  const groupName = groups.find((g) => g.key === activeKey)?.name ?? ''
  // An IPTV category can join My library (your folders, Plex, Jellyfin and Emby are always in it)
  const libGroups = useSettings((s) => s.libraryGroups)
  const addable = !!activeKey && isCategoryKey(activeKey) && !isOwnSource(activeKey)
  const inLib = !!activeKey && libGroups.includes(activeKey)
  const toggleLib = () => {
    if (!activeKey) return
    void updateSettings({ libraryGroups: inLib ? libGroups.filter((k) => k !== activeKey) : [...libGroups, activeKey] })
    toast(inLib ? `${groupName} is no longer in My library` : `${groupName} added to My library`)
  }

  return (
    <div className="vod-view">
      <GroupPanel
        title="Categories"
        groups={groups}
        selected={activeKey}
        open={groupsOpen}
        onClose={() => setGroupsOpen(false)}
        onAction={(key) => openDialog(key === ARRANGE ? { kind: 'arrange', of: kind } : { kind: 'myGroups', of: kind })}
        loading={categoriesComing && !categories.length}
        onSelect={(k) => {
          setGroupKey(k)
          localStorage.setItem(storeKey, k)
          setGroupsOpen(false)
          setFilter('')
        }}
      />
      <section className="vod-main" data-nav-section="main">
        <DockHero />
        <div className="toolbar" data-nav-group="toolbar">
          <button title="Choose a category" className="btn ghost groups-toggle" onClick={() => setGroupsOpen(true)}>
            <Icon name="menu" size={18} />
            <span>{groupName || 'Categories'}</span>
          </button>
          <h2 className="toolbar-title">
            {groupName} <span className="muted">{(continuing ? resume : shown).length.toLocaleString()}</span>
          </h2>
          <span className="grow" />
          {addable && (
            <button
              className={'btn ghost lib-toggle' + (inLib ? ' on' : '')}
              onClick={toggleLib}
              aria-pressed={inLib}
              title={inLib
                ? 'This category shows under My library. Click to take it out (it stays in its own place).'
                : 'Show this category under My library too, next to your own folders and media servers'}
            >
              <Icon name={inLib ? 'check' : 'plus'} size={16} />
              <span className="lib-toggle-text">{inLib ? 'In My library' : 'Add to My library'}</span>
            </button>
          )}
          <SearchField
            size="small"
            value={filter}
            onChange={setFilter}
            placeholder="Filter"
            label="Filter this category"
          />
          {!continuing && <LayoutSwitch value={layout} onChange={setLayout} />}
          {!continuing && (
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
        </div>
        {continuing
          ? <ContinueGrid items={resume} group={'continue-' + kind} empty="Nothing here matches that filter." />
          : (
            <TitleGrid
              layout={layout}
              items={shown}
              listKey={`${activeKey}|${sort}|${deferredFilter}`}
              category={groupName}
              kind={kind}
              loading={coming}
              empty={coming ? ''
                : groups.length ? 'Nothing in this category.'
                : `No ${kind === 'movie' ? 'movies' : 'series'} yet. Add a source in Settings.`}
            />
          )}
      </section>
    </div>
  )
}

/** The key of the "Continue watching" category, and the most it lists (the latest first) */
const CONTINUE = 'continue'
const CONTINUE_MAX = 60
