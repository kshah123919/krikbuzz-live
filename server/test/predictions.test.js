import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import mongoose from 'mongoose'
import jwt from 'jsonwebtoken'
import WebSocket from 'ws'
import { User } from '../src/user.js'
import { createApp } from '../src/app.js'
import { readConfig } from '../src/config.js'
import * as store from '../src/store.js'
import { Prediction, score, settle, submit } from '../src/predictions.js'

test('boundary values and both directions of adjacent scoring', () => {
  for (const [runs, points] of [[0, [10, 3, 0]], [5, [10, 3, 0]], [6, [3, 10, 3]],
    [10, [3, 10, 3]], [11, [0, 3, 10]], [42, [0, 3, 10]]]) {
    assert.deepEqual(['0-5', '6-10', '11+'].map(bucket => score(bucket, runs)), points)
  }
})

const uri = process.env.TEST_MONGODB_URI
test('real MongoDB predictions and leaderboard', { skip: !uri && 'Set TEST_MONGODB_URI', timeout: 30000 }, async t => {
  const db = 'picks_' + randomUUID().replaceAll('-', '')
  const url = new URL(uri)
  url.pathname = '/' + db
  await mongoose.connect(url.href)
  const secret = randomBytes(32).toString('hex')
  const config = readConfig({ JWT_SECRET: secret })
  const app = createApp(config, store)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    if (mongoose.connection.name === db) await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })
  const match = await store.ensureDemo()
  await Prediction.init()
  const fans = await User.create(['Ali', 'Bo', 'Cam', 'Dia', 'Admin'].map(name => ({
    name, email: name + '@example.org', passwordHash: randomUUID(), role: name === 'Admin' ? 'admin' : 'fan'
  })))
  const tokens = fans.map(f => jwt.sign({}, secret, { issuer: 'krikbuzz', subject: f.id, expiresIn: '1h' }))
  const base = 'http://127.0.0.1:' + server.address().port + '/api/matches/demo'
  const pick = { innings: 1, over: 1, bucket: '0-5' }
  const headers = i => i === undefined ? {} : { Authorization: 'Bearer ' + tokens[i] }
  const post = (i, data = pick) => fetch(base + '/predictions', {
    method: 'POST', headers: { ...headers(i), 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  })
  const board = async () => (await (await fetch(base + '/leaderboard')).json()).leaderboard
  const ball = outcome => store.appendDelivery(match, outcome)
  async function play(...values) {
    for (const value of values) await ball(value)
  }
  await t.test('fan-only, validated, public empty board', async () => {
    assert.equal((await post()).status, 401)
    assert.equal((await post(4)).status, 403)
    for (const fields of [{ bucket: '6+' }, { innings: 0 }, { over: 21 }, { over: 1.5 }]) {
      assert.equal((await post(0, { ...pick, ...fields })).status, 400)
    }
    assert.equal((await post(0, { ...pick, innings: 2 })).status, 409)
    assert.equal((await post(0, { ...pick, over: 2 })).status, 409)
    assert.deepEqual(await board(), [])
  })
  await t.test('concurrent duplicate posts, database uniqueness and private history', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => post(0)))
    assert.equal(results.filter(r => r.status === 201).length, 1)
    assert.equal(results.filter(r => r.status === 409).length, 7)
    assert.equal(await Prediction.countDocuments(), 1)
    await assert.rejects(Prediction.create({ ...pick, cycle: 1, matchId: 'demo', userId: fans[0]._id }), { code: 11000 })
    assert.equal((await post(1, { ...pick, bucket: '6-10' })).status, 201)
    assert.equal((await post(2, { ...pick, bucket: '11+' })).status, 201)
    const mine = await (await fetch(base + '/predictions', { headers: headers(0) })).json()
    assert.deepEqual(mine.predictions.map(p => p.userId), [fans[0].id])
  })
  await t.test('a racing first wide locks the over and all extras count exactly once', async () => {
    const [, late] = await Promise.all([ball('wide'), submit('demo', fans[3].id, pick)])
    assert.equal(late, null)
    assert.equal((await post(3)).status, 409)
    await play('no-ball', 0, 0, 1, 0, 0)
    assert.equal(await settle('demo'), false)
    await ball('wicket')
    await Promise.all([settle('demo'), settle('demo')])
    assert.equal(await settle('demo'), false)
    const rows = await board()
    assert.deepEqual(rows.map(r => [r.rank, r.name, r.points, r.correct, r.settled]),
      [[1, 'Ali', 10, 1, 1], [2, 'Bo', 3, 0, 1], [3, 'Cam', 0, 0, 1]])
    assert.equal((await Prediction.findOne()).runs, 3)
    assert.equal((await post(3)).status, 409)
  })
  await t.test('first no-ball locks, partial all-out over scores, never-started over is void', async () => {
    const second = { ...pick, over: 2 }
    const [accepted] = await Promise.all([submit('demo', fans[0].id, second), ball('no-ball')])
    assert.equal(accepted.bucket, '0-5')
    assert.equal((await post(3, second)).status, 409)
    await play(0, ...Array(5).fill('wicket'))
    await settle('demo')
    await post(0, { ...pick, over: 3 })
    await ball('wicket')
    await post(1, { ...pick, over: 4 })
    await play('wicket', 'wicket', 'wicket')
    await settle('demo')
    assert.equal((await Prediction.findOne({ over: 3 })).points, 10)
    assert.equal((await Prediction.findOne({ over: 4 })).status, 'void')
    assert.equal((await board())[0].points, 30)
  })
  await t.test('chase ends on one delivery and picks remain separate across loops', async () => {
    assert.equal((await post(0, { ...pick, innings: 2 })).status, 201)
    assert.equal((await post(3, { ...pick, innings: 2, bucket: '0-5' })).status, 201)
    await ball(6)
    await settle('demo')
    const rows = await board()
    assert.equal(rows[0].points, 33)
    assert.deepEqual(rows.slice(1, 3).map(r => r.userId), [fans[1].id, fans[3].id].sort())
    assert.equal((await post(0, { ...pick, cycle: 1 })).status, 409)
    assert.equal((await post(0)).status, 201)
    assert.equal(await Prediction.countDocuments({ userId: fans[0]._id, over: 1, innings: 1 }), 2)
    await play(0, 0, 0, 0, 0, 0)
    assert.equal((await Prediction.findOne({ cycle: 2 })).status, 'pending')
  })
  await t.test('restart settles interrupted work, broadcasts new settlements and preserves totals', async () => {
    const probe = createServer().listen(0, '127.0.0.1')
    await once(probe, 'listening')
    const port = probe.address().port
    await new Promise(resolve => probe.close(resolve))
    const child = spawn(process.execPath, ['src/index.js'], {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, AI_PROVIDER: '', AI_FALLBACK_PROVIDER: '', PORT: String(port), MONGODB_URI: url.href, JWT_SECRET: secret }
    })
    try {
      for await (const data of child.stdout) {
        if (data.toString().includes('API listening')) break
      }
      for (let n = 0; n < 60 && (await board())[0].points !== 43; n++) await delay(50)
      assert.equal((await board())[0].points, 43)
      const next = { ...pick, over: 2 }
      assert.equal((await post(0, next)).status, 201)
      const since = await store.watermark('demo')
      const socket = new WebSocket('ws://127.0.0.1:' + port + '/ws?matchId=demo&since=' + since)
      const messages = []
      socket.on('message', data => messages.push(JSON.parse(data)))
      await once(socket, 'open')
      // Extra deliveries do not count toward the six legal balls.
      for (let n = 0; n < 32 && messages.filter(m => m.type === 'ball' && m.legal).length < 6; n++) {
        const response = await fetch('http://127.0.0.1:' + port + '/api/matches/demo/simulate', {
          method: 'POST', headers: headers(4)
        })
        assert.equal(response.status, 200)
        const { seq } = await response.json()
        for (let wait = 0; wait < 50 && !messages.some(m => m.seq === seq); wait++) await delay(5)
      }
      for (let n = 0; n < 100 && !messages.some(m => m.type === 'leaderboard'); n++) await delay(100)
      socket.close()
      assert.ok(messages.some(m => m.type === 'leaderboard' && m.matchId === 'demo'))
      assert.equal((await board())[0].settled, 6)
      assert.equal(await settle('demo'), false)
    } finally {
      if (child.exitCode === null) {
        child.kill()
        await once(child, 'exit')
      }
    }
  })
})
