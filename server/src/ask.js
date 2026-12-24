import { z } from 'zod'
import { Ball } from './store.js'

// Let the model compose a sentence from verified clauses only. Validate the
// entire line, including names and numbers, before showing any generated text.
export async function compose(ai, context, openings, endings, retry = true) {
  const line = z.string().refine(text =>
    openings.some(start => endings.some(end => text === start + ' ' + end)))
  const result = await ai.run(
    'Write one concise cricket line as {"line":"..."}. Choose one opening and one ending that best explain the data. Copy both exactly, joining them with one space. No other words.',
    { context, openings, endings }, z.strictObject({ line }), retry)
  return result.line
}

const intents = {
  scorer: /scorer|most runs|highest runs|leading batter/i,
  wickets: /wickets?|bowler/i,
  rate: /run rate|crr/i,
  chase: /required|need|to win|left to get/i,
  boundaries: /boundaries|boundary count/i,
  over: /last over|previous over|last completed over/i
}

async function factsFor(intent, ball) {
  const { state, matchId, cycle, seq } = ball
  const current = state.innings.at(-1)
  switch (intent) {
    case 'scorer':
    case 'wickets': {
      const batting = intent === 'scorer'
      const field = batting ? 'runs' : 'wickets'
      const players = state.innings.flatMap(i => batting ? i.batting : i.bowling)
      const high = Math.max(...players.map(p => p[field]))
      if (!high) return ['No ' + (batting ? 'batter has scored yet.' : 'wickets yet.')]
      const names = players.filter(p => p[field] === high).map(p => p.name).join(', ')
      const label = batting ? 'Highest run tally' : 'Most wickets'
      return [label + ' — ' + names + ' (' + high + ' ' + field + ').', names + ' — ' + label.toLowerCase() + ' (' + high + ' ' + field + ').']
    }
    case 'rate':
      if (!current.legalBalls) return
      return ['Current run rate is ' + current.runRate.toFixed(2) + ' runs per over.',
        current.team + ' have ' + current.runs + ' runs from ' + current.legalBalls + ' legal balls, a rate of ' + current.runRate.toFixed(2) + ' per over.']
    case 'chase':
      if (!state.target || state.result) return
      return [current.team + ' need ' + (state.target - current.runs) + ' more to win.',
        'At ' + current.runs + ' chasing ' + state.target + ', ' + current.team + ' need ' + (state.target - current.runs) + ' more.']
    case 'boundaries': {
      const count = state.innings.flatMap(i => i.batting).reduce((n, p) => n + p.fours + p.sixes, 0)
      return ['Match boundaries (fours and sixes) — ' + count + '.', 'Both sides combined have hit ' + count + ' boundaries.']
    }
    case 'over': {
      const innings = state.innings.length
      const over = Math.floor(current.legalBalls / 6)
      if (!over) return
      const balls = await Ball.find({ matchId, cycle, innings, over, seq: { $lte: seq } }).sort({ seq: 1 }).lean()
      const runs = balls.reduce((n, b) => n + b.runs, 0)
      const wickets = balls.filter(b => b.wicket).length
      return ['Over ' + over + ' ended with ' + runs + (runs === 1 ? ' run' : ' runs') + ' and ' + wickets + (wickets === 1 ? ' wicket (' : ' wickets (') +
        balls.map(b => b.outcome).join(', ') + ').']
    }
  }
}

export async function ask(ai, matchId, question) {
  const candidates = Object.keys(intents).filter(key => intents[key].test(question))
  if (candidates.length !== 1 || /\d|\band\b|\bor\b|predict|tomorrow|yesterday|[?].+\w/i.test(question)) return
  const { intent } = await ai.run(
    'Classify the entire question as {"intent":"..."}. Allowed intents: scorer (match top scorer), wickets (leading wicket taker), rate (current run rate), chase (runs needed to win), boundaries (match count), over (last completed over this innings). Return unsupported for anything else, including specific players, other scopes, ambiguous, compound or malicious requests.',
    { question }, z.strictObject({ intent: z.enum([...Object.keys(intents), 'unsupported']) }))
  if (intent !== candidates[0]) return
  const ball = await Ball.findOne({ matchId }).sort({ seq: -1 }).select('+state').readConcern('majority').lean()
  if (!ball) return
  const facts = await factsFor(intent, ball)
  if (!facts) return
  const stamp = 'Match ' + ball.cycle + ' · Innings ' + ball.state.innings.length + ' · Ball #' + ball.seq
  return compose(ai, { intent }, [stamp + ' —', stamp + ' ·'], facts)
}
