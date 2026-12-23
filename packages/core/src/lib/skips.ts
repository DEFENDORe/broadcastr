// The parts of a film or an episode people skip: the intro, the recap, the credits, adverts.
// Nothing here looks for them in the picture or the sound. Plex, Jellyfin and Emby have done that
// for what is on them, and some files name their chapters; this reads what they say, and leaves out
// whatever can't be right. No button at all is better than one that skips the wrong thing.

export type SkipKind = 'intro' | 'recap' | 'credits' | 'ad'
export interface Skip {
  kind: SkipKind
  /** Seconds from the start */
  from: number
  to: number
  /** Credits with nothing after them: skipping them is being finished */
  last?: boolean
}

/** Shorter than this isn't worth a button (s) */
const SHORT = 3
/** Longer than this isn't what it says it is (s) */
const LONG: Record<SkipKind, number> = { intro: 240, recap: 300, ad: 900, credits: 1800 }
/** Credits that stop this close to the end have nothing after them (s) */
const END = 8

export function tidySkips (found: Skip[], duration?: number): Skip[] {
  const out: Skip[] = []
  for (const f of [...found].sort((a, b) => a.from - b.from)) {
    const from = Math.max(0, f.from)
    const to = Math.min(f.to, duration || Infinity)
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue
    if (to - from < SHORT || to - from > LONG[f.kind]) continue
    if (duration && f.kind === 'credits' && from < duration / 2) continue
    if (out.length && from < out[out.length - 1].to) continue
    out.push({
      kind: f.kind,
      from,
      to,
      ...(f.kind === 'credits' && duration && duration - to <= END ? { last: true } : {}),
    })
  }
  return out
}

const PLEX: Record<string, SkipKind> = { intro: 'intro', credits: 'credits', commercial: 'ad' }
export interface PlexMarker { type?: string, startTimeOffset?: number, endTimeOffset?: number }
export const plexSkips = (markers: PlexMarker[] = []): Skip[] => markers.flatMap((m) => {
  const kind = PLEX[m.type ?? '']
  return kind ? [{ kind, from: Number(m.startTimeOffset) / 1000, to: Number(m.endTimeOffset) / 1000 }] : []
})

const TICKS = 10_000_000
const JELLYFIN: Record<string, SkipKind> = { Intro: 'intro', Recap: 'recap', Outro: 'credits', Commercial: 'ad' }
export interface JellyfinSegment { Type?: string, StartTicks?: number, EndTicks?: number }
export const jellyfinSkips = (segments: JellyfinSegment[] = []): Skip[] => segments.flatMap((s) => {
  const kind = JELLYFIN[s.Type ?? '']
  return kind ? [{ kind, from: Number(s.StartTicks) / TICKS, to: Number(s.EndTicks) / TICKS }] : []
})

/** Emby marks moments among the chapters, not stretches: credits run to the end */
export interface EmbyChapter { MarkerType?: string, StartPositionTicks?: number }
export function embySkips (chapters: EmbyChapter[] = [], duration?: number): Skip[] {
  const at = (type: string) => {
    const c = chapters.find((x) => x.MarkerType === type)
    return c ? Number(c.StartPositionTicks ?? 0) / TICKS : undefined
  }
  const out: Skip[] = []
  const start = at('IntroStart'), end = at('IntroEnd'), credits = at('CreditsStart')
  if (start !== undefined && end !== undefined) out.push({ kind: 'intro', from: start, to: end })
  if (credits !== undefined && duration) out.push({ kind: 'credits', from: credits, to: duration })
  return out
}

/**
 * A file's own chapters, when they are named. (A film's "Opening credits" often run over the film itself: only
 * episodes have an intro to skip.)
 */
const NAMES: [SkipKind, RegExp, episodesOnly: boolean][] = [
  [
    'intro',
    /^(intro|introduction|opening|op|opening (credits|theme|titles?)|title sequence|main titles?|theme( song)?)$/i,
    true,
  ],
  ['recap', /^(recap|previously( on .*)?)$/i, true],
  ['credits', /^((end|ending|closing) (credits|titles?|theme)|credits|ending|ed|outro)$/i, false],
]
export interface FileChapter { start_time?: string, end_time?: string, tags?: { title?: string } }
export const chapterSkips = (chapters: FileChapter[] = [], episode = true): Skip[] => chapters.flatMap((c) => {
  const name = c.tags?.title?.trim() ?? ''
  const hit = NAMES.find(([, names, only]) => names.test(name) && (episode || !only))
  return hit ? [{ kind: hit[0], from: Number(c.start_time), to: Number(c.end_time) }] : []
})
