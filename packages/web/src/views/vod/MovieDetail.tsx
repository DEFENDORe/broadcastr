// A movie's page.

import { useState } from 'react'
import { createPortal } from 'react-dom'
import { fmtDuration } from '@broadcastr/core/lib/util'
import { isFinished } from '@broadcastr/core/lib/episodes'
import type { Movie, Progress } from '@broadcastr/core/types'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { backend } from '../../backend'
import {
  useDetails, TitleMeta, Facts, CastRow, Videos, Reviews, RecRow, TmdbCredit, TrailerDialog, PersonDialog,
} from './MediaParts'
import { usePlayer, watching } from '../../player/state'
import { player } from '../../player/controller'
import { Icon } from '../../ui/Icon'
import { Versions } from './Versions'
import { useVersions, usePicked, useArt, useLookAhead } from './hooks'
import { DetailShell, NotYet, TitleBlock, MainButton, FavButton, GroupsButton } from './DetailShell'
import { MatchButton } from './MatchDialog'
import { SeenButton, markSeen } from './Seen'
import { FileLine, useFiles } from './files'

export function MovieDetail ({ id }: { id: string }) {
  const [tries, setTries] = useState(0)
  const [opened, asking] = useAsync(() => backend.movie(id), [id, tries], undefined as Movie | undefined)
  const versions = useVersions('movie', opened)
  const { lead, picked: movie, setPick } = usePicked(id, opened, versions)
  const files = useFiles('movie', movie)
  const progVersion = useDataVersion('progress')
  const [prog] = useAsync(
    () => movie ? backend.progress(movie.id) : Promise.resolve(undefined),
    [movie?.id, progVersion],
    undefined as Progress | undefined
  )
  const art = useArt('movie', lead)
  const d = useDetails('movie', lead)
  // Resume works across versions: use the most recent position from any copy
  const [sharedProg] = useAsync(async () => {
    if (versions.length < 2) return undefined
    const ps = Object.values(await backend.progressMany(versions.map((v) => v.id)))
    return ps.sort((a, b) => b.updated - a.updated)[0]
  }, [id, versions.map((v) => v.id).join(','), progVersion], undefined as Progress | undefined)
  useLookAhead('movie', movie?.id)
  const [video, setVideo] = useState<string | null>(null)
  const [personId, setPersonId] = useState<number | null>(null)
  // Being watched already (in the small player, say), in this copy or another
  const onNow = usePlayer((s) => { const on = watching(s); return on?.kind === 'movie' ? on.movie.id : undefined })
  if (!movie || !lead) return <NotYet asking={asking || !!opened} onAgain={() => setTries((n) => n + 1)} />
  const trailer = d?.videos[0]?.key ?? art?.trailer
  const best = sharedProg && (!prog || sharedProg.updated > prog.updated) ? sharedProg : prog
  const resume = best && best.position > 10 && best.position < best.duration - 30
  const playing = !!onNow && (onNow === movie.id || versions.some((v) => v.id === onNow))
  const playMovie = async () => {
    // Carry the position over from another version
    if (best && best.itemId !== movie.id && resume) {
      await backend.saveProgress({ ...best, itemId: movie.id, title: movie.name }, false)
    }
    player.play({ kind: 'movie', movie }, { mode: 'dock' })
  }
  return (
    <DetailShell
      poster={lead.poster}
      altPoster={art?.poster}
      backdrop={art?.backdrop ?? d?.backdrops[0]}
      name={lead.name}
    >
      <TitleBlock name={lead.name} proper={d?.title ?? art?.title} />
      <TitleMeta item={lead} art={art} d={d} />
      {(d?.overview || art?.plot) && <p className="hero-desc detail-plot">{d?.overview || art?.plot}</p>}
      <div className="row">
        <MainButton
          playing={playing ? 'Full screen' : null}
          play={playMovie}
          title={resume ? 'Carry on from where you stopped' : 'Play from the beginning'}
        >
          {resume ? `Resume (${fmtDuration(best!.position)})` : 'Play'}
        </MainButton>
        {playing && onNow !== movie.id && (
          <button
            className="btn ghost"
            onClick={playMovie}
            title="Carry on in the version chosen below, from where you are"
          >
            <Icon name="play" size={16} />
            Play chosen version
          </button>
        )}
        {resume && (
          <button
            className="btn ghost"
            onClick={async () => {
              await backend.deleteProgress(versions.map((v) => v.id).concat(id))
              player.play({ kind: 'movie', movie }, { mode: 'dock', at: 0 })
            }}
            title="Forget where you stopped and play from the beginning"
          >
            Start over
          </button>
        )}
        {trailer && (
          <button
            className="btn ghost"
            onClick={() => setVideo(trailer)}
            title="Watch the trailer (plays from YouTube)"
          >
            <Icon name="play" size={16} />
            Trailer
          </button>
        )}
        <FavButton id={lead.id} ids={versions.map((v) => v.id)} kind="movie" />
        <GroupsButton
          id={lead.id}
          ids={versions.map((v) => v.id)}
          kind="movie"
          name={d?.title ?? art?.title ?? lead.name}
        />
        <SeenButton
          seen={!!best && isFinished(best)}
          onToggle={() => {
            const seen = !!best && isFinished(best)
            // (seen: said of the copy that plays. Not seen: of every copy, as where one stopped counts for all.)
            void markSeen('movie', seen ? versions.map((v) => v.id).concat(id, movie.id) : [movie.id], !seen)
          }}
        />
        <MatchButton kind="movie" item={lead} copies={versions} matched={!!(art?.tmdbId || d)} />
      </div>
      <FileLine files={files} />
      <Versions kind="movie" item={movie} list={versions} onPick={setPick} />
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
