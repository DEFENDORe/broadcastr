// How playing went lately, for each device (Activity → Logs): how long until a picture, how often none came.

import { useEffect, useState } from 'react'
import { get } from '../../backend/http'

interface PlaySum {
  device: string
  kind: string
  plays: number
  nothing: number
  usual?: number
  slowest?: number
  stops: number
  stopped: number
  hours: number
}

const KINDS: Record<string, string> = {
  live: 'Live TV', catchup: 'Catch-up', movie: 'Movies', episode: 'Episodes', recording: 'Recordings',
}
const secs = (ms?: number) => ms === undefined ? '–' : `${(ms / 1000).toFixed(1)} s`

export function PlaysTable () {
  const [sums, setSums] = useState<PlaySum[] | null>(null)
  useEffect(() => {
    let alive = true
    const load = () => get<PlaySum[]>('/api/admin/playback')
      .then((x) => { if (alive) setSums(x) })
      .catch(() => undefined)
    void load()
    const t = setInterval(load, 30_000)
    return () => { alive = false; clearInterval(t) }
  }, [])
  if (!sums) return null
  return (
    <section className="card-section">
      <div className="section-head"><h3>Playback, last 7 days</h3></div>
      {!sums.length
        ? <p className="muted small">Nothing has been played yet since this is kept.</p>
        : (
          <div className="plays-table">
            <table className="dash">
              <thead>
                <tr>
                  <th>Device</th><th>What</th><th>Played</th><th>No picture</th><th>Usual wait</th>
                  <th>Longest wait</th><th>Stops</th><th>Watched</th>
                </tr>
              </thead>
              <tbody>
                {sums.map((p) => (
                  <tr key={`${p.device} ${p.kind}`}>
                    <td>{p.device}</td>
                    <td>{KINDS[p.kind] ?? p.kind}</td>
                    <td>{p.plays}</td>
                    <td className={p.nothing ? 'bad' : undefined}>{p.nothing}</td>
                    <td>{secs(p.usual)}</td>
                    <td>{secs(p.slowest)}</td>
                    <td>{p.stops ? `${p.stops} (${secs(p.stopped)})` : 0}</td>
                    <td>{p.hours < 1 ? `${Math.round(p.hours * 60)} min` : `${p.hours.toFixed(1)} h`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </section>
  )
}
