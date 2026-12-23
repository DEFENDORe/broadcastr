// The teams of a league, to pick favourites from, and what a favourite is kept as.

import type { JsonFetcher } from '../import/xtream'
import { leagueById, sportsApiBase, type Game, type Team } from './espn'

export type TeamPick = Pick<Team, 'id' | 'name' | 'abbr' | 'logo' | 'color'>

/**
 * What a favourite team is kept as. A club has one number in every competition it plays in, so chosen in its own
 * league it is one in the Champions League too; other sports count each league's teams by themselves.
 */
export const teamKey = (league: string, id: string) =>
  `${leagueById(league)?.sport === 'soccer' ? 'soccer' : league}:${id}`

/** Does one of these teams play? */
export const isFavouriteGame = (g: Game, teams: string[]) =>
  teams.length > 0 && !g.fights && [g.home, g.away].some((t) => teams.includes(teamKey(g.league, t.id)))

/** Fight cards have no teams */
export const hasTeams = (league: string) => !!leagueById(league) && leagueById(league)!.sport !== 'mma'

export async function fetchTeams (league: string, getJson: JsonFetcher): Promise<TeamPick[]> {
  if (!hasTeams(league)) return []
  const json = await getJson<any>(`${sportsApiBase()}/apis/site/v2/sports/${league}/teams?limit=1000`)
  const list = json?.sports?.[0]?.leagues?.[0]?.teams
  const text = (v: unknown) => typeof v === 'string' ? v : ''
  return (Array.isArray(list) ? list : []).flatMap((x: any) => {
    const t = x?.team
    const name = text(t?.displayName) || text(t?.name)
    if (!t?.id || !name) return []
    return [{
      id: String(t.id),
      name,
      abbr: text(t.abbreviation),
      logo: text(t.logos?.[0]?.href) || undefined,
      color: /^[0-9a-f]{6}$/i.test(text(t.color)) ? '#' + t.color : undefined,
    }]
  }).sort((a: TeamPick, b: TeamPick) => a.name.localeCompare(b.name))
}
