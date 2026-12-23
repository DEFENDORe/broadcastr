// Settings: teams and leagues.

import { COUNTRY_NAMES, autoCountry } from '@broadcastr/core/lib/region'
import { LEAGUES } from '@broadcastr/core/sports/espn'
import { useSettings } from '../../app/state'
import { updateSettings } from '../../app/actions'
import { Group, Row, Toggle } from './parts'

export function SportsSettings () {
  const s = useSettings((x) => x)
  const toggle = (id: string) =>
    updateSettings({
      sportsLeagues: s.sportsLeagues.includes(id) ? s.sportsLeagues.filter((x) => x !== id) : [...s.sportsLeagues, id],
    })
  return (
    <>
    <Group title="Sports tab">
      <Row
        label="Show Sports"
        hint={"The Sports tab, live scores on guide programmes, and the \"Sports on now\" button in the guide. Turn it off if you don't follow sports."}
      >
        <Toggle checked={s.sportsEnabled} onChange={(v) => updateSettings({ sportsEnabled: v })} label="Show Sports" />
      </Row>
    </Group>
    {s.sportsEnabled && <Group title="Scores">
      <Row label="Live scores" hint="On the Sports tab and on a game's programme in the guide.">
        <Toggle checked={s.sportsScores} onChange={(v) => updateSettings({ sportsScores: v })} label="Live scores" />
      </Row>
      <Row
        label="Hide scores"
        hint="For games you still mean to watch: no scores and no results, anywhere. The Sports tab can also hide just one day's."
      >
        <Toggle checked={s.spoilerFree} onChange={(v) => updateSettings({ spoilerFree: v })} label="Hide scores" />
      </Row>
      <Row label="Country" hint="Channels from this country are offered first for a game.">
        <select
          value={s.homeCountry}
          onChange={(e) => updateSettings({ homeCountry: e.target.value })}
          aria-label="Country whose channels come first"
        >
          <option value="auto">Automatic ({COUNTRY_NAMES[autoCountry()] ?? autoCountry()})</option>
          {Object.entries(COUNTRY_NAMES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
      </Row>
    </Group>}
    {s.sportsEnabled && <section className="card-section set-group" id="sports-settings">
      <h3>Leagues</h3>
      <div className="chips">
        {LEAGUES.map((l) => (
          <button
            key={l.id}
            className={'fchip' + (s.sportsLeagues.includes(l.id) ? ' on' : '')}
            onClick={() => toggle(l.id)}
          >
            {l.name}
          </button>
        ))}
      </div>
      <p className="muted small">
        Scores come from ESPN's public scoreboard. Your browser asks for the league schedule only (through
        your broadcastr server); nothing about you, your channels or your provider is sent. It's an unofficial
        feed, so it may change without notice.
      </p>
    </section>}
    </>
  )
}
