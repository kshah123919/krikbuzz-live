import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import mongoose from 'mongoose'
import { readConfig } from '../src/config.js'
import { createAI } from '../src/ai.js'
import { commentaryQueue } from '../src/commentary.js'
import { appendDelivery, ensureDemo, history } from '../src/store.js'

const uri = process.env.TEST_MONGODB_URI
test('commentary configuration validates batch bounds and fallback credentials', () => {
  for (const size of [2, 6, 3.5]) assert.throws(() => readConfig({ COMMENTARY_BATCH_SIZE: size }))
  assert.throws(() => readConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'key', AI_FALLBACK_PROVIDER: 'gemini' }))
  assert.equal(readConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'key', AI_FALLBACK_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'unverified' }).AI_FALLBACK_PROVIDER, '')
  assert.equal(readConfig({ COMMENTARY_BATCH_SIZE: 5 }).COMMENTARY_BATCH_SIZE, 5)
})

test('durable batch coverage, timed partial flush, alternate provider and sequence validation', {
  skip: !uri, timeout: 15000
}, async t => {
  const dbName = 'batch_' + randomUUID().replaceAll('-', '')
  await mongoose.connect(uri, { dbName })
  const match = await ensureDemo()
  const batches = []
  const events = []
  let omit = false
  const requests = []
  const config = readConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'test', GEMINI_API_KEY: 'test',
    AI_FALLBACK_PROVIDER: 'gemini', GEMINI_FALLBACK_VERIFIED: 'true', COMMENTARY_BATCH_SIZE: 5, COMMENTARY_MAX_WAIT_MS: 300 })
  const ai = createAI(config, async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) })
    if (url.includes('api.groq.com')) return new Response(null, { status: 429, headers: { 'retry-after': '60' } })
    const { deliveries } = JSON.parse(JSON.parse(options.body).contents[0].parts[0].text)
    batches.push(deliveries.map(d => d.context.seq))
    const lines = deliveries.reverse().map(({ context }) => ({
      seq: String(context.seq), opening: 'start0', ending: 'end' + (context.seq % 2)
    }))
    if (omit) lines.pop()
    const text = JSON.stringify({ lines })
    const parts = [{ thought: true, text: 'ignored' }, { text: text.slice(0, 9) }, { text: text.slice(9) }]
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts } }] })
  })
  const worker = commentaryQueue(ai, event => events.push(event))
  t.after(async () => {
    await worker.stop()
    if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })
  for (let i = 0; i < 15; i++) await appendDelivery(match, i % 2 ? 4 : 6, true)
  await worker.recover('demo')
  await worker.drain()
  assert.deepEqual(batches.map(b => b.length), [5, 5, 5])
  assert.equal(new Set(events.map(e => e.seq)).size, 15)
  for (const ball of await history('demo', 0)) {
    assert.equal(ball.commentaryStatus, 'ready')
    assert.ok(ball.commentary.includes(ball.total + '/' + ball.wickets))
    assert.equal(ball.commentary.includes('overs.'), Boolean(ball.seq % 2))
  }
  const next = await appendDelivery(match, 'wide', true)
  worker.enqueue(next)
  worker.enqueue(next)
  await wait(40)
  assert.equal(batches.length, 3)
  for (let i = 0; i < 100 && events.length < 16; i++) await wait(20)
  assert.deepEqual(batches.at(-1), [16])
  assert.equal(events.length, 16)
  assert.equal(ai.usage.fallbacks, 4)
  assert.equal(requests[0].body.model, 'openai/gpt-oss-20b')
  const format = requests[0].body.response_format
  assert.equal(requests[0].body.max_completion_tokens, 640)
  assert.equal(format.type, 'json_schema')
  assert.equal(format.json_schema.strict, true)
  assert.deepEqual(format.json_schema.schema.properties.lines.items.properties.seq.enum, ['1','2','3','4','5'])
  assert.match(requests[1].url, /gemini-3\.1-flash-lite:generateContent$/)
  assert.deepEqual(requests[1].body.generationConfig.responseJsonSchema, format.json_schema.schema)
  omit = true
  for (let i = 0; i < 3; i++) worker.enqueue(await appendDelivery(match, 1, true))
  await worker.drain()
  const rejected = await history('demo', 16)
  assert.equal(rejected.length, 3)
  assert.deepEqual(batches.slice(-2), [[17,18,19], [17]])
  assert.equal(rejected[0].commentaryStatus, 'unavailable')
  assert.ok(rejected.slice(1).every(b => b.commentary && b.commentaryStatus === 'ready'))
  assert.equal(events.length, 19)
})

test('Groq partial output preserves persisted rows and only repairs ambiguous or invalid IDs', {
  skip: !uri, timeout: 10000
}, async t => {
  const dbName = 'repair_' + randomUUID().replaceAll('-', '')
  await mongoose.connect(uri, { dbName })
  const match = await ensureDemo()
  const events = []
  const calls = []
  const logs = []
  t.mock.method(console, 'warn', (...args) => logs.push(JSON.stringify(args)))
  const config = readConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'private-key' })
  const row = seq => ({ seq: String(seq), opening: 'start0', ending: 'end0' })
  const ai = createAI({ ...config, AI_TPM: 30000 }, async (_, options) => {
    const { deliveries } = JSON.parse(JSON.parse(options.body).messages[1].content)
    const ids = deliveries.map(d => d.context.seq)
    calls.push(ids)
    let lines = ids.map(row)
    if (calls.length === 1) {
      lines = [row(4), row(1), row(1), { ...row(2), ending: 'private-invalid' }, row(999)]
    } else if (calls.length === 2) {
      const saved = await history('demo', 3)
      assert.equal(saved[0].commentaryStatus, 'ready')
      assert.deepEqual(events.map(e => e.seq), [4])
      lines.reverse()
    } else if (calls.length === 3) {
      return Response.json({ error: { code: 'json_validate_failed', message: 'private error in response_format',
        failed_generation: 'private-values' } }, { status: 400 })
    } else if (calls.length === 4) {
      const body = JSON.parse(options.body)
      assert.equal(body.response_format.type, 'json_object')
      assert.equal(body.max_completion_tokens, 512)
      assert.deepEqual(Object.keys(deliveries[0].context), ['seq'])
      const content = JSON.stringify(Object.fromEntries(ids.map(id => ['ball_' + id, 'start1_end0'])))
      return Response.json({ choices: [{ message: { content } }] })
    } else if (calls.length === 5 || calls.length === 6) {
      return Response.json({ choices: [{ message: { content: '{private' } }] })
    }
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ lines }) } }] })
  })
  const worker = commentaryQueue(ai, e => events.push(e))
  t.after(async () => {
    await worker.stop()
    if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })
  for (let i = 0; i < 12; i++) {
    worker.enqueue(await appendDelivery(match, 1, true))
    if (i % 4 === 3) await worker.drain()
  }
  assert.deepEqual(calls, [[1,2,3,4], [1,2,3], [5,6,7,8], [5,6,7,8], [9,10,11,12], [9,10,11,12]])
  assert.equal(events.length, 12)
  assert.equal(new Set(events.map(e => e.seq)).size, 12)
  for (const ball of await history('demo', 0)) {
    if (ball.seq <= 8) assert.ok(ball.commentary.includes(ball.seq + '/0'))
    else assert.equal(ball.commentaryStatus, 'unavailable')
  }
  const output = logs.join('')
  assert.match(output, /duplicate_sequence/)
  assert.match(output, /unexpected_sequence/)
  assert.match(output, /"field":"ending"/)
  assert.match(output, /"status":400.*json_validate_failed.*response_format/)
  assert.match(output, /"status":200.*invalid_json/)
  assert.doesNotMatch(output, /private|deliveries|striker/)
})

test('old pending work expires, long quota blocks end visibly and new balls recover', {
  skip: !uri, timeout: 10000
}, async t => {
  const dbName = 'backlog_' + randomUUID().replaceAll('-', '')
  await mongoose.connect(uri, { dbName })
  const match = await ensureDemo()
  const events = []
  let blocked = true
  const ai = createAI(readConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'fixture' }), async (_, options) => {
    const { deliveries } = JSON.parse(JSON.parse(options.body).messages[1].content)
    const lines = deliveries.map(({ context }) => ({ seq: context.seq, opening: 'start0', ending: 'end0' }))
    return Response.json({ choices: [{ message: { content: JSON.stringify({ lines }) } }] })
  })
  ai.commentaryBlocked = () => blocked
  const queue = commentaryQueue(ai, event => events.push(event))
  t.after(async () => {
    await queue.stop()
    if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })
  for (let i = 0; i < 26; i++) await appendDelivery(match, 1, true)
  await queue.recover('demo')
  await queue.drain()
  assert.equal(ai.usage.calls, 0)
  assert.equal(events.length, 24)
  assert.ok(events.every(e => e.commentaryStatus === 'quota_exhausted'))
  assert.equal(queue.initialStatus(), 'quota_exhausted')
  await appendDelivery(match, 1, queue.initialStatus())
  blocked = false
  assert.equal(queue.initialStatus(), 'pending')
  for (let i = 0; i < 5; i++) queue.enqueue(await appendDelivery(match, 4, true))
  await queue.drain()
  const rows = await history('demo', 0)
  assert.equal(rows.length, 32)
  assert.ok(rows.slice(0, 2).every(r => r.commentaryStatus === 'unavailable'))
  assert.ok(rows.slice(2, 27).every(r => r.commentaryStatus === 'quota_exhausted'))
  assert.ok(rows.slice(27).every(r => r.commentaryStatus === 'ready'))
  assert.equal(ai.usage.calls, 1)
})

test('a failed admission check skips AI safely without throwing into the simulator', () => {
  const worker = commentaryQueue({
    enabled: true, batching: {}, commentaryBlocked() { throw new Error('bad counter') }
  }, () => {})
  assert.equal(worker.initialStatus(), 'unavailable')
})
