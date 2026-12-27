export class Unavailable extends Error {
  constructor(reason = 'unavailable') {
    super('AI temporarily unavailable. Please retry later.')
    this.reason = reason
  }
}

// Retry-After accepts seconds or an HTTP date. Groq reset headers may contain
// compound durations (e.g. 1m2.5s). Other gateways use Unix timestamps.
export function delayMs(value, now = Date.now(), reset = false) {
  if (!value) return 0
  if (/^\d+(\.\d+)?$/.test(value)) {
    const n = Number(value)
    if (reset && n >= 1e9) return Math.max(0, (n >= 1e12 ? n : n * 1000) - now)
    return Math.ceil(n * 1000)
  }
  if (/^(\d+(\.\d+)?(ms|s|m|h|d))+$/.test(value)) {
    const units = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 }
    let duration = 0
    for (const [, n, unit] of value.matchAll(/([\d.]+)(ms|s|m|h|d)/g)) duration += Number(n) * units[unit]
    return Math.ceil(duration)
  }
  return Math.max(0, Date.parse(value) - now) || 0
}

function observe(provider, response) {
  const { headers, status } = response
  const now = Date.now()
  let delay = delayMs(headers.get('retry-after'), now)
  for (const unit of ['requests', 'tokens', '']) {
    const suffix = unit ? '-' + unit : ''
    const field = name => headers.get('x-ratelimit-' + name + suffix) ?? headers.get('ratelimit-' + name + suffix)
    const remaining = field('remaining')
    const reset = delayMs(field('reset'), now, true)
    if (remaining === null) {
      if (status === 429 && !headers.has('retry-after')) delay = Math.max(delay, reset)
      continue
    }
    const left = Number(remaining)
    const reserve = Math.ceil(Number(field('limit')) * 0.1)
    if (!Number.isFinite(left)) continue
    // A soft reserve is a balance, not a Retry-After. Replace it with
    // fresher evidence for the same resource, never clear a hard cooldown.
    provider.balances.set(unit || 'generic', {
      left, reserve: Number.isFinite(reserve) ? reserve : 0,
      until: now + (reset || delay || 60000)
    })
    if (left <= 0) delay = Math.max(delay, reset || delay || 60000)
  }
  if (status === 429) {
    delay ||= 60000
    provider.probe = true
  }
  provider.until = Math.max(provider.until, now + delay)
  return Math.ceil(delay / 1000)
}

function minuteReset(times, limit, now) {
  if (!limit) return Infinity
  while (times.length && times[0] <= now - 60000) times.shift()
  return times.length >= limit ? times[times.length - limit] + 60000 : 0
}

function tokenReset(charges, now, cost, minuteLimit, dailyRemaining) {
  if (cost > minuteLimit || cost > dailyRemaining.limit) return { at: Infinity, reason: 'token_request_too_large' }
  if (cost > dailyRemaining.left) return { at: dailyRemaining.reset, reason: 'daily_tokens' }
  let needed = cost - minuteLimit
  for (let i = charges.length - 1; i >= 0; i--) {
    needed += charges[i].tokens
    if (needed > 0) return { at: charges[i].time + 60000, reason: 'tokens_per_minute' }
  }
  return { at: now, reason: 'available' }
}

function availableAt(p, job, now) {
  const day = Math.floor(now / 86400000)
  if (day !== p.day) {
    p.day = day
    p.spent = p.lines = p.summaries = p.tokens = p.lineTokens = 0
  }
  while (p.charges.length && p.charges[0].time <= now - 60000) p.charges.shift()
  const tomorrow = (day + 1) * 86400000
  const cost = job.estimates[p.name]
  const gates = [
    { at: p.until, reason: 'provider_reset' },
    { at: p.spent >= p.daily ? tomorrow : 0, reason: 'daily_requests' },
    { at: minuteReset(p.recent, p.rpm, now), reason: 'requests_per_minute' },
    tokenReset(p.charges, now, cost, p.tpm, { limit: p.tpd, left: p.tpd - p.tokens, reset: tomorrow })
  ]
  // Hold five of Groq's 90 background calls for innings boundaries.
  // Each summary consumes one held slot. Never touch the interactive reserve.
  const held = job.task === 'commentary' && p.name === 'groq'
    ? Math.max(0, Math.floor(p.daily * 0.05) - p.summaries) : 0
  for (const [unit, balance] of p.balances) {
    const tokens = unit === 'tokens'
    const reserve = job.background ? balance.reserve + (tokens ? 0 : held) : 0
    if (balance.until > now && (tokens ? cost : 1) > balance.left - reserve) {
      gates.push({ at: balance.until, reason: 'provider_' + unit + '_remaining',
        remaining: balance.left, reserved: reserve })
    }
  }
  if (job.background) {
    const daily = Math.floor(p.tpd * 0.9)
    gates.push(
      { at: p.lines + held >= Math.floor(p.daily * 0.9) ? tomorrow : 0, reason: 'daily_request_reserve' },
      { at: minuteReset(p.background, Math.floor(p.rpm * 0.8), now), reason: 'minute_request_reserve' },
      tokenReset(p.charges.filter(c => c.background), now, cost, Math.floor(p.tpm * 0.8),
        { limit: daily, left: daily - p.lineTokens, reset: tomorrow })
    )
  }
  return gates.reduce((a, b) => b.at > a.at ? b : a)
}

export function createScheduler(config, usage, timeout, interactiveMs) {
  const providers = [config.AI_PROVIDER, config.AI_FALLBACK_PROVIDER]
    .filter(Boolean).map((name, i) => ({
      name, charges: [], tpm: i ? config.AI_FALLBACK_TPM : config.AI_TPM,
      tpd: i ? config.AI_FALLBACK_DAILY_TOKENS : config.AI_DAILY_TOKENS,
      until: 0, balances: new Map(), recent: [], background: [], probe: false, active: 0,
      rpm: i ? config.AI_FALLBACK_RPM : config.AI_RPM,
      daily: i ? config.AI_FALLBACK_DAILY_LIMIT : config.AI_DAILY_LIMIT
    }))
  const queue = []
  let active = 0
  let timer
  let closed = false

  function reject(job, reason, retryAt) {
    if (reason !== 'quota_deferred') usage.failures++
    console.warn('AI request failed', { provider: job.provider ?? config.AI_PROVIDER, task: job.task, reason, attempts: job.attempts })
    job.reject(Object.assign(new Unavailable(reason), { retryAt }))
  }

  async function dispatch(job, provider) {
    const { task } = job
    job.provider = provider.name
    active++
    provider.active++
    const reserved = job.estimates[provider.name]
    const charge = { time: Date.now(), tokens: reserved, background: job.background }
    for (const [unit, balance] of provider.balances) {
      if (balance.until > charge.time) balance.left -= unit === 'tokens' ? reserved : 1
    }
    const tokenBalance = provider.balances.get('tokens')
    provider.charges.push(charge)
    provider.tokens += reserved
    if (job.background) provider.lineTokens += reserved
    const stats = usage.providers[provider.name] ??= { calls: 0, tokens: 0, unreported: 0 }
    stats.calls++
    provider.spent++
    provider.recent.push(Date.now())
    if (job.background) {
      provider.lines++
      if (task === 'summary') provider.summaries++
      provider.background.push(Date.now())
    }
    usage.calls++
    if (provider !== providers[0]) usage.fallbacks++
    if (job.attempts > 0) usage.retries++
    job.attempts++
    try {
      const gemma = config.AI_BACKGROUND_PROVIDER === 'gemma' && provider.name === 'gemini' && job.background
      const alternate = gemma && job.unavailable === 2 && config.GEMMA_FALLBACK_MODEL
      if (alternate) usage.fallbacks++
      const response = await job.send(provider.name, Math.min(timeout, job.deadline - Date.now()), alternate)
      const retrySeconds = observe(provider, response)
      if (response.status !== 429 && provider.until <= Date.now()) provider.probe = false
      if (gemma && response.status === 503) {
        await response.body?.cancel()
        job.unavailable = (job.unavailable ?? 0) + 1
        if (closed || job.attempts >= 3) return reject(job, closed ? 'shutdown' : 'provider_unavailable')
        // Equal jitter in 500–1000 ms, then 1000–2000 ms. Release the
        // transport slot while waiting. The pump checks all budgets again.
        const base = 500 * 2 ** (job.unavailable - 1)
        job.ready = Math.max(provider.until, Date.now() + base + Math.floor(Math.random() * base))
        if (job.ready >= job.deadline) return reject(job, 'provider_unavailable')
        console.warn('Gemma retry', { task, status: 503, attempt: job.attempts,
          model: config.GEMINI_MODEL, delayMs: job.ready - Date.now() })
        queue.push(job)
        return
      }
      if (response.status === 429 || (response.status >= 500 && !job.background && job.attempts === 1)) {
        await response.body?.cancel()
        const reason = response.status === 429 ? 'provider_quota' : 'provider_unavailable'
        if (response.status === 429) usage.rateLimits++
        console.warn('AI retry decision', { provider: provider.name, task, reason, status: response.status, retrySeconds })
        if (task === 'summary') return reject(job, reason)
        if (job.attempts >= 3 || closed) return reject(job, closed ? 'shutdown' : 'retry_limit')
        job.ready = Date.now() + (response.status === 429 ? 0 : 200)
        queue.push(job)
        return
      }
      job.resolve(await job.parse(provider.name, response, charge))
    } catch (error) {
      reject(job, error instanceof Unavailable ? error.reason : 'network')
    } finally {
      if (tokenBalance && tokenBalance === provider.balances.get('tokens')) {
        tokenBalance.left += reserved - charge.tokens
      }
      if (Math.floor(charge.time / 86400000) === provider.day) {
        provider.tokens += charge.tokens - reserved
        if (job.background) provider.lineTokens += charge.tokens - reserved
      }
      provider.active--
      active--
      pump()
    }
  }

  function pump() {
    clearTimeout(timer)
    const now = Date.now()
    let wake = Infinity
    // FIFO within a priority. Cooldowns never hold a transport slot.
    queue.sort((a, b) => a.priority - b.priority)
    for (let i = 0; i < queue.length;) {
      const job = queue[i]
      const gates = providers.map(p => availableAt(p, job, now))
      const times = gates.map(g => g.at)
      const earliest = Math.max(job.ready, Math.min(...times))
      if (!closed && earliest > now && earliest !== job.reported) {
        job.reported = earliest
        console.warn('AI capacity wait', { task: job.task, providers: providers.map((p, n) => ({
          provider: p.name, limit: gates[n].reason, remaining: gates[n].remaining, reserved: gates[n].reserved, estimatedTokens: job.estimates[p.name],
          retrySeconds: Number.isFinite(times[n]) ? Math.max(0, Math.ceil((times[n] - now) / 1000)) : 'check configured limits'
        })) })
      }
      if (closed || earliest >= job.deadline || now >= job.deadline) {
        queue.splice(i, 1)
        const canDefer = job.background && Number.isFinite(earliest) && earliest > now
        const reason = closed ? 'shutdown' : canDefer ? 'quota_deferred' : 'quota_deadline'
        reject(job, reason, earliest)
        continue
      }
      const index = times.findIndex(time => time <= now)
      const provider = providers[index]
      // After a 429 send one probe before releasing the rest of the queue.
      if (active < 6 && earliest <= now && !(provider.probe && provider.active)) {
        queue.splice(i, 1)
        dispatch(job, provider)
        continue
      }
      wake = Math.min(wake, earliest > now ? earliest : job.deadline)
      i++
    }
    if (Number.isFinite(wake)) timer = setTimeout(pump, Math.max(1, wake - Date.now()))
  }

  function schedule(task, send, parse, estimates) {
    const background = task === 'commentary' || task === 'summary'
    return new Promise((resolve, rejectPromise) => {
      const job = { priority: !background ? 0 : task === 'summary' ? 1 : 2, task, send, parse, estimates, background, attempts: 0, ready: 0, resolve, reject: rejectPromise,
        deadline: Date.now() + (background ? 90000 : interactiveMs) }
      if (closed || queue.length + active >= 64) return reject(job, closed ? 'shutdown' : 'queue_full')
      queue.push(job)
      pump()
    })
  }
  // A lower bound only. Recheck the full estimate before dispatch.
  function commentaryBlocked() {
    const now = Date.now()
    return providers.length > 0 && providers.every(p => availableAt(p, {
      task: 'commentary', background: true, estimates: { [p.name]: 1 }
    }, now).at >= now + 90000)
  }
  return { schedule, commentaryBlocked, close() { closed = true; pump() } }
}
