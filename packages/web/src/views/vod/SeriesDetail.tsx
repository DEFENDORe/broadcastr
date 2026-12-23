// A show's page: its seasons and episodes.

import { useState, useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { carryOnWith, inOrder, seasonsOf } from '@broadcastr/core/lib/episodes'
import { errMsg } from '@broadcastr/core/lib/util'
import type { Series, Episode, Progress } from '@broadcastr/core/types'
import type { EpisodeInfo } from '@broadcastr/core/lib/tmdb'
import { useAsync, useDataVersion } from '../../lib/hooks'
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
import { useVersions, usePicked, useArt, useLookAhead } from './hooks'
import { isWeakPoster } from '../../data/art'
import { DetailShell, NotYet, TitleBlock, MainButton, FavButton, GroupsButton } from './DetailShell'
import { MatchButton } from './MatchDialog'
import { FileLine, nameOf, useFiles } from './files'

export function SeriesDetail ({ id }: { id: string }) {
  const [tries, setTries] = useState(0)
  const [opened, asking] = useAsync(() => backend.series(id), [id, tries], undefined as Series | undefined)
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

  useEffect(() => {
    if (!series) return
    let cancelled = false
    setError(null)
    ;(async () => {
      let cached: Episode[] = []
      try {
        cached = await backend.episodes(series.id)
        if (!cancelled) setEpisodes(cached)
      } catch (e) {
        if (!cancelled) setError(errMsg(e))
        return
      }
      // Xtream: the provider's episode list can change; refresh it in the background
      const src = appStore.get().sources.find((s) => s.id === series.sourceId)
      if (src?.type === 'xtream' && series.seriesId !== undefined) {
        try {
          const fresh = await backend.episodes(series.id, { refresh: true })
          if (!cancelled) setEpisodes(fresh)
        } catch (e) {
          if (!cached.length && !cancelled) setError(errMsg(e))
          else toast('Could not refresh episodes: ' + errMsg(e), 'error')
        }
      }
    })()
    return () => { cancelled = true }
  }, [series])

  // Opening its page is what makes new episodes old: they are marked here for as long as it is open.
  // (asked once the episodes are here, as fetching them may be what finds a new one)
  const [fresh, setFresh] = useState<Set<string>>(() => new Set())
  const copies = versions.map((v) => v.id).join('|')
  useEffect(() => {
    if (!episodes?.length) return
    let live = true
    backend.seriesSeen([...new Set([id, ...copies.split('|')])]).then((list) => {
      if (live && list.length) setFresh((was) => new Set([...was, ...list.map((e) => `${e.season}x${e.episode}`)]))
    }, () => undefined)
    return () => { live = false }
  }, [episodes, copies, id])
  const freshSeasons = useMemo(() => new Set([...fresh].map((k) => Number(k.split('x')[0]))), [fresh])

  const art = useArt('series', lead, [episodes])
  const seasons = useMemo(() => seasonsOf(episodes ?? []), [episodes])
  const activeSeason = season ?? seasons[0] ?? 1
  const list = useMemo(
    () => (episodes ?? []).filter((e) => e.season === activeSeason).sort(inOrder),
    [episodes, activeSeason]
  )
  const d = useDetails('series', lead)
  const tmdbId = d?.tmdbId ?? art?.tmdbId
  const [epInfo] = useAsync(
    () => series && tmdbId
      ? backend.seasonInfo(series.id, tmdbId, activeSeason)
      : Promise.resolve({} as Record<number, EpisodeInfo>),
    [series?.id, tmdbId, activeSeason],
    {} as Record<number, EpisodeInfo>
  )
  const [video, setVideo] = useState<string | null>(null)
  const [personId, setPersonId] = useState<number | null>(null)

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
            playing={playing ? `Full screen · S${playing.season}E${playing.episode}` : null}
            play={() => { if (continueEp) play(continueEp) }}
            title={started
              ? 'Carry on with the episode you were on, or the one after the last you finished'
              : 'Start the show from its first episode'}
          >
            {/* (while one plays, the list it would pick from may still be on its way) */}
            {started && continueEp ? `Continue S${continueEp.season}E${continueEp.episode}` : 'Play first episode'}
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
        <MatchButton kind="series" item={lead} matched={!!(art?.tmdbId || d)} />
      </div>
      <FileLine files={files} />
      <Versions item={series} list={versions} onPick={(v) => { setPick(v); setSeason(null) }} />
      <Facts art={art} d={d} />
      <CastRow cast={d?.cast ?? []} onPerson={setPersonId} />
      {error && <p className="error-text">{error}</p>}
      {episodes === null && !error && <div className="spinner inline" />}
      {seasons.length > 1 && (
        <div className="tabs" role="tablist">
          {seasons.map((s) => (
            <button key={s} className={s === activeSeason ? 'on' : ''} onClick={() => setSeason(s)}>
              {s ? `Season ${s}` : 'Specials'}
              {freshSeasons.has(s) && <span className="badge ep-new">NEW</span>}
            </button>
          ))}
        </div>
      )}
      <div className="episodes">
        {list.map((ep) => {
          const p = progress.get(ep.id)
          const info = epInfo[ep.episode]
          const still = ep.image || info?.still
          const on = marked?.kind === 'episode' && marked.id === ep.id ? marked : null
          return (
            <button
              key={ep.id}
              className={'episode' + (on ? ' playing' : '')}
              data-nav
              onClick={() => play(ep)}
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
                    <span className="ep-num">{ep.episode}</span>
                  </span>
                )
                : <span className="ep-num">{ep.episode}</span>}
              <div className="ep-body">
                <div className="ep-title">
                  {on && <PlayingMark device={on.device} />}
                  {fresh.has(`${ep.season}x${ep.episode}`) && <span className="badge">NEW</span>}
                  {/^(episode|ep\.?)\s*\d+$|^S\d+E\d+/i.test(ep.title) && info?.name ? info.name : ep.title}
                </div>
                {(info?.air || info?.vote) && (
                  <div className="muted small">
                    {[
                      info.air
                        ? new Date(info.air + 'T12:00:00').toLocaleDateString([], {
                          year: 'numeric',
                          month: 'short',
                          day: 'numeric',
                        })
                        : '',
                      info.vote ? '★ ' + info.vote.toFixed(1) : '',
                    ].filter(Boolean).join(' · ')}
                  </div>
                )}
                {(ep.plot || info?.overview) && <div className="ep-plot">{ep.plot || info?.overview}</div>}
                {files[ep.id] && <div className="ep-file">{nameOf(files[ep.id])}</div>}
                {p && (
                  <div className="bar">
                    <div style={{ width: `${Math.min(100, (p.position / p.duration) * 100)}%` }} />
                  </div>
                )}
              </div>
              {ep.duration ? <span className="muted">{Math.round(ep.duration / 60)} min</span> : null}
            </button>
          )
        })}
        {episodes && !episodes.length && !error && <p className="muted">No episodes found.</p>}
      </div>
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
