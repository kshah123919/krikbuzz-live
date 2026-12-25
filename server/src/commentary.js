import { Ball } from './store.js'
import { commentaryFormat, repairFormat } from './commentary-format.js'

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
  const starts = Object.fromEntries(openings.map((text, i) => ['start' + i, text]))
  const finishes = Object.fromEntries(endings.map((text, i) => ['end' + i, text]))
  return { context, starts, finishes }
}

async function describe(ai, balls, compact) {
  const deliveries = balls.map(choices)
  if (compact) {
    const { schema, validate } = repairFormat(deliveries)
    return ai.run(
      'Return one JSON property per delivery. Key ball_ followed by context.seq. Choose the most relevant ' +
      'pair of opening and ending IDs for that delivery, joined by an underscore, for example start0_end1.',
      { deliveries }, schema, 'commentary', validate)
  }
  const { schema, validate } = commentaryFormat(deliveries)
  return ai.run(
    'Compose one cricket line per delivery. Return JSON with a lines array. Each row must have seq ' +
    '(copy context.seq as a decimal string), opening and ending. Choose only IDs from the same ' +
    'delivery’s starts and finishes. Include each sequence exactly once. Prefer match results and chase context.',
    { deliveries }, schema, 'commentary', validate)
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
    let retryAt
    let remaining = balls
    let reason = 'incomplete_batch'
    // One repair pass. Persist and publish valid rows before asking again.
    for (let pass = 0; pass < 2 && remaining.length; pass++) {
      let lines
      try {
        if (pass) {
          ai.usage.repairs++
          console.info('Commentary repair', { reason, seq: remaining.map(ball => ball.seq) })
        }
        lines = await describe(ai, remaining, pass === 1 && reason !== 'incomplete_batch')
      } catch (error) {
        retryAt = error.retryAt
        reason = error.reason ?? 'unknown'
        if (['schema_mismatch', 'invalid_json', 'invalid_response', 'empty_content',
          'completion_truncated', 'json_generation_failed', 'structured_output_rejected'].includes(reason)) continue
        break
      }
      reason = 'incomplete_batch'
      for (const ball of remaining) {
        if (lines.has(ball.seq)) await finish(ball, 'ready', lines.get(ball.seq))
      }
      remaining = remaining.filter(ball => !lines.has(ball.seq))
    }
    if (!remaining.length) return
    const defer = ['shutdown', 'queue_full', 'quota_deferred'].includes(reason)
    const status = defer ? 'pending' : 'unavailable'
    if (defer) pausedUntil = Math.max(pausedUntil, retryAt || Date.now() + 5000)
    console.warn('Commentary batch', { matchId, seq: remaining.map(b => b.seq), status, reason })
    for (const ball of remaining) await finish(ball, status)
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
      // A flush may race a read started before the latest delivery was enqueued.
      if (flushing && balls.length < size && through > filter.seq.$lte) continue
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
