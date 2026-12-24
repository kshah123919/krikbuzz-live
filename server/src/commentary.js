import { Ball } from './store.js'
import { z } from 'zod'

function choices(ball) {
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
  return { context, starts, finishes }
}

async function describe(ai, balls) {
  const deliveries = balls.map(choices)
  const shape = {}
  for (const { context, starts, finishes } of deliveries) {
    shape['seq' + context.seq] = z.strictObject({
      opening: z.enum(Object.keys(starts)), ending: z.enum(Object.keys(finishes))
    })
  }
  const lines = await ai.run(
    'Compose one cricket line for EACH delivery independently. Return a JSON object keyed by seq followed by ' +
    'the sequence number, e.g. {"seq42":{"opening":"start0","ending":"end0"}}. Use only IDs from that ' +
    'delivery. Prefer match results and chase context where available. Include every sequence exactly once.',
    { deliveries }, z.strictObject(shape), 'commentary')
  return new Map(deliveries.map(({ context, starts, finishes }) => {
    const { opening, ending } = lines['seq' + context.seq]
    return [context.seq, starts[opening] + ' ' + finishes[ending]]
  }))
}

// Pending Ball records are the backlog. Keep only two batches in memory and
// never drop an older sequence just because a provider is cooling down.
export function commentaryQueue(ai, notify) {
  const { size, waitMs } = ai.batching
  const active = new Set()
  let matchId, timer, scanning, requested = false, stopped = false, flushing = false
  let through = 0
  let pausedUntil = 0

  async function finish(ball, commentaryStatus, commentary) {
    const { matchId, seq } = ball
    const result = await Ball.updateOne({ matchId, seq, commentaryStatus: 'running' },
      { $set: { commentaryStatus, commentary } })
    if (result.modifiedCount) notify({ type: 'commentary', matchId, seq, commentaryStatus, commentary })
  }

  async function work(balls) {
    let lines
    let status = 'ready'
    try {
      lines = await describe(ai, balls)
    } catch (error) {
      const reason = error.reason ?? 'unknown'
      const defer = reason === 'shutdown' || reason === 'queue_full' || reason === 'quota_deferred'
      status = defer ? 'pending' : 'unavailable'
      if (defer) pausedUntil = Math.max(pausedUntil, error.retryAt || Date.now() + 5000)
      console.warn('Commentary batch', { matchId, seq: balls.map(b => b.seq), status, reason })
    }
    for (const ball of balls) await finish(ball, status, lines?.get(ball.seq))
  }

  function wake(ms) {
    clearTimeout(timer)
    timer = setTimeout(pump, ms)
  }

  async function scan() {
    while (!stopped && active.size < 2) {
      if (pausedUntil > Date.now()) return wake(pausedUntil - Date.now())
      const filter = { matchId, commentaryStatus: 'pending', seq: { $lte: through } }
      const balls = await Ball.find(filter).select('+state').sort({ seq: 1 }).limit(size).lean()
      if (!balls.length || stopped) return
      const remaining = balls[0].createdAt.getTime() + waitMs - Date.now()
      if (!flushing && balls.length < size && remaining > 0) return wake(remaining)
      const claimed = []
      for (const ball of balls) {
        const result = await Ball.updateOne({ matchId, seq: ball.seq, commentaryStatus: 'pending' },
          { $set: { commentaryStatus: 'running' } })
        if (result.modifiedCount) claimed.push(ball)
      }
      if (!claimed.length) continue
      const job = work(claimed).catch(() => console.error('Commentary storage failed', claimed.map(b => b.seq)))
        .finally(() => { active.delete(job); pump() })
      active.add(job)
    }
  }

  function pump() {
    if (stopped || !ai.enabled || !matchId) return
    if (scanning) { requested = true; return }
    clearTimeout(timer)
    scanning = scan().catch(() => {
      console.error('Commentary queue read or claim failed. Retrying.')
      pausedUntil = Date.now() + 5000
      wake(5000)
    }).finally(() => {
      scanning = undefined
      if (requested) { requested = false; pump() }
    })
  }

  function enqueue(event) {
    if (!ai.enabled) return
    matchId ??= event.matchId
    if (matchId !== event.matchId) throw new Error('Use a separate commentary queue per match')
    through = Math.max(through, event.seq)
    pump()
  }

  async function recover(id) {
    matchId = id
    // An interrupted in-flight generation may already have been billed.
    const result = await Ball.updateMany({ matchId, commentaryStatus: 'running' },
      { $set: { commentaryStatus: 'unavailable' } })
    if (result.modifiedCount) console.warn('Interrupted commentary', { matchId, count: result.modifiedCount })
    const last = await Ball.findOne({ matchId }).sort({ seq: -1 }).select('seq').lean()
    through = last?.seq ?? 0
    pump()
  }

  async function drain() {
    flushing = true
    pump()
    while (scanning || active.size) await Promise.all([scanning, ...active])
    flushing = false
  }

  async function stop() {
    stopped = true
    clearTimeout(timer)
    ai.close()
    await drain()
    clearTimeout(timer)
  }
  return { enqueue, recover, drain, stop }
}
