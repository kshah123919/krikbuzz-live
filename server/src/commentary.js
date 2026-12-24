import { Ball } from './store.js'
import { z } from 'zod'

async function describe(ai, ball) {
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
  // No retry on ambiguous provider failures: a paid generation may have completed.
  const starts = Object.fromEntries(openings.map((text, i) => ['start' + i, text]))
  const finishes = Object.fromEntries(endings.map((text, i) => ['end' + i, text]))
  const { opening, ending } = await ai.run(
    'Compose a short cricket commentary line. Choose the most relevant opening and ending by ID. ' +
    'Prefer match results and chase context when relevant. Return JSON like {"opening":"start0","ending":"end0"}.',
    { context, starts, finishes }, z.strictObject({
      opening: z.enum(Object.keys(starts)), ending: z.enum(Object.keys(finishes))
    }), 'commentary')
  return starts[opening] + ' ' + finishes[ending]
}

export function commentaryQueue(ai, notify) {
  const queue = []
  const active = new Set()
  async function finish(key, status, commentary) {
    const result = await Ball.updateOne(key, { $set: { commentaryStatus: status, commentary } })
    if (result.modifiedCount) notify({ type: 'commentary', matchId: key.matchId, seq: key.seq,
      commentaryStatus: status, commentary })
  }

  async function work({ matchId, seq }) {
    const key = { matchId, seq }
    const ball = await Ball.findOneAndUpdate({ ...key, commentaryStatus: 'pending' },
      { $set: { commentaryStatus: 'running' } }).select('+state').lean()
    if (!ball) return
    let line
    try {
      line = await describe(ai, ball)
    } catch (error) {
      // A job waiting for quota has no ambiguous in-flight generation.
      if (error.reason === 'shutdown') return finish({ ...key, commentaryStatus: 'running' }, 'pending')
    }
    await finish({ ...key, commentaryStatus: 'running' }, line ? 'ready' : 'unavailable', line)
  }

  function pump() {
    while (queue.length && active.size < 2) {
      const job = work(queue.shift()).catch(() => console.error('Commentary storage failed.'))
        .finally(() => { active.delete(job); pump() })
      active.add(job)
    }
  }
  function enqueue({ matchId, seq }) {
    if (!ai.enabled) return
    if (queue.length >= 12) {
      finish({ matchId, seq, commentaryStatus: 'pending' }, 'unavailable')
        .catch(() => console.error('Commentary overflow update failed.'))
      return
    }
    queue.push({ matchId, seq })
    pump()
  }
  async function recover(matchId) {
    // A previous worker may already have paid for a running request.
    await Ball.updateMany({ matchId, commentaryStatus: ai.enabled ? 'running' : { $in: ['pending', 'running'] } },
      { $set: { commentaryStatus: 'unavailable' } })
    if (!ai.enabled) return
    const pending = await Ball.find({ matchId, commentaryStatus: 'pending' }).sort({ seq: -1 }).limit(12).lean()
    if (pending.length === 12) await Ball.updateMany({ matchId, commentaryStatus: 'pending', seq: { $lt: pending.at(-1).seq } },
      { $set: { commentaryStatus: 'unavailable' } })
    pending.reverse().forEach(enqueue)
  }
  async function drain() {
    while (active.size) await Promise.all(active)
  }
  function stop() {
    queue.length = 0 // unclaimed work remains pending in MongoDB
    ai.close()
    return drain()
  }
  return { enqueue, recover, drain, stop }
}
