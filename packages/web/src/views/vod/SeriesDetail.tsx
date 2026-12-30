// A show's page: its seasons and episodes.

import { useState, useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { episodeLabel, numberOf, numbersIn } from '@broadcastr/core/lib/episodeNumbers'
import { carryOnWith, inOrder, isFinished, seasonsOf } from '@broadcastr/core/lib/episodes'
import { errMsg } from '@broadcastr/core/lib/util'
import type { Series, Episode, Progress } from '@broadcastr/core/types'
import type { EpisodeInfo } from '@broadcastr/core/lib/tmdb'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { alike } from '../../lib/alike'
import { backend } from '../../backend'
import { usePlaying } from '../../app/playing'
import { appStore, toast } from '../../app/state'
import {
  useDetails, TitleMeta, Facts, CastRow, Videos, Reviews, RecRow, TmdbCredit, TrailerDialog, PersonDialog,
} from './MediaParts'
import { usePlayer, watching } from '../../player/state'
import { player } from '../../player/controller'
import { Icon } from '../../ui/Icon'
import { PlayingMark } from '../../ui/PlayingMark'
import { Versions } from './Versions'
import { imageUrl } from '../../ui/imageUrl'
import { useTitle, useVersions, usePicked, useArt, useLookAhead } from './hooks'
import { isWeakPoster } from '../../data/art'
import { DetailShell, NotYet, TitleBlock, MainButton, FavButton, GroupsButton } from './DetailShell'
import { MatchButton } from './MatchDialog'
import { SeenButton, SeenEye, markSeen } from './Seen'
import { nameOf, useFiles } from './files'

export function SeriesDetail ({ id }: { id: string }) {
  const [tries, setTries] = useState(0)
  const [opened, asking] = useTitle<Series>('series', id, tries)
  const versions = useVersions('series', opened)
  const { lead, picked: series, setPick } = usePicked(id, opened, versions)
  const files = useFiles('series', series)
  const [episodes, setEpisodes] = useState<Episode[] | null>(null)
  const [season, setSeason] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const progVersion = useDataVersion('progress')
  const [progress] = useAsync(async () => {
    if (!episodes?.length) return new Map<string, Progress>()
    const ps = await backend.progressMany(episodes.map((e) => e.id))
    return new Map(Object.values(ps).map((p) => [p.itemId, p]))
  }, [episodes, progVersion], new Map<string, Progress>())

  // How often the provider was asked: its answer may bring the show's details along, also with the same episodes
  const [looked, setLooked] = useState(0)
  const take = (list: Episode[]) => setEpisodes((was) => (alike(was, list) ? was : list))
  // (a provider says when a show changed: read in again while its page is open, it is asked for the episodes)
  const changedAt = series?.sourceId.startsWith('lib:') ? undefined : series?.added
  useEffect(() => {
    if (!series) return
    let cancelled = false
    setError(null)
    ;(async () => {
      let cached: Episode[] = []
      try {
        cached = await backend.episodes(series.id)
        if (!cancelled) take(cached)
      } catch (e) {
        // (the episodes that were listed are those of the copy before this one)
        if (!cancelled) { setError(errMsg(e)); setEpisodes(null) }
        return
      }
      // (the page was left, or shows another copy: the provider isn't asked for a list nobody waits for)
      if (cancelled) return
      // Xtream: the provider's episode list can change; refresh it in the background
      const src = appStore.get().sources.find((s) => s.id === series.sourceId)
      if (src?.type === 'xtream' && series.seriesId !== undefined) {
        try {
          const fresh = await backend.episodes(series.id, { refresh: true })
          if (!cancelled) { take(fresh); setLooked((n) => n + 1) }
        } catch (e) {
          if (cancelled) return
          if (!cached.length) setError(errMsg(e))
          else toast('Could not refresh episodes: ' + errMsg(e), 'error')
        }
      }
    })()
    return () => { cancelled = true }
    // By its id, not the object: once its copies are known the show is another object with the same id. Run again
    // for that, it asked the provider twice, and each answer takes the show's episodes out and puts them in again.
  }, [series?.id, changedAt]) // eslint-disable-line react-hooks/exhaustive-deps

  // Others were found while the page is open (a folder has a new one, an import, another device asked): they join
  // the list where it is. Only what the server has is read here: asking the provider is what it was told of.
  const epVersion = useDataVersion('episodes')
  const heard = useRef(epVersion)
  useEffect(() => {
    if (!series || heard.current === epVersion) return
    heard.current = epVersion
    let here = true
    backend.episodes(series.id).then((l) => { if (here) { take(l); setError(null) } }).catch(() => undefined)
    return () => { here = false }
  }, [series?.id, epVersion]) // eslint-disable-line react-hooks/exhaustive-deps

  // Opening its page is what makes new episodes old: they are marked here for as long as it is open.
  // (asked once the episodes are here, as fetching them may be what finds a new one)
  const [fresh, setFresh] = useState<Set<string>>(() => new Set())
  const copies = versions.map((v) => v.id).join('|')
  // Every answer is kept, also one overtaken by the episodes coming again: what the server has told it forgets,
  // so the next answer no longer has it. (The page is this show's alone: no answer here is another show's.)
  useEffect(() => {
    if (!episodes?.length) return
    backend.seriesSeen([...new Set([id, ...copies.split('|')])]).then((list) => {
      if (list.length) setFresh((was) => new Set([...was, ...list.map((e) => `${e.season}x${e.episode}`)]))
    }, () => undefined)
  }, [episodes, copies, id])
  const freshSeasons = useMemo(() => new Set([...fresh].map((k) => Number(k.split('x')[0]))), [fresh])

  const art = useArt('series', lead, [episodes, looked])
  const seasons = useMemo(() => seasonsOf(episodes ?? []), [episodes])
  const activeSeason = season !== null && seasons.includes(season) ? season : seasons[0] ?? 1
  // (the one it opened with stays open, also when an earlier one is added to the show)
  useEffect(() => { if (seasons.length) setSeason((was) => was ?? seasons[0]) }, [seasons])
  const list = useMemo(
    () => (episodes ?? []).filter((e) => e.season === activeSeason).sort(inOrder),
    [episodes, activeSeason]
  )
  const d = useDetails('series', lead)
  const tmdbId = d?.tmdbId ?? art?.tmdbId
  const [seasonInfo] = useAsync(
    async () => ({
      season: activeSeason,
      info: series && tmdbId
        ? await backend.seasonInfo(series.id, tmdbId, activeSeason)
        : {} as Record<number, EpisodeInfo>,
    }),
    // (a new episode's name and picture)
    [series?.id, tmdbId, activeSeason, list.map((e) => e.episode).join()],
    { season: -1, info: {} as Record<number, EpisodeInfo> }
  )
  // (the last season's answer is kept until this one's comes: its stills, dates and names are not these episodes')
  const epInfo: Record<number, EpisodeInfo> = seasonInfo.season === activeSeason ? seasonInfo.info : {}
  const [video, setVideo] = useState<string | null>(null)
  const [personId, setPersonId] = useState<number | null>(null)
  /** Seen to the end, as the tick at the end of its line says */
  const seen = (ep: Episode) => { const p = progress.get(ep.id); return !!p && isFinished(p) }
  const allSeen = list.length > 0 && list.every(seen)

  const { episode: continueEp, started } = useMemo(
    () => carryOnWith(episodes ?? [], progress) ?? { episode: undefined, started: false },
    [episodes, progress]
  )
  useLookAhead('episode', continueEp?.id)

  const onNow = usePlayer((s) => { const on = watching(s); return on?.kind === 'episode' ? on : null })
  // (marked in the list, also when it plays on another device)
  const marked = usePlaying()
  if (!series || !lead) return <NotYet asking={asking || !!opened} onAgain={() => setTries((n) => n + 1)} />
  const play = (ep: Episode) => player.open({ kind: 'episode', episode: ep, series }, { mode: 'dock' })
  const playing = onNow && (onNow.series.id === series.id || versions.some((v) => v.id === onNow.series.id))
    ? onNow.episode
    : null

  return (
    <DetailShell
      poster={isWeakPoster('series', lead) && art?.poster ? art.poster : lead.poster}
      altPoster={art?.poster}
      backdrop={art?.backdrop ?? d?.backdrops[0]}
      name={lead.name}
    >
      <TitleBlock name={lead.name} proper={d?.title ?? art?.title} />
      <TitleMeta
        item={lead}
        art={art}
        d={d}
        extra={seasons.length ? [`${seasons.length} season${seasons.length === 1 ? '' : 's'}`] : []}
      />
      {(d?.overview || lead.plot || series.plot || art?.plot) && (
        <p className="hero-desc detail-plot">{d?.overview || lead.plot || series.plot || art?.plot}</p>
      )}
      <div className="row">
        {(playing || continueEp) && (
          <MainButton
            playing={playing ? `Full screen · ${episodeLabel(playing)}` : null}
            play={() => { if (continueEp) play(continueEp) }}
            title={started
              ? 'Carry on with the episode you were on, or the one after the last you finished'
              : 'Start the show from its first episode'}
          >
            {/* (while one plays, the list it would pick from may still be on its way) */}
            {started && continueEp ? `Continue ${episodeLabel(continueEp)}` : 'Play first episode'}
          </MainButton>
        )}
        {(d?.videos[0]?.key ?? art?.trailer) && (
          <button
            className="btn ghost"
            onClick={() => setVideo(d?.videos[0]?.key ?? art!.trailer!)}
            title="Watch the trailer (plays from YouTube)"
          >
            <Icon name="play" size={16} />
            Trailer
          </button>
        )}
        <FavButton id={lead.id} ids={versions.map((v) => v.id)} kind="series" />
        <GroupsButton
          id={lead.id}
          ids={versions.map((v) => v.id)}
          kind="series"
          name={d?.title ?? art?.title ?? lead.name}
        />
        <MatchButton kind="series" item={lead} copies={versions} matched={!!(art?.tmdbId || d)} />
      </div>
      <Versions kind="series" item={series} list={versions} onPick={(v) => { setPick(v); setSeason(null) }} />
      {error && <p className="error-text">{error}</p>}
      {episodes === null && !error && <div className="spinner inline" />}
      {/* (one line: with the seasons and this under each other, an episode was two presses further down) */}
      {list.length > 0 && (
        <div className="ep-head">
          {seasons.length > 1 && (
            <div className="tabs" role="tablist">
              {seasons.map((s) => (
                <button
                  key={s} role="tab" aria-selected={s === activeSeason}
                  className={s === activeSeason ? 'on' : ''} onClick={() => setSeason(s)}
                >
                  {s ? `Season ${s}` : 'Specials'}
                  {freshSeasons.has(s) && <span className="badge ep-new">NEW</span>}
                </button>
              ))}
            </div>
          )}
          <SeenButton
            seen={allSeen}
            what={seasons.length > 1 ? 'the season' : 'all episodes'}
            onToggle={() => void markSeen('episode', list.map((e) => e.id), !allSeen)}
          />
        </div>
      )}
      <div className="episodes">
        {list.map((ep) => {
          const p = progress.get(ep.id)
          const info = epInfo[ep.episode]
          const still = ep.image || info?.still
          const on = marked?.kind === 'episode' && marked.id === ep.id ? marked : null
          // (a file with two has both their names)
          const named = numbersIn(ep).map((n) => epInfo[n]?.name).filter(Boolean).join(' / ')
          const name = /^(episode|ep\.?)\s*\d+(-\d+)?$|^S\d+E\d+/i.test(ep.title) && named ? named : ep.title
          const toggle = () => void markSeen('episode', [ep.id], !seen(ep))
          return (
            <div key={ep.id} className={'ep-line' + (on ? ' playing' : '')}>
            <button
              className="episode"
              data-nav
              onClick={() => play(ep)}
              // (a controller's X, or a remote's OK held down: seen or not, without leaving the line)
              onKeyDown={(e) => {
                if (e.key !== 'i' && e.key !== 'ContextMenu') return
                e.preventDefault()
                e.stopPropagation()
                toggle()
              }}
            >
              {still
                ? (
                  <span className="ep-still">
                    <img
                      src={imageUrl(still, 220)}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={(e) => { (e.currentTarget.parentElement as HTMLElement).classList.add('broken') }}
                    />
                    <span className="ep-num">{numberOf(ep)}</span>
                  </span>
                )
                : <span className="ep-num">{numberOf(ep)}</span>}
              <div className="ep-body">
                <div className="ep-title">
                  {on && <PlayingMark device={on.device} />}
                  {fresh.has(`${ep.season}x${ep.episode}`) && <span className="badge">NEW</span>}
                  {name}
                </div>
                {(ep.duration || info?.air || info?.vote) && (
                  <div className="muted small">
                    {[
                      ep.duration ? `${Math.round(ep.duration / 60)} min` : '',
                      info?.air
                        ? new Date(info.air + 'T12:00:00').toLocaleDateString([], {
                          year: 'numeric',
                          month: 'short',
                          day: 'numeric',
                        })
                        : '',
                      info?.vote ? '★ ' + info.vote.toFixed(1) : '',
                    ].filter(Boolean).join(' · ')}
                  </div>
                )}
                {(ep.plot || info?.overview) && <div className="ep-plot">{ep.plot || info?.overview}</div>}
                {files[ep.id] && <div className="ep-file">{nameOf(files[ep.id])}</div>}
                {p && !seen(ep) && (
                  <div className="bar">
                    <div style={{ width: `${Math.min(100, (p.position / p.duration) * 100)}%` }} />
                  </div>
                )}
              </div>
            </button>
            <SeenEye seen={seen(ep)} name={`Episode ${numberOf(ep)}, ${name}`} onToggle={toggle} />
            </div>
          )
        })}
        {episodes && !episodes.length && !error && <p className="muted">No episodes found.</p>}
      </div>
      {/* (what somebody comes here for is the episodes: who is in it comes after them) */}
      <Facts art={art} d={d} />
      <CastRow cast={d?.cast ?? []} onPerson={setPersonId} />
      <Videos d={d} onPlay={setVideo} />
      <Reviews reviews={d?.reviews ?? []} />
      <RecRow title="More like this" recs={d?.recs ?? []} />
      <TmdbCredit d={d} />
      {video && createPortal(<TrailerDialog videoKey={video} onClose={() => setVideo(null)} />, document.body)}
      {personId !== null
        && createPortal(<PersonDialog id={personId} onClose={() => setPersonId(null)} />, document.body)}
    </DetailShell>
  )
}
