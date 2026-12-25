// Immutable wording dictionary for stored v1 model selections.
export function choices(ball) {
  const { seq, cycle, innings, striker, bowler, total, wickets, overs, outcome, runs, state } = ball
  const context = { seq, cycle, innings, striker, bowler, total, wickets, overs, outcome,
    runs, target: state.target, result: state.result, team: state.innings[innings - 1].team }
  const outcomes = {
    'wide': ['Wide from ' + bowler + '.', 'A wide adds an extra.'],
    'no-ball': ['No-ball from ' + bowler + '.', 'One extra for the no-ball.'],
    'wicket': [bowler + ' bowls ' + striker + '!', 'Bowled! ' + striker + ' departs.'],
    '0': [bowler + ' keeps it scoreless.', 'No run for ' + striker + '.'],
    '4': ['Four for ' + striker + '!', striker + ' finds the boundary!'],
    '6': ['Six for ' + striker + '!', striker + ' clears the rope!']
  }
  const openings = outcomes[outcome] ?? [striker + ' takes ' + runs + (runs === 1 ? ' run.' : ' runs.'), runs + ' off ' + bowler + '.']
  const score = total + '/' + wickets
  const endings = [context.team + ' ' + score + '.', score + ' after ' + overs + ' overs.']
  if (state.result) endings.push(state.result === 'tie' ? 'Match tied!' : state.result + ' win!')
  else if (innings === 2) endings.push((state.target - total) + ' more needed.')
  else if (state.target) endings.push('Target set at ' + state.target + '.')
  const starts = Object.fromEntries(openings.map((text, i) => ['start' + i, text]))
  const finishes = Object.fromEntries(endings.map((text, i) => ['end' + i, text]))
  return { context, starts, finishes }
}

function variants(ball) {
  const { starts, finishes } = choices(ball)
  return Object.values(starts).flatMap(start =>
    Object.values(finishes).map(end => start + ' ' + end))
}

export function selection(ball, text) {
  const index = variants(ball).indexOf(text)
  if (index < 0) throw new Error('Unknown provider selection')
  return index
}

export function restoreLine(ball, index) {
  const line = variants(ball)[index]
  if (!line) throw new Error('Invalid persisted selection')
  return line
}
