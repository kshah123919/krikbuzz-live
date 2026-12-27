import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import mongoose from 'mongoose'
import { z } from 'zod'
import { readConfig } from '../src/config.js'
import { createAI } from '../src/ai.js'
import { commentaryQueue } from '../src/commentary.js'
import { Ball, ensureDemo, appendDelivery, history } from '../src/store.js'
import { summarize, Summary } from '../src/summaries.js'

const env = { AI_PROVIDER: 'groq', GROQ_API_KEY: 'groq-fixture', GEMINI_API_KEY: 'google-fixture',
  AI_BACKGROUND_PROVIDER: 'gemma', GEMMA_THINKING_LEVEL: 'minimal' }
const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/gemma-4-26b-a4b-it:generateContent'
const response = value => Response.json({
  usageMetadata: { totalTokenCount: 650 },
  candidates: [{ finishReason: 'STOP', content: { parts: [
    { thought: true, text: 'ignore' }, { text: JSON.stringify(value) }
  ] } }]
})
const contract = z.strictObject({ choice: z.literal('ok') })

test('dedicated mode requires both credentials, Groq primary and no fallback', () => {
  for (const override of [{ GEMINI_API_KEY: '' }, { GROQ_API_KEY: '' }, { AI_PROVIDER: 'ollama' },
    { AI_FALLBACK_PROVIDER: 'gemini' }, { GEMMA_OUTPUT_MODE: 'invalid' }]) {
    assert.throws(() => readConfig({ ...env, ...override }))
  }
  assert.equal(readConfig({}).AI_BACKGROUND_PROVIDER, '')
})

test('Gemma cooldown cannot starve Groq chat or Ask and never routes fan input to Google', async () => {
  const calls = []
  const ai = createAI(readConfig(env), async (url, options) => {
    calls.push(url)
    if (url === endpoint) {
      assert.equal(options.headers['x-goog-api-key'], env.GEMINI_API_KEY)
      assert.equal(options.headers.Authorization, undefined)
      return new Response(null, { status: 429, headers: { 'retry-after': '180' } })
    }
    assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions')
    assert.equal(options.headers.Authorization, 'Bearer ' + env.GROQ_API_KEY)
    assert.equal(options.headers['x-goog-api-key'], undefined)
    return Response.json({ choices: [{ message: { content: '{"choice":"ok"}' } }] })
  })
  await assert.rejects(ai.run('test', {}, contract, 'summary'), { reason: 'provider_quota' })
  assert.equal(ai.commentaryBlocked(), true)
  await assert.rejects(ai.run('test', {}, contract, 'commentary'), { reason: 'quota_deferred' })
  for (const task of ['chat', 'ask']) await ai.run('test', { text: 'fan' }, contract, task)
  assert.equal(calls.length, 3)
  assert.equal(ai.usage.providers.gemini.calls, 1)
  assert.equal(ai.usage.providers.groq.calls, 2)
  ai.close()
})

test('exhausted Groq, optional prompt mode and malformed Gemma output stay isolated', async () => {
  const ai = createAI(readConfig({ ...env, GEMMA_OUTPUT_MODE: 'prompt', GEMMA_THINKING_LEVEL: '' }), async (url, options) => {
    if (url !== endpoint) return new Response(null, { status: 429, headers: { 'retry-after': '180' } })
    const body = JSON.parse(options.body)
    assert.equal(body.generationConfig.thinkingConfig, undefined)
    assert.equal(body.generationConfig.responseJsonSchema, undefined)
    assert.match(body.contents[0].parts[0].text, /Required JSON schema/)
    return response({ choice: 'invented' })
  })
  await assert.rejects(ai.run('test', {}, contract, 'ask'), { reason: 'quota_deadline' })
  assert.equal(ai.commentaryBlocked(), false)
  await assert.rejects(ai.run('test', {}, contract, 'summary'), { reason: 'schema_mismatch' })
  assert.equal(ai.usage.providers.gemini.tokens, 650)
  ai.close()
})

test('120 consecutive deliveries and one summary through Gemini adapter with fixture transport and accelerated clock',
  { skip: !process.env.TEST_MONGODB_URI, timeout: 20000 }, async t => {
  const dbName = 'gemma_' + randomUUID().replaceAll('-', '')
  await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName })
  const match = await ensureDemo()
  await Summary.init()
  const events = []
  const batches = []
  const ai = createAI(readConfig(env), async (url, options) => {
    assert.equal(url, endpoint)
    const body = JSON.parse(options.body)
    assert.equal(body.systemInstruction, undefined)
    assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'MINIMAL')
    assert.equal(body.generationConfig.responseMimeType, 'application/json')
    const shape = body.generationConfig.responseJsonSchema
    if (shape.required.includes('batting')) {
      return response({ batting: 'batting0', bowling: 'bowling0', match: 'match0' })
    }
    const ids = shape.properties.lines.items.properties.seq.enum
    batches.push(ids)
    return response({ lines: ids.map(seq => ({ seq, opening: 'start0', ending: 'end0' })).reverse() })
  })
  const worker = commentaryQueue(ai, e => events.push(e))
  t.after(async () => {
    await worker.stop()
    if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  // Mongoose captured the original Date.now when it built the schema.
  t.mock.method(Ball.schema.path('createdAt'), 'defaultValue', () => Date.now())
  let ball
  for (let i = 1; i <= 120; i++) {
    t.mock.timers.tick(2500)
    ball = await appendDelivery(match, 1, worker.initialStatus())
    worker.enqueue(ball)
    if (i % 5 === 0) await worker.drain()
  }
  await summarize(ball, ai, () => {})
  const recap = await Summary.findOne().lean()
  assert.equal(recap.highlights.length, 3)
  assert.match(recap.highlights[2], /Target 121/)
  assert.equal(batches.length, 24)
  assert.ok(batches.every(batch => batch.length === 5))
  assert.equal(ai.usage.providers.gemini.calls, 25)
  assert.equal(ai.usage.providers.gemini.tokens, 25 * 650)
  assert.equal(ai.usage.providers.groq, undefined)
  assert.equal(events.length, 120)
  for (const [index, row] of (await history('demo', 0)).entries()) {
    assert.equal(row.seq, index + 1)
    assert.equal(row.commentaryStatus, 'ready')
    assert.ok(row.commentary.includes(row.seq + '/0'))
    assert.equal(events[index].commentary, row.commentary)
  }
})

test('Gemma has its own rolling TPM window even when Groq uses a smaller budget', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const ai = createAI(readConfig({ ...env, AI_TPM: 2000 }), async url => {
    assert.equal(url, endpoint)
    return response({ choice: 'ok' })
  })
  // 19 x 650 reported tokens fit. A fresh reservation exceeds the
  // 12,800-token background envelope until the oldest charge expires.
  for (let i = 0; i < 19; i++) await ai.run('test', {}, contract, 'summary')
  const waiting = ai.run('test', {}, contract, 'summary')
  assert.equal(ai.usage.calls, 19)
  t.mock.timers.tick(60000)
  await waiting
  assert.equal(ai.usage.calls, 20)
  ai.close()
})
