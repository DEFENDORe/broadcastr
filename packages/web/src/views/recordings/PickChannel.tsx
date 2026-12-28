// The channel something is recorded from: the one that is chosen, or a box to look for one.

import { useState } from 'react'
import type { Channel } from '@broadcastr/core/types'
import { useAsync } from '../../lib/hooks'
import { backend } from '../../backend'

const NONE: Channel[] = []

/** `any`: it may be left open, for every channel */
export function PickChannel ({ name, onPick, any }: {
  name?: string
  onPick: (c: Channel | undefined) => void
  any?: boolean
}) {
  const [query, setQuery] = useState('')
  const [found, looking] = useAsync(
    async () => (query.trim().length >= 2 ? (await backend.search(query)).channels.slice(0, 12) : NONE),
    [query],
    NONE
  )
  if (name) {
    return (
      <div className="pc-chosen">
        <small>Channel</small>
        <div className="row nowrap">
          <b className="grow">{name}</b>
          <button className="btn ghost small" onClick={() => onPick(undefined)}>
            {any ? 'Any channel' : 'Change'}
          </button>
        </div>
      </div>
    )
  }
  return (
    <>
      <label>
        Channel
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={any ? 'Any channel (type to pick one)' : 'Type part of its name'}
        />
      </label>
      {found.length > 0 && (
        <div className="menu inline">
          {found.map((c) => (
            <button key={c.id} onClick={() => { onPick(c); setQuery('') }}>
              {c.name} <span className="muted small">· {c.group}</span>
            </button>
          ))}
        </div>
      )}
      {!found.length && !looking && query.trim().length >= 2 && (
        <p className="muted small">No channel is called “{query.trim()}”.</p>
      )}
    </>
  )
}
