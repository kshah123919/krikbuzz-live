import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import mongoose from 'mongoose'
import * as store from '../src/store.js'
import { createApp } from '../src/app.js'
import { readConfig } from '../src/config.js'

const uri = process.env.TEST_MONGODB_URI
const options = { dbName: 'krik_test_' + randomUUID().replaceAll('-', '') }

test('MongoDB and HTTP integration', { skip: !uri && 'Set TEST_MONGODB_URI' }, async t => {
  await mongoose.connect(uri, options)
  const server = createApp(readConfig({}), store).listen(0, '127.0.0.1')
  t.after(async () => {
    server.close()
    if (mongoose.connection.name === options.dbName) await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port + '/api/matches'
  const get = (path = '') => fetch(base + path)
  const list = async () => (await get()).json()
  const match = await store.ensureDemo()

  await t.test('demo exists before the first ball and survives repeat initialization', async () => {
    await store.ensureDemo()
    const { matches } = await list()
    assert.equal(matches.length, 1)
    assert.equal(matches[0].id, 'demo')
    assert.equal(matches[0].seq, 0)
    assert.deepEqual(await (await get('/demo/balls')).json(), { balls: [] })
  })

  await t.test('MongoDB rejection cannot publish a phantom delivery or consume a sequence', async () => {
    const db = mongoose.connection.db
    const collMod = store.Ball.collection.name
    await db.command({ collMod, validator: { seq: { $lt: 0 } } })
    await assert.rejects(store.appendDelivery(match, 6), { code: 121 })
    assert.equal((await list()).matches[0].seq, 0)
    assert.deepEqual(await store.history('demo', 0), [])
    await db.command({ collMod, validator: {} })
    assert.equal((await store.appendDelivery(match, 1)).seq, 1)
  })

  await t.test('unique index rejects duplicate match sequences', async () => {
    const ball = await store.Ball.findOne().select('+state -_id').lean()
    await assert.rejects(store.Ball.create(ball), { code: 11000 })
  })

  await t.test('reopening the database recovers the complete score and next striker', async () => {
    const before = await list()
    await mongoose.disconnect()
    await mongoose.connect(uri, options)
    const restored = await store.ensureDemo()
    assert.deepEqual(await list(), before)
    const next = await store.appendDelivery(restored, 'wide')
    assert.equal(next.seq, 2)
    assert.equal(next.striker, match.teams[0].players[1])
  })

  await t.test('chase and loop preserve ordered history across innings and cycles', async () => {
    for (let i = 0; i < 10; i++) await store.appendDelivery(match, 'wicket')
    const chase = (await list()).matches[0]
    assert.equal(chase.target, 3)
    assert.equal(chase.innings.length, 2)
    await store.appendDelivery(match, 4)
    assert.equal((await list()).matches[0].status, 'complete')
    await store.appendDelivery(match, 6)
    const current = (await list()).matches[0]
    assert.equal(current.cycle, 2)
    assert.equal(current.seq, 14)
    assert.equal(current.innings[0].runs, 6)
    for (const since of [0, 1, 10, 13, 14, 99]) {
      const res = await get('/demo/balls?since=' + since)
      assert.equal(res.status, 200)
      const body = await res.json()
      assert.deepEqual(Object.keys(body), ['balls'])
      assert.deepEqual(body.balls.map(b => b.seq),
        Array.from({ length: 14 - since }, (_, i) => since + i + 1))
      assert.ok(body.balls.every(b => !('state' in b) && b.matchId === 'demo'))
    }
  })

  await t.test('invalid cursors and missing matches return client errors', async () => {
    for (const value of ['-1', '1.2', 'abc', '9007199254740992', '1&since=2']) {
      assert.equal((await get('/demo/balls?since=' + value)).status, 400)
    }
    assert.equal((await get('/missing/balls')).status, 404)
  })
})
