import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { z } from 'zod'
import { readConfig } from '../src/config.js'
import { createAI, Unavailable } from '../src/ai.js'
import { delayMs } from '../src/scheduler.js'

const config = readConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'primary-test', GEMINI_API_KEY: 'other-test' })
const schema = z.strictObject({ verdict: z.enum(['allow', 'block']) })
const run = (ai, task) => ai.run('test', { task }, schema, task)
const limited = seconds => new Response(null, { status: 429, headers: { 'retry-after': String(seconds) } })
const content = '{"verdict":"allow"}'
const groq = headers => Response.json({ choices: [{ message: { content } }] }, { headers })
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
