// Settings → Sports: a league's teams, to say which are your favourites. Their games come first on the Sports page.

import { useMemo, useState } from 'react'
import { leagueById } from '@broadcastr/core/sports/espn'
import { teamKey, type TeamPick } from '@broadcastr/core/sports/teams'
import { errMsg } from '@broadcastr/core/lib/util'
import { useAsync } from '../../lib/hooks'
import { settingsStore, useSettings } from '../../app/state'
import { updateSettings } from '../../app/actions'
import { closeDialog } from '../../app/nav'
import { backend } from '../../backend'
import { CloseX } from '../../ui/CloseX'
import { TeamLogo } from '../../ui/Logo'
import { SearchField } from '../../ui/SearchField'
import { Toggle } from './parts'

export function TeamsDialog ({ league }: { league: string }) {
  const chosen = useSettings((s) => s.sportsTeams)
  const [typed, setTyped] = useState('')
  const [{ teams, problem }, loading] = useAsync<{ teams: TeamPick[], problem?: string }>(
    () => backend.sportsTeams(league).then((t) => ({ teams: t }), (e) => ({ teams: [], problem: errMsg(e) })),
    [league],
    { teams: [] }
  )
  // Those chosen before come first; where they are now, they stay while somebody chooses
  const [before] = useState(chosen)
  const list = useMemo(() => {
    const words = typed.toLowerCase().split(/\s+/).filter(Boolean)
    const first = (t: TeamPick) => Number(before.includes(teamKey(league, t.id)))
    return teams.filter((t) => words.every((w) => `${t.name} ${t.abbr}`.toLowerCase().includes(w)))
      .sort((a, b) => first(b) - first(a))
  }, [teams, typed, before, league])
  const set = (key: string, on: boolean) => {
    const rest = settingsStore.get().sportsTeams.filter((k) => k !== key)
    void updateSettings({ sportsTeams: on ? [...rest, key] : rest })
  }
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <div className="dialog teams-dialog" data-nav-scope data-nav-lines>
        <CloseX onClose={closeDialog} />
        <h2>{leagueById(league)?.name} teams</h2>
        <p className="muted small">Games of the teams you turn on come first on the Sports page and on Home.</p>
        <SearchField value={typed} onChange={setTyped} placeholder="Find a team" />
        <div className="teams-list">
          {list.map((t) => {
            const key = teamKey(league, t.id)
            const on = chosen.includes(key)
            return (
              <div
                key={t.id}
                className={'opt' + (on ? ' on' : '')}
                // (all of the line is for a mouse or a finger; the switch in it does its own)
                onClick={(e) => { if (!(e.target as Element).closest('.switch')) set(key, !on) }}
              >
                <TeamLogo team={t} />
                <span className="opt-text">{t.name}</span>
                <Toggle label={t.name} checked={on} onChange={(v) => set(key, v)} />
              </div>
            )
          })}
          {!list.length && (
            <p className="muted small">
              {loading ? 'Loading the teams…'
                : problem ?? (typed ? `No team is called “${typed}”.` : 'No teams to show.')}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
