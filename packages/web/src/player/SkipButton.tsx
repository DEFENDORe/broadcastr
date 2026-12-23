// The button in the corner of the picture while an intro, a recap or the credits play. It comes by
// itself for a few seconds, and after that with the controls. With a controller it needn't be
// reached for: while it is there by itself, A (a remote's OK) is this button (PlayerFrame's onKey).

import type { SkipKind } from '@broadcastr/core/lib/skips'
import { padMode } from '../input/mode'
import { useStore } from '../lib/store'
import { Icon } from '../ui/Icon'
import { PadKey } from '../ui/ButtonHints'
import { skipNow, skipStore } from './skips'

const LABEL: Record<SkipKind, string> = {
  intro: 'Skip intro',
  recap: 'Skip recap',
  credits: 'Skip credits',
  ad: 'Skip adverts',
}

/** What the button says, while there is one */
export const partLabel = ({ now, next }: Pick<ReturnType<typeof skipStore.get>, 'now' | 'next'>) =>
  now ? next ? 'Next episode' : LABEL[now.kind] : undefined

export function SkipButton () {
  const { now, next, fresh } = useStore(skipStore, (s) => s)
  if (!now) return null
  const label = partLabel({ now, next })
  return (
    <button
      className={'skip-part' + (fresh ? ' fresh' : '')}
      title={label}
      onClick={(e) => { e.stopPropagation(); skipNow() }}
    >
      {padMode() && fresh ? <PadKey button="A" /> : <Icon name="forward" size={18} />}{label}
    </button>
  )
}
