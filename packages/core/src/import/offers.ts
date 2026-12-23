// What an Xtream provider offers: catch-up, films, its own guide, stream formats. Read from what it
// says about itself, so it is the provider's word and not a promise. Numbers are for everything it
// has, before the language filter takes anything out.

import type { ProviderOffers, Source } from '../types'
import { isSeparator } from '../lib/contentFilter'
import { toArray, type XtreamAuth, type XtreamLive } from './xtream'

const num = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : undefined }
const yes = (v: unknown) => v === true || String(v) === '1'

/** Days of catch-up on a channel (undefined: none, or none that says how far back it goes) */
export const archiveDaysOf = (s: Pick<XtreamLive, 'tv_archive' | 'tv_archive_duration'>) =>
  num(s.tv_archive) ? num(s.tv_archive_duration) || undefined : undefined

/** The account behind a login: when it ends, how many streams it plays, whether it is a trial */
export function accountOf (auth: XtreamAuth): NonNullable<Source['account']> {
  const ui = auth.user_info ?? {}
  const ends = num(ui.exp_date)
  return {
    status: ui.status,
    expires: ends ? ends * 1000 : undefined,
    maxConnections: num(ui.max_connections),
    activeConnections: num(ui.active_cons),
    ...(yes(ui.is_trial) ? { trial: true } : {}),
  }
}

const FORMATS = ['ts', 'm3u8', 'rtmp']
/** The live formats the login may ask for (undefined: it doesn't say) */
export function formatsOf (auth: XtreamAuth): string[] | undefined {
  const listed = toArray<unknown>(auth.user_info?.allowed_output_formats).map((f) => String(f).toLowerCase())
  const known = FORMATS.filter((f) => listed.includes(f))
  return known.length ? known : undefined
}

/** Counts the channels, and how many have catch-up and a place in the provider's guide */
export function liveOffers (list: unknown): NonNullable<ProviderOffers['live']> {
  const seen = new Set<unknown>()
  const out = { channels: 0, guide: 0, catchup: 0, catchupDays: 0 }
  for (const s of toArray<XtreamLive>(list)) {
    // (some providers put headings between their channels, as channels: "##### SPORTS #####")
    // (and an error may come as an object of something else entirely)
    if (s?.stream_id === undefined || seen.has(s.stream_id) || isSeparator(String(s.name ?? ''))) continue
    seen.add(s.stream_id)
    out.channels++
    if (s.epg_channel_id) out.guide++
    const days = archiveDaysOf(s)
    if (!days || days < 0) continue
    out.catchup++
    out.catchupDays = Math.max(out.catchupDays, days)
  }
  return out
}
