import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { z } from 'zod'
import { readConfig } from '../src/config.js'
import { createAI, Unavailable } from '../src/ai.js'
import { delayMs } from '../src/scheduler.js'

// Synthetic transport for high-throughput scheduler tests. No network access.
const config = { ...readConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'primary-test', GEMINI_API_KEY: 'other-test' }), AI_TPM: 30000, AI_RPM: 30 }
const schema = z.strictObject({ verdict: z.enum(['allow', 'block']) })
const run = (ai, task) => ai.run('test', { task }, schema, task)
const limited = seconds => new Response(null, { status: 429, headers: { 'retry-after': String(seconds) } })
const content = '{"verdict":"allow"}'
const groq = headers => Response.json({ usage: { total_tokens: 100 }, choices: [{ message: { content } }] }, { headers })
const gemini = () => Response.json({ candidates: [{ content: { parts: [{ text: content }] } }] })

test('Retry-After HTTP dates, fractional seconds, reset durations and epoch timestamps', () => {
  assert.equal(delayMs('Thu, 01 Jan 1970 00:00:06 GMT', 0), 6000)
  assert.equal(delayMs('1h2m3.5s200ms'), 3723700)
  assert.equal(delayMs('0.15'), 150)
  assert.equal(delayMs('1800000006', 1800000000000, true), 6000)
})

test('six-second cooldown releases interactive jobs first, then retries commentary', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const order = []
  const ai = createAI(config, async (_, options) => {
    order.push(JSON.parse(JSON.parse(options.body).messages[1].content).task)
    return order.length === 1 ? limited(6) : groq()
  })
  const line = run(ai, 'commentary')
  await flush()
  const chat = run(ai, 'chat')
  const ask = run(ai, 'ask')
  t.mock.timers.tick(5999)
  await flush()
  assert.deepEqual(order, ['commentary'])
  t.mock.timers.tick(1)
  await Promise.all([line, chat, ask])
  assert.deepEqual(order, ['commentary', 'chat', 'ask', 'commentary'])
  assert.equal(ai.usage.retries, 1)
})

test('successful responses also gate new work through token and request resets', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const ai = createAI(config, async () => groq({
    'x-ratelimit-remaining-tokens': '0', 'x-ratelimit-reset-tokens': '2s',
    'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '3s'
  }))
  await run(ai, 'chat')
  const pending = run(ai, 'ask')
  t.mock.timers.tick(2999)
  assert.equal(ai.usage.calls, 1)
  t.mock.timers.tick(1)
  await pending
  assert.equal(ai.usage.calls, 2)
})

test('either provider can take over, with separate credentials and the same schema', async () => {
  for (const primary of ['gemini', 'groq']) {
    const calls = []
    const ai = createAI({ ...config, AI_PROVIDER: primary, AI_FALLBACK_PROVIDER: primary === 'gemini' ? 'groq' : 'gemini' },
      async (url, options) => {
        const isGroq = url.includes('groq.com')
        assert.equal(options.headers.Authorization, isGroq ? 'Bearer primary-test' : undefined)
        assert.equal(options.headers['x-goog-api-key'], isGroq ? undefined : 'other-test')
        calls.push(isGroq ? 'groq' : 'gemini')
        return calls.length === 1 ? limited(6) : isGroq ? groq() : gemini()
      })
    assert.deepEqual(await run(ai, 'chat'), { verdict: 'allow' })
    await run(ai, 'ask')
    assert.equal(ai.usage.fallbacks, 2)
    assert.equal(calls[0], primary)
    assert.notEqual(calls[1], primary)
    assert.equal(calls[1], calls[2])
  }
})

test('invalid moderation cannot trigger fallback, repeated 429 ends after three attempts', async () => {
  const invalid = createAI({ ...config, AI_FALLBACK_PROVIDER: 'gemini' }, async () => Response.json({}))
  await assert.rejects(run(invalid, 'chat'), Unavailable)
  assert.equal(invalid.usage.calls, 1)
  const ai = createAI(config, async () => limited(0.02))
  await assert.rejects(run(ai, 'commentary'), { reason: 'retry_limit' })
  assert.equal(ai.usage.calls, 3)
  for (const provider of ['groq', 'gemini']) {
    assert.throws(() => readConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'test', AI_FALLBACK_PROVIDER: provider }))
  }
})

test('interactive calls do not double count against the 24-ball minute allowance', async () => {
  const ai = createAI(config, async () => groq())
  for (let i = 0; i < 6; i++) await run(ai, 'ask')
  for (let i = 0; i < 24; i++) await run(ai, 'commentary')
  assert.equal(ai.usage.calls, 30)
})

test('verification keeps the original ball through a real six-second fixture cooldown', {
  skip: !/^mongodb:\/\/(localhost|127\.0\.0\.1):27017\/?$/.test(process.env.TEST_MONGODB_URI),
  timeout: 40000
}, async () => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const { stdout, stderr } = await promisify(execFile)(process.execPath,
    ['--import', './fixtures/slow-provider.js', 'checks/live-ai.js'], {
      cwd: new URL('../', import.meta.url),
      env: { AI_PROVIDER: 'groq', GROQ_API_KEY: 'fixture', TEST_THROTTLE: 'true' },
      timeout: 35000
    })
  assert.match(stderr, /retrySeconds: 6/)
  assert.match(stdout, /PASS commentary/)
  assert.match(stdout, /PASS simultaneous chat, commentary and Ask/)
  assert.match(stdout, /calls: 8,[\s\S]*failures: 0,[\s\S]*retries: 1/)
})

test('token reservations are reconciled independently of request limits', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const ai = createAI({ ...config, AI_TPM: 2200 }, async () => groq())
  await run(ai, 'commentary')
  await run(ai, 'commentary')
  assert.equal(ai.usage.providers.groq.tokens, 200)
  const large = createAI({ ...config, AI_TPM: 2200 }, async () =>
    Response.json({ usage: { total_tokens: 750 }, choices: [{ message: { content } }] }))
  await run(large, 'commentary')
  const waiting = run(large, 'commentary')
  assert.equal(large.usage.calls, 1)
  await run(large, 'ask')
  assert.equal(large.usage.calls, 2)
  t.mock.timers.tick(60000)
  await waiting
  assert.equal(large.usage.calls, 3)
})

test('long provider resets defer commentary instead of consuming more attempts', async () => {
  const ai = createAI(config, async () => limited(180))
  await assert.rejects(run(ai, 'commentary'), e => e.reason === 'quota_deferred' && e.retryAt > Date.now() + 175000)
  assert.equal(ai.usage.calls, 1)
})

test('daily token budget defers background work and independently gates interactive calls', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const ai = createAI({ ...config, AI_DAILY_TOKENS: 2000 }, async () =>
    Response.json({ usage: { total_tokens: 1000 }, choices: [{ message: { content } }] }))
  await run(ai, 'chat')
  await assert.rejects(run(ai, 'commentary'), { reason: 'quota_deferred' })
  await assert.rejects(run(ai, 'ask'), { reason: 'quota_deadline' })
  t.mock.timers.tick(86400000)
  await run(ai, 'ask')
  assert.equal(ai.usage.calls, 2)
})

test('positive remaining tokens below batch cost route the next job to Gemini before a 429', async () => {
  const ai = createAI({ ...config, AI_FALLBACK_PROVIDER: 'gemini' }, async url => url.includes('groq.com')
    ? groq({ 'x-ratelimit-remaining-tokens': '500', 'x-ratelimit-reset-tokens': '30s' }) : gemini())
  await run(ai, 'ask')
  await run(ai, 'commentary')
  assert.equal(ai.usage.providers.groq.calls, 1)
  assert.equal(ai.usage.providers.gemini.calls, 1)
})

test('fresh request balance replaces a 23-hour soft reserve while hard limits stay enforced', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const ai = createAI(config, async () => groq({
    'x-ratelimit-limit-requests': '100', 'x-ratelimit-reset-requests': '82079s',
    'x-ratelimit-remaining-requests': ai.usage.calls === 1 ? '10' : '30'
  }))
  await run(ai, 'chat')
  assert.equal(ai.commentaryBlocked(), true)
  await assert.rejects(run(ai, 'commentary'), { reason: 'quota_deferred' })
  assert.equal(ai.usage.calls, 1)
  await run(ai, 'ask')
  assert.equal(ai.commentaryBlocked(), false)
  await run(ai, 'commentary')
  assert.equal(ai.usage.calls, 3)
})

test('85 commentary calls leave five Groq summaries and ten interactive calls per 100', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const ai = createAI(readConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'fixture' }), async () => groq())
  for (let i = 0; i < 85; i++) {
    await run(ai, 'commentary')
    t.mock.timers.tick(61000)
  }
  assert.ok(ai.commentaryBlocked())
  await assert.rejects(run(ai, 'commentary'), { reason: 'quota_deferred' })
  for (let i = 0; i < 5; i++) await run(ai, 'summary')
  await assert.rejects(run(ai, 'summary'), { reason: 'quota_deferred' })
  t.mock.timers.tick(61000)
  for (let i = 0; i < 10; i++) await run(ai, i % 2 ? 'chat' : 'ask')
  await assert.rejects(run(ai, 'ask'), { reason: 'quota_deadline' })
  assert.equal(ai.usage.calls, 100)
  t.mock.timers.tick(86400000)
  assert.equal(ai.commentaryBlocked(), false)
})

test('after cooldown the summary runs after moderation and before queued commentary', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const order = []
  const ai = createAI(config, async (_, options) => {
    order.push(JSON.parse(JSON.parse(options.body).messages[1].content).task)
    return order.length === 1 ? limited(6) : groq()
  })
  const first = run(ai, 'commentary')
  await flush()
  const recap = run(ai, 'summary')
  const chat = run(ai, 'chat')
  t.mock.timers.tick(6000)
  await Promise.all([first, recap, chat])
  assert.deepEqual(order, ['commentary', 'chat', 'summary', 'commentary'])
})
