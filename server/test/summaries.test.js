import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import mongoose from 'mongoose'
import { ensureDemo, appendDelivery } from '../src/store.js'
import { Summary, recoverSummaries, summarize } from '../src/summaries.js'
import { createAI } from '../src/ai.js'
import { readConfig } from '../src/config.js'

test('gateway requires Redis, Mongo and a trusted bare writer origin', () => {
  const env = { INSTANCE_ROLE: 'gateway', MONGODB_URI: 'mongodb://localhost/demo', REDIS_URL: 'redis://localhost' }
  assert.throws(() => readConfig(env))
  assert.throws(() => readConfig({ ...env, WRITER_ORIGIN: 'http://example.org' }))
  assert.throws(() => readConfig({ ...env, WRITER_ORIGIN: 'https://example.org/api' }))
  assert.equal(readConfig({ ...env, WRITER_ORIGIN: 'https://example.org' }).INSTANCE_ROLE, 'gateway')
})

test('innings boundaries, grounded AI choices, atomic claims, quota and restart handling',
  { skip: !process.env.TEST_MONGODB_URI }, async t => {
  const db = 'summary_' + randomUUID().replaceAll('-', '')
  const uri = new URL(process.env.TEST_MONGODB_URI)
  uri.pathname = '/' + db
  await mongoose.connect(uri.href)
  t.after(async () => {
    if (mongoose.connection.name === db) await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })
  await Summary.init()
  const match = await ensureDemo()
  const events = []
  const notify = event => events.push(event)
  let calls = 0
  const ai = { enabled: true, async run(_, facts, contract, task) {
    calls++
    assert.equal(task, 'summary')
    return contract.parse({ batting: 'batting0', bowling: 'bowling0', match: 'match0' })
  } }
  async function collapse() {
    let event
    for (let i = 0; i < 10; i++) event = await appendDelivery(match, 'wicket')
    return event
  }
  await summarize(await appendDelivery(match, 6), ai, notify)
  assert.equal(await Summary.countDocuments(), 0)
  const first = await collapse()
  first.state.innings[0].batting[0].name = 'Invented'
  await Promise.all([summarize(first, ai, notify), summarize(first, ai, notify)])
  assert.equal(calls, 1)
  assert.equal(events.length, 2)
  const row = await Summary.findOne().lean()
  assert.equal(row.status, 'ready')
  assert.equal(row.highlights.length, 3)
  assert.match(row.highlights[0], /Avi Sen scored 6/)
  assert.match(row.highlights[1], /took 5 for/)
  assert.match(row.highlights[2], /Target 7/)
  await collapse()
  await recoverSummaries('demo', ai, notify)
  await recoverSummaries('demo', ai, notify)
  assert.equal(calls, 2)
  assert.equal(await Summary.countDocuments({ status: 'ready' }), 2)
  await summarize(await collapse(), { enabled: true, run: async () => ({ batting: 'invented' }) }, notify)
  const bad = await Summary.findOne({ cycle: 2 }).lean()
  assert.equal(bad.status, 'unavailable')
  assert.deepEqual(bad.highlights, [])
  const config = readConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'fixture' })
  const limited = createAI(config, async () => new Response(null, { status: 429, headers: { 'Retry-After': '60' } }))
  await summarize(await appendDelivery(match, 'wide'), limited, notify)
  assert.equal(limited.usage.calls, 1)
  limited.close()
  assert.equal(await Summary.countDocuments({ status: 'quota_exhausted' }), 1)
  const interrupted = await collapse()
  await Summary.create({ matchId: 'demo', cycle: 3, innings: 1, seq: interrupted.seq, status: 'pending' })
  await recoverSummaries('demo', ai, notify)
  assert.equal(calls, 2)
  assert.equal(await Summary.countDocuments({ status: 'unavailable' }), 2)
})
