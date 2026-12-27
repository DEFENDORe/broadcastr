// In place of a list that could not be fetched: why, and the way to ask again. "Nothing here" is only said once the
// server has answered.

import type { Failure } from '../lib/hooks'
import { Icon } from './Icon'

export function Failed ({ failed, what = 'This', says = `${what} couldn't be loaded.` }: {
  failed: Failure
  /** What it was: "The channels" */
  what?: string
  /** … or all of the sentence, where another suits it better */
  says?: string
}) {
  return (
    <div className="empty-card load-failed" role="alert">
      <Icon name="info" size={36} />
      <p>{says} {failed.why}</p>
      <button className="btn" data-nav data-nav-default onClick={failed.again}>Try again</button>
    </div>
  )
}
