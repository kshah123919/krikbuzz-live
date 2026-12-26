import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import mongoose from 'mongoose'
import WebSocket from 'ws'
import { createClient } from '@redis/client'
import { ensureDemo, appendDelivery, watermark } from '../src/store.js'
import { Prediction } from '../src/predictions.js'
import { User } from '../src/user.js'
import jwt from 'jsonwebtoken'

const { TEST_REDIS_URL, TEST_MONGODB_URI } = process.env
async function until(ok) {
  for (let i = 0; i < 600; i++) {
    if (await ok()) return
    await sleep(25)
  }
  assert.fail('Timed out: ' + ok)
}

test('Redis writer and gateway, 50 fans, ownership, event types and subscriber recovery',
  { skip: !TEST_REDIS_URL || !TEST_MONGODB_URI, timeout: 60000 }, async t => {
  assert.ok(['localhost', '127.0.0.1'].includes(new URL(TEST_REDIS_URL).hostname))
  const mongo = new URL(TEST_MONGODB_URI)
  const db = 'hub_' + randomUUID().replaceAll('-', '')
  mongo.pathname = '/' + db
  const secret = randomUUID()
  const children = []
  const fans = Array.from({ length: 50 }, () => ({ seq: [], messages: [] }))
  const redis = createClient({ url: TEST_REDIS_URL })
  t.after(async () => {
    for (const fan of fans) fan.ws?.terminate()
    if (redis.isOpen) redis.destroy()
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode) continue
      child.kill()
      await once(child, 'exit')
    }
    if (mongoose.connection.name === db) await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })
  await redis.connect()
  await mongoose.connect(mongo.href)
  const match = await ensureDemo()
  for (let i = 0; i < 119; i++) await appendDelivery(match, 0)
  const user = await User.create({ name: 'Jo', email: 'jo@example.org', passwordHash: secret, role: 'fan' })
  const token = jwt.sign({}, secret, { issuer: 'krikbuzz', subject: user.id, expiresIn: '1h' })
  await Prediction.create({ userId: user.id, matchId: 'demo', innings: 1, cycle: 1, over: 20, bucket: '0-5' })
  async function start(writer, duplicate = false) {
    const probe = createServer().listen(0, '127.0.0.1')
    await once(probe, 'listening')
    const port = probe.address().port
    await new Promise(resolve => probe.close(resolve))
    const child = spawn(process.execPath, ['--import', './fixtures/slow-provider.js', 'src/index.js'], {
      cwd: new URL('../', import.meta.url),
      env: { MONGODB_URI: mongo.href, JWT_SECRET: secret, PORT: String(port), REDIS_URL: TEST_REDIS_URL,
        ...(writer ? { INSTANCE_ROLE: 'gateway', WRITER_ORIGIN: 'http://127.0.0.1:' + writer }
          : { AI_PROVIDER: 'groq', GROQ_API_KEY: 'test-only', COMMENTARY_BATCH_SIZE: '3' }) }
    })
    children.push(child)
    let logs = ''
    child.stdout.on('data', chunk => { logs += chunk })
    child.stderr.on('data', chunk => { logs += chunk })
    await until(() => child.exitCode !== null || logs.includes('API listening'))
    assert.match(logs, duplicate ? /Another simulator owns/ : /API listening/)
    return port
  }
  const writer = await start()
  const gateway = await start(writer)
  const base = 'http://127.0.0.1:' + gateway + '/api/matches/demo'
  const samples = []
  async function connect(fan, i) {
    const ws = new WebSocket('ws://127.0.0.1:' + (i % 2 ? gateway : writer) +
      '/ws?matchId=demo&since=' + (fan.seq.at(-1) ?? 118))
    fan.ws = ws
    ws.on('message', data => {
      const event = JSON.parse(data)
      if (event.type !== 'ball') return fan.messages.push(event)
      fan.seq.push(event.seq)
      if (event.seq > 119 && event.seq <= 124) samples.push(Date.now() - Date.parse(event.createdAt))
    })
    await once(ws, 'open')
  }
  await sleep(1050)
  await Promise.all(fans.map(connect))
  await start(null, true)
  const chat = await fetch(base + '/chat', { method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'What a spell!' }) })
  assert.equal(chat.status, 201)
  await until(() => fans.every(f => f.seq.includes(124)))
  samples.sort((a, b) => a - b)
  t.diagnostic(JSON.stringify({ samples: samples.length, p50: samples[124], p95: samples[237],
    p99: samples[247], max: samples.at(-1) }))
  assert.equal(samples.length, 250)
  assert.ok(samples.every(ms => ms >= 0 && ms < 1000))
  await until(() => fans.every(f => ['chat', 'summary', 'leaderboard', 'commentary']
    .every(type => f.messages.some(m => m.type === type))))
  const { summaries } = await (await fetch(base + '/summaries')).json()
  assert.equal(summaries.at(-1).highlights.length, 3)
  async function disconnectRedis(role) {
    const list = await redis.sendCommand(['CLIENT', 'LIST'])
    const own = list.split('\n').find(line => line.includes('name=' + role + '-' + db + ' '))
    const id = own.match(/id=(\d+)/)[1]
    await redis.sendCommand(['CLIENT', 'KILL', 'ID', id])
  }
  await disconnectRedis('gateway')
  await until(() => fans[1].ws.readyState === WebSocket.CLOSED)
  const gap = await watermark('demo') + 1
  await until(() => fans[0].seq.includes(gap))
  await sleep(1050)
  await Promise.all(fans.map((fan, i) => i % 2 && connect(fan, i)))
  await until(() => fans.every(f => f.seq.includes(gap + 1)))
  await disconnectRedis('writer')
  await until(() => fans[1].ws.readyState === WebSocket.CLOSED)
  await Promise.all(fans.map((fan, i) => i % 2 && connect(fan, i)))
  const end = await watermark('demo') + 1
  await until(() => fans.every(f => f.seq.includes(end)))
  for (const fan of fans) assert.deepEqual(fan.seq, Array.from({ length: end - 118 }, (_, i) => 119 + i))
})
