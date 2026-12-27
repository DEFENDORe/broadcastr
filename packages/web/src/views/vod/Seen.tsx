// Seen or not, said by hand: the tick at the end of an episode's line, and the button of a film or of a season.
// For what was watched somewhere else, and for what only looks watched because somebody skipped to its end.

import type { Progress } from '@broadcastr/core/types'
import { errMsg } from '@broadcastr/core/lib/util'
import { backend } from '../../backend'
import { toast } from '../../app/state'
import { Icon } from '../../ui/Icon'

/** Says so on the server; whatever shows how far somebody got hears of it by itself (`progress`) */
export async function markSeen (kind: Progress['kind'], ids: string[], seen: boolean) {
  try { await backend.markWatched(kind, ids, seen) } catch (e) { toast(errMsg(e), 'error') }
}

/** The round tick at the end of an episode's line: a press says the other */
export function SeenTick ({ seen, name, onToggle }: { seen: boolean, name: string, onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={seen}
      className="ep-tick"
      aria-label={`${name}: ${seen ? 'watched' : 'not watched'}`}
      title={seen ? 'Watched. Press to mark it as not watched.' : 'Mark as watched'}
      onClick={onToggle}
    >
      <span className={'vers-check' + (seen ? ' on' : '')} aria-hidden><Icon name="check" size={14} /></span>
    </button>
  )
}

/** The same for a whole film, or for all the episodes listed. `what`: "season", "all", or nothing for a film. */
export function SeenButton ({ seen, what, onToggle }: { seen: boolean, what?: string, onToggle: () => void }) {
  return (
    <button
      className={'btn ghost' + (seen ? ' on' : '')}
      aria-pressed={seen}
      onClick={onToggle}
      title={seen
        ? 'Marked as watched. Press to mark it as not watched: where you stopped is forgotten too.'
        : 'Say that you have seen it, here or somewhere else'}
    >
      <Icon name="check" size={16} />
      {seen ? (what ? `Watched ${what}` : 'Watched') : `Mark ${what ? what + ' ' : ''}as watched`}
    </button>
  )
}
