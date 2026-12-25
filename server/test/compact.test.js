import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import mongoose from 'mongoose'
import { compact, expand } from '../src/compact.js'
import { deliver, initialState, teams } from '../src/cricket.js'
import { selection, restoreLine } from '../src/phrases-v1.js'
import * as store from '../src/store.js'

test('v1 rejects missing checkpoints, inconsistent scoring, unknown selections and versions', () => {
  const before = initialState(teams)
  const { ball } = deliver(teams, before, 6)
  const row = compact({ ...ball, seq: 1 }, before)
  assert.deepEqual(expand(teams, null, row).state, deliver(teams, before, 6).state)
  for (const change of [{ cp: undefined }, { runs: 4 }, { k: 99 }, { v: 2 }]) {
    assert.throws(() => expand(teams, null, { ...row, ...change }))
  }
  assert.throws(() => selection({ ...ball, state: before }, 'unverified text'))
})

const uri = process.env.TEST_MONGODB_URI
test('legacy journal, compact replay, persisted phrases and cold restart agree with every original event',
  { skip: !uri }, async t => {
    const dbName = 'mixed_' + randomUUID().replaceAll('-', '')
    await mongoose.connect(uri, { dbName })
    t.after(async () => {
      if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase()
      await mongoose.disconnect()
    })
    const match = await store.ensureDemo()
    let state = initialState(match.teams)
    const expected = []
    const outcomes = ['wide', 'no-ball', 'wicket', 1, 2, 4, 6, 0, 'wicket']
    for (let seq = 1; seq <= 350; seq++) {
      const step = deliver(match.teams, state, outcomes[seq % outcomes.length])
      const event = { matchId: 'demo', seq, ...step.ball, createdAt: new Date(1700000000000 + seq * 2500),
        commentaryStatus: 'ready', state: step.state }
      if (seq <= 17) {
        event.commentary = 'Original archived line ' + seq
        await store.Ball.create(event)
      } else {
        event.commentary = restoreLine(event, seq % 4)
        await store.Ball.create({ ...compact(event, state), createdAt: event.createdAt, k: selection(event, event.commentary) })
      }
      expected.push(event)
      state = step.state
    }
    await mongoose.disconnect()
    await mongoose.connect(uri, { dbName })
    assert.ok(state.cycle > 1)
    assert.deepEqual(await store.readBall('demo'), expected.at(-1))
    for (const since of [0, 15, 17, 62, 63, 64, 126, 128, 262, 344]) {
      assert.deepEqual(await store.replayBatch('demo', since, 350), expected.slice(since, since + 32))
    }
    assert.deepEqual(await store.history('demo', 0), expected.map(({ state, ...ball }) => ball))
    const next = await store.appendDelivery(match, 1)
    assert.equal(next.seq, 351)
    assert.deepEqual(next.state, deliver(match.teams, state, 1).state)
    const raw = await store.Ball.collection.findOne({ seq: 351 })
    assert.equal(raw.state, undefined)
    assert.equal(raw.cp, undefined)
    assert.equal(raw.striker, undefined)
    assert.equal(await store.Ball.countDocuments({ cp: { $exists: true } }), 5)
  })
