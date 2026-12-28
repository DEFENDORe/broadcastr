// Recordings: what is recorded, what is coming up, and the series being recorded.

import { useAsync, useDataVersion } from '../lib/hooks'
import { recordingsTab, useRecordingsTab } from '../app/nav'
import { useShoulders } from '../input/gamepad'
import { Upcoming } from './recordings/RemindersView'
import { RecordingList } from './recordings/RecordingList'
import { SeriesRules } from './recordings/SeriesRules'
import { backend } from '../backend'

export function RecordingsView () {
  const tab = useRecordingsTab()
  // A controller's LB / RB step through the tabs
  useShoulders((by) => {
    const tabs = ['recorded', 'upcoming', 'series'] as const
    const next = tabs[tabs.indexOf(tab) + by]
    if (next) recordingsTab.set(next)
  })
  const schedVersion = useDataVersion('schedules')
  const [waiting] = useAsync(
    async () => (await backend.schedules()).filter((s) => s.status === 'pending').length,
    [schedVersion],
    0
  )
  return (
    <div className="page rec-page">
      <div className="section-head" data-nav-group="toolbar">
        <h1>Recordings</h1>
        <div className="seg" role="tablist" aria-label="Recordings">
          <button
            title="Finished recordings, and any in progress"
            role="tab"
            aria-selected={tab === 'recorded'}
            className={tab === 'recorded' ? 'on' : ''}
            onClick={() => recordingsTab.set('recorded')}
          >
            Recorded
          </button>
          <button
            title="Recordings and reminders that are set, and what has just finished"
            role="tab"
            aria-selected={tab === 'upcoming'}
            className={tab === 'upcoming' ? 'on' : ''}
            onClick={() => recordingsTab.set('upcoming')}
          >
            Coming up
            {waiting > 0 && <span className="count-pill">{waiting}</span>}
          </button>
          <button
            title="Rules that record every new episode of a programme"
            role="tab"
            aria-selected={tab === 'series'}
            className={tab === 'series' ? 'on' : ''}
            onClick={() => recordingsTab.set('series')}
          >
            Series
          </button>
        </div>
      </div>
      {tab === 'recorded' ? <RecordingList /> : tab === 'upcoming' ? <Upcoming /> : <SeriesRules />}
    </div>
  )
}
