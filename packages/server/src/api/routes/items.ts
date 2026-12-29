// What a request names, as what the converter plays: a film or an episode, a recording, a programme from an archive.

import type { Channel, Recording } from '@broadcastr/core/types'
import { HttpError, type Ctx } from '../../http/router'
import type { VodItem } from '../../stream/vodItem'
import type { Api, Services } from './context'

/** A recording, and a programme from a provider's archive, as what they are to the converter: files */
export const recorded = (s: Services, rec: Recording): VodItem => ({
  kind: 'recording',
  id: rec.id,
  title: rec.title,
  input: s.recorder.path(rec),
  local: true,
  sourceId: '',
  ext: 'ts',
  duration: rec.duration ?? ((rec.ended ?? Date.now()) - rec.started) / 1000,
})

export const archived = (ch: Channel, input: string, duration?: number): VodItem => ({
  kind: 'catchup', id: ch.id, title: ch.name, input, local: false, sourceId: ch.sourceId, ext: 'ts', duration,
})

/** With the same checks as Play, so a locked or kids-hidden title can't be fetched by its address either */
export const vodItem = ({ s, checkParental }: Api, ctx: Ctx) => {
  const { kind, id } = ctx.params
  // (any other word was looked up as an episode, and checked as nothing: a locked episode played at /api/vod/x/…)
  if (kind !== 'movie' && kind !== 'episode') throw new HttpError(404, 'Not found')
  checkParental(ctx, kind, id)
  return s.vod.item(kind, id)
}

export const recordingOf = ({ s, checkParental }: Api, ctx: Ctx) => {
  const rec = s.recorder.get(ctx.params.id)
  if (!rec) throw new HttpError(404, 'Recording not found')
  checkParental(ctx, 'recording', rec.id)
  return recorded(s, rec)
}
