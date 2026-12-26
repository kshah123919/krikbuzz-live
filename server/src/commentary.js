import { choices, selection } from './phrases-v1.js'
import { Ball, selectedBalls } from './store.js'
import { commentaryFormat, repairFormat } from './commentary-format.js'

async function describe(ai, balls, compact) {
  // The choices already contain the verified players, score and result.
  // Avoid billing for a second copy of the scorecard context.
  const deliveries = balls.map(ball => {
    const { starts, finishes } = choices(ball)
    return { context: { seq: ball.seq }, starts, finishes }
  })
  if (compact) {
    const { schema, validate } = repairFormat(deliveries)
    return ai.run(
      'Return one JSON property per delivery. Key ball_ followed by context.seq. Choose the most relevant ' +
      'pair of starts and finishes IDs from that delivery. Example shape {"ball_123":"start0_end1"}. ' +
      'Use only the supplied sequences and IDs. No lines array or extra keys.',
      { deliveries }, schema, 'commentary', validate, true)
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
    const fields = commentary ? { k: selection(ball, commentary) } : {}
    const result = await Ball.updateOne({ matchId, seq, commentaryStatus: 'running' },
      { $set: { commentaryStatus, ...fields } })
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
      const balls = await Ball.find(filter).select('seq createdAt').sort({ seq: 1 }).limit(size).lean()
      if (!balls.length || stopped) return
      // A flush may race a read started before the latest delivery was enqueued.
      if (flushing && balls.length < size && through > filter.seq.$lte) continue
      const remaining = balls[0].createdAt.getTime() + waitMs - Date.now()
      if (!flushing && balls.length < size && remaining > 0) return wake(remaining)
      const claimed = []
      for (const ball of await selectedBalls(matchId, balls.map(b => b.seq))) {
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
