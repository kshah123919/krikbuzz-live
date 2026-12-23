import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import mongoose from 'mongoose'
import WebSocket from 'ws'
import { ensureDemo, appendDelivery } from '../src/store.js'

const uri = process.env.TEST_MONGODB_URI

test('50 live clients, ten reconnects, multi-page cycle replay and process restart', {
  skip: !uri && 'Set TEST_MONGODB_URI', timeout: 45000
}, async t => {
  const db = 'live_test_' + randomUUID().replaceAll('-', '')
  const url = new URL(uri)
  url.pathname = '/' + db
  await mongoose.connect(url.href)
  let child
  const fans = Array.from({ length: 50 }, () => ({ events: [] }))
  async function stop() {
    if (child?.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
  }
  t.after(async () => {
    for (const fan of fans) fan.socket?.terminate()
    await stop()
    if (mongoose.connection.name === db) await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })

  const match = await ensureDemo()
  // Ten wickets for zero, then a winning wide. Three cycles span two pages.
  for (let cycle = 0; cycle < 3; cycle++) {
    for (let i = 0; i < 10; i++) await appendDelivery(match, 'wicket')
    await appendDelivery(match, 'wide')
  }
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  async function start() {
    child = spawn(process.execPath, ['src/index.js'], {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, MONGODB_URI: url.href, PORT: String(port) }
    })
    for await (const chunk of child.stdout) {
      if (chunk.toString().includes('API listening')) return
    }
    throw new Error('API startup failed')
  }
  async function connect(fan) {
    const since = fan.events.at(-1)?.seq ?? 0
    const socket = new WebSocket('ws://127.0.0.1:' + port + '/ws?matchId=demo&since=' + since)
    fan.socket = socket
    socket.on('message', data => {
      const ball = JSON.parse(data)
      fan.events.push({ ...ball, latency: Date.now() - Date.parse(ball.createdAt) })
    })
    await once(socket, 'open')
  }
  async function waitFor(seq, group = fans) {
    while (group.some(f => f.events.length < seq)) await sleep(10)
    for (const fan of group) {
      assert.deepEqual(fan.events.map(b => b.seq), Array.from({ length: seq }, (_, i) => i + 1))
      assert.ok(fan.events.every(b => b.type === 'ball' && b.matchId === 'demo'))
    }
  }

  await start()
  await Promise.all(fans.map(connect))
  await waitFor(33)
  assert.equal(fans[0].events.at(-1).state.status, 'complete')
  await waitFor(38)
  assert.equal(fans[0].events[33].cycle, 4)
  const samples = fans.flatMap(f => f.events.slice(33).map(b => b.latency)).sort((a, b) => a - b)
  const percentile = p => samples[Math.ceil(samples.length * p / 100) - 1]
  t.diagnostic(JSON.stringify({ samples: samples.length, p50: percentile(50),
    p95: percentile(95), p99: percentile(99), max: percentile(100) }))
  assert.equal(samples.length, 250)
  assert.ok(samples.every(ms => ms >= 0 && ms < 1000))

  const returning = fans.slice(0, 10)
  for (const fan of returning) fan.socket.terminate()
  await waitFor(40, fans.slice(10))
  await Promise.all(returning.map(connect))
  await waitFor(41)
  await stop()
  await start()
  await Promise.all(fans.map(connect))
  await waitFor(42)
})
