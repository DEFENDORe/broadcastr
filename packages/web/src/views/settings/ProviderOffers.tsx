// What an IPTV provider offers, in a glance: catch-up, films, its own guide, what can be paused and
// recorded. In the first-run guide while choosing what to load, and in a source's dialog.

import { useEffect, useState } from 'react'
import type { Source } from '@broadcastr/core/types'
import { backend } from '../../backend'
import { errMsg } from '@broadcastr/core/lib/util'
import { Icon } from '../../ui/Icon'

type Offers = NonNullable<Source['offers']>
type State = 'yes' | 'no' | 'unknown'
interface Item { title: string, state: State, text: string }

const n = (v: number, one: string, many = one + 's') => `${v.toLocaleString()} ${v === 1 ? one : many}`

/** "catch-up up to 7 days back", for the list of sources */
export const catchupText = (live: NonNullable<Offers['live']>) => `catch-up up to ${n(live.catchupDays, 'day')} back`

function library (title: string, what: string, has: Offers['movies']): Item {
  if (!has) return { title, state: 'unknown', text: "It didn't say." }
  if (has.total) return { title, state: 'yes', text: `${has.total.toLocaleString()} ${what}` }
  return has.total === undefined && has.groups
    ? { title, state: 'yes', text: `In ${n(has.groups, 'group')}` }
    : { title, state: 'no', text: 'None' }
}

function itemsOf (account: Source['account'], { live, movies, series, formats }: Offers): Item[] {
  const items: Item[] = []
  const streams = account?.maxConnections
  items.push(streams
    ? { title: 'Streams at once', state: 'yes', text: `${streams}. Everyone on the same channel shares one.` }
    : {
      title: 'Streams at once',
      state: 'unknown',
      text: "It didn't say, so broadcastr keeps to one. You can set it yourself.",
    })
  if (!live) {
    items.push({ title: 'Catch-up', state: 'unknown', text: 'Its channel list could not be read.' })
  } else {
    items.push({
      title: 'Live channels',
      state: live.channels ? 'yes' : 'no',
      text: live.channels ? n(live.channels, 'channel') : 'None',
    })
    items.push(live.catchup
      ? {
        title: 'Catch-up',
        state: 'yes',
        text: `On ${n(live.catchup, 'channel')}, up to ${n(live.catchupDays, 'day')} back`,
      }
      : { title: 'Catch-up', state: 'no', text: 'Not offered. Pause, rewind and recording are separate.' })
    items.push(live.guide
      ? { title: 'TV guide', state: 'yes', text: `${n(live.guide, 'channel')} linked to its guide` }
      : { title: 'TV guide', state: 'no', text: 'No channels linked to one. You can add a free guide.' })
  }
  items.push(library('Movies', 'movies', movies), library('Series', 'series', series))
  // The server's buffer, and so pausing and recording, is made from MPEG-TS
  items.push(!formats
    ? { title: 'Pause, rewind, record', state: 'unknown', text: "It didn't say which formats it sends. Most can." }
    : formats.includes('ts')
      ? { title: 'Pause, rewind, record', state: 'yes', text: 'It sends MPEG-TS, which these need.' }
      : { title: 'Pause, rewind, record', state: 'no', text: "It doesn't list MPEG-TS, which these need." })
  return items
}

const ICON: Record<State, string> = { yes: 'check', no: 'close', unknown: 'info' }
const SAID: Record<State, string> = { yes: 'Yes', no: 'No', unknown: 'Not known' }

export function OffersPanel ({ account, offers }: { account: Source['account'], offers: Offers }) {
  const ends = account?.expires ? `${account.trial ? 'Trial' : 'Account'} until ${new Date(account.expires).toLocaleDateString()}`
    : account?.trial ? 'Trial account'
    : ''
  return (
    <div className="offers">
      <div className="offers-head">
        <b>What your provider offers</b>
        {ends && <span className="muted small">{ends}</span>}
      </div>
      <ul>
        {itemsOf(account, offers).map((i) => (
          <li key={i.title} className={i.state}>
            <span className="offers-mark" role="img" aria-label={SAID[i.state]}>
              <Icon name={ICON[i.state]} size={14} />
            </span>
            <span><b>{i.title}</b><small className="muted">{i.text}</small></span>
          </li>
        ))}
      </ul>
      <p className="muted small">As your provider reports it, in all languages.</p>
    </div>
  )
}

/** Asks the provider now. A long channel list can take a while: nothing has to wait for it. */
export function AskedOffers ({ source }: { source: Source }) {
  const [found, setFound] = useState<Pick<Source, 'account' | 'offers'> | null>(null)
  const [problem, setProblem] = useState('')
  const { server, username, password } = source
  useEffect(() => {
    const gone = new AbortController()
    setFound(null)
    setProblem('')
    backend.providerOffers({ ...source, server, username, password }, gone.signal).then(
      (f) => { if (!gone.signal.aborted) setFound(f) },
      (e) => { if (!gone.signal.aborted) setProblem(errMsg(e)) },
    )
    return () => gone.abort()
    // Only another login is another question (picking languages changes the source too)
  }, [server, username, password])
  if (found?.offers) return <OffersPanel account={found.account} offers={found.offers} />
  return (
    <div className={'offers' + (problem ? '' : ' asking')} role="status">
      <div className="offers-head"><b>What your provider offers</b></div>
      <p className="muted small">
        {problem ? `This could not be checked: ${problem}` : 'Asking your provider… You can carry on meanwhile.'}
      </p>
    </div>
  )
}
