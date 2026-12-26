import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import WebSocket from 'ws'
import { attachHub } from '../src/hub.js'

async function setup(t, store, heartbeat) {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const hub = attachHub(server, store, 'http://localhost:5173', heartbeat)
  const url = 'ws://127.0.0.1:' + server.address().port + '/ws?matchId=demo&since='
  t.after(() => {
    hub.close()
    server.close()
  })
  return { hub, url }
}

test('register before querying, discard overlap, drain during replay then isolate live matches', { timeout: 3000 }, async t => {
  const event = seq => ({ seq, matchId: 'demo' })
  const { hub, url } = await setup(t, {
    watermark() {
      hub.publish(event(2))
      return 3
    },
    async replayBatch(id, since) {
      if (since === 0) hub.publish(event(4))
      return [event(since + 1)]
    }
  })
  const ws = new WebSocket(url + 0)
  const received = []
  ws.on('message', data => received.push(JSON.parse(data).seq))
  while (received.length < 4) await sleep(5)
  hub.publish({ seq: 5, matchId: 'other' })
  hub.publish(event(5))
  hub.publish(event(6))
  while (received.length < 6) await sleep(5)
  assert.deepEqual(received, [1, 2, 3, 4, 5, 6])
  assert.equal(ws.readyState, WebSocket.OPEN)
})

test('invalid cursors, origins and match IDs are rejected', { timeout: 3000 }, async t => {
  const { url } = await setup(t, { watermark: id => id === 'demo' ? 0 : null })
  for (const cursor of ['-1', '', 'NaN', '1.1', '9007199254740992', '1&since=1']) {
    await assert.rejects(once(new WebSocket(url + cursor), 'open'), /400/)
  }
  await assert.rejects(once(new WebSocket(url + 0, { origin: 'https://other.example' }), 'open'), /400/)
  const logs = []
  t.mock.method(console, 'warn', (...args) => logs.push(JSON.stringify(args)))
  await assert.rejects(once(new WebSocket(url + 0, { origin: 'https://private@evil.example/secret?q=private' }), 'open'), /400/)
  assert.match(logs.join(''), /expected.*localhost:5173.*received.*evil.example/)
  assert.doesNotMatch(logs.join(''), /secret|private/)
  for (const address of [url + 1, url.replace('demo', 'missing') + 0]) {
    assert.equal((await once(new WebSocket(address), 'close'))[0], 1008)
  }
})

test('heartbeat removes a client that never responds', { timeout: 3000 }, async t => {
  const { url } = await setup(t, { watermark: () => 0 }, 50)
  const ws = new WebSocket(url + 0, { autoPong: false })
  assert.equal((await once(ws, 'close'))[0], 1006)
})

test('a stalled replay has a bounded queue', { timeout: 3000 }, async t => {
  const { url, hub } = await setup(t, { watermark: () => new Promise(() => {}) })
  const ws = new WebSocket(url + 0)
  await once(ws, 'open')
  for (let seq = 1; seq <= 129; seq++) hub.publish({ seq, matchId: 'demo' })
  assert.equal((await once(ws, 'close'))[0], 1006)
})

test('a slow reader is disconnected when its transport backs up', { timeout: 5000 }, async t => {
  const { url, hub } = await setup(t, { watermark: () => 0 })
  const ws = new WebSocket(url + 0)
  await once(ws, 'open')
  ws.pause()
  const closed = once(ws, 'close')
  const data = 'a'.repeat(65536)
  for (let seq = 1; seq <= 300; seq++) hub.publish({ seq, matchId: 'demo', data })
  ws.resume()
  assert.equal((await closed)[0], 1006)
})
