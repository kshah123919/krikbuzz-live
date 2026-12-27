// Use an isolated local database, the real simulator cadence and native socket.
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import mongoose from 'mongoose'
import WebSocket from 'ws'
import * as store from '../src/store.js'
import { readConfig } from '../src/config.js'
import { createAI } from '../src/ai.js'
import { deliver, initialState, teams } from '../src/cricket.js'
import { Summary, ended, summarize } from '../src/summaries.js'
import { commentaryQueue, describe } from '../src/commentary.js'
import { attachHub } from '../src/hub.js'
import { createSimulator } from '../src/simulator.js'

const config = readConfig({ ...process.env, NODE_ENV: 'test' })
const verifyGemma = process.argv.includes('--gemma')
const attempts = []
const base = 'https://generativelanguage.googleapis.com/v1beta/models/'
const endpoint = base + config.GEMMA_MODEL
async function measure(url, options) {
  const model = [config.GEMMA_MODEL, config.GEMMA_FALLBACK_MODEL].find(id => id && url === base + id + ':generateContent')
  if (!model) throw new Error('Unexpected verification provider')
  const sample = { time: Date.now(), model }
  attempts.push(sample)
  const response = await fetch(url, options)
  const data = await response.clone().json().catch(() => null)
  sample.status = response.status
  sample.tokens = data?.usageMetadata?.totalTokenCount
  return response
}
const ai = createAI(config, verifyGemma ? measure : fetch)
if (verifyGemma) {
  if (config.AI_BACKGROUND_PROVIDER !== 'gemma' || config.COMMENTARY_BATCH_SIZE !== 5 ||
      config.COMMENTARY_MAX_WAIT_MS < 10500) {
    throw new Error('Set AI_BACKGROUND_PROVIDER=gemma, COMMENTARY_BATCH_SIZE=5 and COMMENTARY_MAX_WAIT_MS=11000')
  }
  try {
    const response = await fetch(endpoint, {
      headers: { 'x-goog-api-key': config.GEMINI_API_KEY }, redirect: 'error', signal: AbortSignal.timeout(10000)
    })
    console.log('Model discovery HTTP', response.status)
    if (!response.ok || !(await response.json()).supportedGenerationMethods?.includes('generateContent')) {
      throw new Error('Model unavailable')
    }
    let state = initialState(teams)
    const probe = [4, 1, 'wide', 'wicket', 6].map((outcome, i) => {
      const next = deliver(teams, state, outcome)
      state = next.state
      return { ...next.ball, state, seq: i + 1 }
    })
    if ((await describe(ai, probe, false)).size !== 5) throw new Error('Incomplete structured output')
    console.log('PASS five grounded selections', config.GEMMA_MODEL, config.GEMMA_OUTPUT_MODE)
    attempts.length = 0
  } catch (error) {
    console.error('Gemma preflight failed. No sustained run.', error.cause?.code ?? error.reason ?? error.name)
    process.exit(1)
  }
}
function throughput() {
  const windows = attempts.map(({ time }) => attempts.filter(a => a.time > time - 60000 && a.time <= time))
  const complete = attempts.length > 0 && attempts.every(a => Number.isSafeInteger(a.tokens) && a.tokens > 0)
  const tokens = rows => rows.reduce((sum, a) => sum + a.tokens, 0)
  return {
    calls: attempts.length, unavailable503: attempts.filter(a => a.status === 503).length,
    alternateCalls: attempts.filter(a => a.model !== config.GEMMA_MODEL).length,
    reportedTokens: tokens(attempts.filter(a => Number.isSafeInteger(a.tokens))),
    unreportedAttempts: attempts.filter(a => !Number.isSafeInteger(a.tokens)).length,
    peakRPM: Math.max(0, ...windows.map(rows => rows.length)),
    peakTPM: complete ? Math.max(...windows.map(tokens)) : null,
    tokens: complete ? tokens(attempts) : null,
    projectedRPD: attempts.length * 288
  }
}
const count = Number(process.argv[2] ?? 24)
if (!ai.enabled || !Number.isInteger(count) || count < 12 || count > 1440) {
  console.error('Configure a primary AI provider and choose 12–1440 balls.')
  process.exit(1)
}
const dbName = 'commentary_check_' + randomUUID().replaceAll('-', '')
const server = createServer()
const hub = attachHub(server, store, config.CLIENT_ORIGIN)
const queue = commentaryQueue(ai, event => hub.notify(event))
const delivered = new Map()
const lines = new Map()
let socket, simulator, recap
const started = Date.now()
function latency(values) {
  values.sort((a, b) => a - b)
  const at = p => values[Math.ceil(values.length * p) - 1] ?? null
  return { p50: at(0.5), p95: at(0.95), max: at(1) }
}
try {
  await mongoose.connect('mongodb://127.0.0.1:27017', { dbName, serverSelectionTimeoutMS: 5000 })
  const match = await store.ensureDemo()
  if (verifyGemma) await Summary.init()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  socket = new WebSocket('ws://127.0.0.1:' + server.address().port + '/ws?matchId=demo&since=0',
    { origin: config.CLIENT_ORIGIN })
  socket.on('message', raw => {
    const event = JSON.parse(raw)
    if (event.type === 'ball') delivered.set(event.seq, Date.now())
    if (event.type === 'commentary') lines.set(event.seq, { ...event, received: Date.now() })
  })
  await once(socket, 'open')
  let sent = 0
  simulator = createSimulator(async () => {
    if (sent >= count) return
    // One complete 20-over innings at real cadence, with no early all-out.
    const outcome = verifyGemma ? [0, 1, 2, 4, 6, 1][sent % 6] : undefined
    const ball = await store.appendDelivery(match, outcome, true)
    hub.publish(ball)
    queue.enqueue(ball)
    if (verifyGemma && ended(ball)) recap = summarize(ball, ai, () => {}).catch(() => null)
    sent++
  })
  simulator.start()
  while (sent < count && Date.now() - started < count * 2500 + 15000) await wait(100)
  await simulator.stop()
  // Let the normal batch timeout fire before flushing outstanding work.
  const until = Date.now() + config.COMMENTARY_MAX_WAIT_MS + 95000
  while (lines.size < sent && Date.now() < until) await wait(100)
  if (verifyGemma) {
    await recap
    const summary = await Summary.findOne({ matchId: 'demo', cycle: 1, innings: 1 }).lean()
    const rates = throughput()
    console.log('Gemma run excluding preflight', rates, 'recap', summary?.status)
    if (summary?.status !== 'ready' || summary.highlights.length !== 3 || rates.tokens === null ||
        rates.peakRPM > 30 || rates.peakTPM > 16000 || rates.projectedRPD > 14400) process.exitCode = 1
  }
  const balls = await store.history('demo', 0)
  const received = balls.filter(b => delivered.has(b.seq))
  const ready = received.filter(b => b.commentaryStatus === 'ready' && b.commentary && lines.get(b.seq)?.commentary === b.commentary)
  const missing = balls.filter(b => !ready.includes(b)).map(b => b.seq)
  console.log(JSON.stringify({ primary: config.AI_PROVIDER, background: config.AI_BACKGROUND_PROVIDER || config.AI_PROVIDER, fallback: config.AI_FALLBACK_PROVIDER || 'disabled',
    durationMs: Date.now() - started, requested: count, delivered: received.length, ready: ready.length,
    coverage: ready.length / count, missing, ballMs: latency(received.map(b => delivered.get(b.seq) - b.createdAt)),
    commentaryMs: latency(ready.map(b => lines.get(b.seq).received - b.createdAt)), usage: ai.usage }))
  if (ready.length !== count || missing.length) process.exitCode = 1
} catch {
  console.error('Verification interrupted. Check MongoDB, socket and provider diagnostics.')
  process.exitCode = 1
} finally {
  await simulator?.stop()
  await queue.stop()
  socket?.terminate()
  hub.close()
  server.close()
  if (mongoose.connection.name === dbName && mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase()
  await mongoose.disconnect()
}
