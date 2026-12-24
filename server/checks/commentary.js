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
import { commentaryQueue } from '../src/commentary.js'
import { attachHub } from '../src/hub.js'
import { createSimulator } from '../src/simulator.js'

const config = readConfig({ ...process.env, NODE_ENV: 'test' })
const ai = createAI(config)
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
let socket, simulator
const started = Date.now()
function latency(values) {
  values.sort((a, b) => a - b)
  const at = p => values[Math.ceil(values.length * p) - 1] ?? null
  return { p50: at(0.5), p95: at(0.95), max: at(1) }
}
try {
  await mongoose.connect('mongodb://127.0.0.1:27017', { dbName, serverSelectionTimeoutMS: 5000 })
  const match = await store.ensureDemo()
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
    const ball = await store.appendDelivery(match, undefined, true)
    hub.publish(ball)
    queue.enqueue(ball)
    sent++
  })
  simulator.start()
  while (sent < count && Date.now() - started < count * 2500 + 15000) await wait(100)
  await simulator.stop()
  // Let the normal batch timeout fire before flushing outstanding work.
  const until = Date.now() + config.COMMENTARY_MAX_WAIT_MS + 95000
  while (lines.size < sent && Date.now() < until) await wait(100)
  const balls = await store.history('demo', 0)
  const received = balls.filter(b => delivered.has(b.seq))
  const ready = received.filter(b => b.commentaryStatus === 'ready' && b.commentary && lines.get(b.seq)?.commentary === b.commentary)
  const missing = balls.filter(b => !ready.includes(b)).map(b => b.seq)
  console.log(JSON.stringify({ primary: config.AI_PROVIDER, fallback: config.AI_FALLBACK_PROVIDER || 'disabled',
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
