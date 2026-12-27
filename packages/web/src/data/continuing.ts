// What somebody can go on with (a film, an episode, a recording): what it is called, how much is left, and playing it.

import type { ContinueItem } from '@broadcastr/core/prefs'
import type { Recording } from '@broadcastr/core/types'
import { canResume } from '@broadcastr/core/lib/recordings'
import { fmtDuration } from '@broadcastr/core/lib/util'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import { isCouch } from '../input/couch'
import { player } from '../player/controller'

export const idOf = (it: ContinueItem) =>
  it.kind === 'movie' ? it.movie.id : it.kind === 'episode' ? it.series.id : it.recording.id
export const nameOf = (it: ContinueItem) =>
  it.kind === 'recording' ? it.recording.title : displayTitle((it.kind === 'movie' ? it.movie : it.series).name)

/** "25 min left"; '' for an episode not begun yet */
export const leftOf = ({ progress: p }: ContinueItem) =>
  p ? `${fmtDuration(Math.max(0, p.duration - p.position))} left` : ''

/** Goes on with it (the server knows where in a film or an episode; of a recording it is said here) */
export function carryOn (it: ContinueItem) {
  if (it.kind === 'movie') player.open({ kind: 'movie', movie: it.movie }, { mode: 'dock' })
  else if (it.kind === 'episode') {
    player.open({ kind: 'episode', episode: it.episode, series: it.series }, { mode: 'dock' })
  } else playRecording({ ...it.recording, progress: it.progress })
}

/** `at`: from there (seconds); left out, from where it was left */
export function playRecording (recording: Recording, at?: number) {
  const { progress } = recording
  const from = at ?? (canResume(progress) ? Math.floor(progress.position) : undefined)
  const item = { kind: 'recording' as const, recording }
  const opts = { mode: isCouch() ? 'full' as const : 'mini' as const, at: from }
  // (from the beginning also when it plays already: it goes there)
  if (at === undefined) player.open(item, opts); else void player.play(item, opts)
}

/** How long it lasts, for asking what TMDB knows of what was on */
export function minutesOf (r: Recording) {
  const { programmeStart: start, programmeStop: stop } = r
  return Math.round((start && stop ? stop - start : (r.duration ?? 0) * 1000) / 60_000)
}
