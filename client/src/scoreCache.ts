import type { Match } from './useMatch'

// Never persist raw responses. Only the public scoreboard fields are allowed.
const fields = ['id','seq','teams','name','cycle','target','result','innings','team','runs','wickets',
  'overs','runRate','striker','nonStriker','bowler','batting','bowling','balls','fours','sixes','out','legalBalls']
export function scoreKey(id: string) {
  return 'krikbuzz.score.v1:' + (import.meta.env.VITE_API_ORIGIN || '') + ':' + id
}

export function saveScore(match: Match, updated: number) {
  try {
    const item = { match, updated }
    localStorage.setItem(scoreKey(match.id), JSON.stringify(item, ['match', 'updated', ...fields]))
  } catch { /* A browser storage policy must not interrupt the live socket. */ }
}

export function savedScore(id: string): { match: Match; updated: number } | undefined {
  try {
    const { match, updated } = JSON.parse(localStorage.getItem(scoreKey(id)) ?? 'null') ?? {}
    if (match?.id === id && Number.isSafeInteger(match.seq) && Number.isSafeInteger(updated) && Number.isFinite(new Date(updated).getTime())
      && Array.isArray(match.teams) && match.teams.every((t: {name:string}) => typeof t?.name === 'string')
      && Array.isArray(match.innings) && match.innings.length
      && match.innings.every((s: Match['innings'][number]) => Number.isFinite(s?.runRate)
        && Array.isArray(s.batting) && Array.isArray(s.bowling))) return { match, updated }
  } catch { /* No usable public scorecard. */ }
}
