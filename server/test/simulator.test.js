import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSimulator } from '../src/simulator.js'

test('a slow write blocks overlapping ticks and shutdown waits for it', async () => {
  const pending = Promise.withResolvers()
  let calls = 0
  const simulator = createSimulator(() => {
    calls++
    return pending.promise
  })
  const first = simulator.tick()
  assert.equal(await simulator.tick(), undefined)
  assert.equal(calls, 1)
  let stopped = false
  const stop = simulator.stop().then(() => { stopped = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(stopped, false)
  pending.resolve({ seq: 1 })
  assert.deepEqual(await first, { seq: 1 })
  await stop
  assert.equal(stopped, true)
})

test('a failed tick returns no event and releases the guard', async () => {
  let attempts = 0
  const simulator = createSimulator(async () => {
    if (++attempts === 1) throw new Error('write failed')
    return { seq: 1 }
  })
  await assert.rejects(simulator.tick(), /write failed/)
  assert.deepEqual(await simulator.tick(), { seq: 1 })
})

test('one timer fires every 2500 ms and stops cleanly', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let deliveries = 0
  const simulator = createSimulator(async () => ++deliveries)
  simulator.start()
  simulator.start()
  t.mock.timers.tick(2499)
  assert.equal(deliveries, 0)
  t.mock.timers.tick(1)
  assert.equal(deliveries, 1)
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(2500)
  assert.equal(deliveries, 2)
  await simulator.stop()
  t.mock.timers.tick(2500)
  assert.equal(deliveries, 2)
})
