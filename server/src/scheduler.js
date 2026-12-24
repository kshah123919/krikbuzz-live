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
    if (left <= 0) delay = Math.max(delay, reset || delay || 60000)
    else if (left <= reserve) provider.backgroundUntil = Math.max(provider.backgroundUntil, now + (reset || 60000))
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

function availableAt(p, background, now) {
  const day = Math.floor(now / 86400000)
  if (day !== p.day) {
    p.day = day
    p.spent = 0
    p.lines = 0
  }
  const tomorrow = (day + 1) * 86400000
  const shared = Math.max(p.until, p.spent >= p.daily ? tomorrow : 0, minuteReset(p.recent, p.rpm, now))
  if (!background) return shared
  // Interactive calls can consume their reserved share without also
  // subtracting those calls from the commentary allowance.
  return Math.max(shared, p.backgroundUntil,
    p.lines >= Math.floor(p.daily * 0.9) ? tomorrow : 0,
    minuteReset(p.background, Math.floor(p.rpm * 0.8), now))
}

export function createScheduler(config, usage, timeout, interactiveMs) {
  const providers = [config.AI_PROVIDER, config.AI_FALLBACK_PROVIDER]
    .filter(Boolean).map((name, i) => ({
      name, until: 0, backgroundUntil: 0, recent: [], background: [], probe: false, active: 0,
      rpm: i ? config.AI_FALLBACK_RPM : config.AI_RPM,
      daily: i ? config.AI_FALLBACK_DAILY_LIMIT : config.AI_DAILY_LIMIT
    }))
  const queue = []
  let active = 0
  let timer
  let closed = false

  function reject(job, reason) {
    usage.failures++
    console.warn('AI request failed', { provider: job.provider, task: job.task, reason, attempts: job.attempts })
    job.reject(new Unavailable(reason))
  }

  async function dispatch(job, provider) {
    const { task } = job
    job.provider = provider.name
    active++
    provider.active++
    provider.spent++
    provider.recent.push(Date.now())
    if (job.background) {
      provider.lines++
      provider.background.push(Date.now())
    }
    usage.calls++
    if (provider !== providers[0]) usage.fallbacks++
    if (job.attempts > 0) usage.retries++
    job.attempts++
    try {
      const response = await job.send(provider.name, Math.min(timeout, job.deadline - Date.now()))
      const retrySeconds = observe(provider, response)
      if (response.status !== 429 && provider.until <= Date.now()) provider.probe = false
      if (response.status === 429 || (response.status >= 500 && task !== 'commentary' && job.attempts === 1)) {
        await response.body?.cancel()
        const reason = response.status === 429 ? 'provider_quota' : 'provider_unavailable'
        if (response.status === 429) usage.rateLimits++
        console.warn('AI retry decision', { provider: provider.name, task, reason, status: response.status, retrySeconds })
        if (job.attempts >= 3 || closed) return reject(job, closed ? 'shutdown' : 'retry_limit')
        job.ready = Date.now() + (response.status === 429 ? 0 : 200)
        queue.push(job)
        return
      }
      job.resolve(await job.parse(provider.name, response))
    } catch (error) {
      reject(job, error instanceof Unavailable ? error.reason : 'network')
    } finally {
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
    queue.sort((a, b) => Number(a.background) - Number(b.background))
    for (let i = 0; i < queue.length;) {
      const job = queue[i]
      const times = providers.map(p => availableAt(p, job.background, now))
      const earliest = Math.max(job.ready, Math.min(...times))
      if (closed || earliest >= job.deadline || now >= job.deadline) {
        queue.splice(i, 1)
        reject(job, closed ? 'shutdown' : 'quota_deadline')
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

  function schedule(task, send, parse) {
    const background = task === 'commentary'
    return new Promise((resolve, rejectPromise) => {
      const job = { task, send, parse, background, attempts: 0, ready: 0, resolve, reject: rejectPromise,
        deadline: Date.now() + (background ? 90000 : interactiveMs) }
      if (closed || queue.length + active >= 64) return reject(job, closed ? 'shutdown' : 'queue_full')
      queue.push(job)
      pump()
    })
  }
  return { schedule, close() { closed = true; pump() } }
}
