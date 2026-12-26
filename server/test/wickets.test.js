import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import mongoose from 'mongoose'
import webpush from 'web-push'
import { createApp } from '../src/app.js'
import { readConfig } from '../src/config.js'
import { registerWickets, Device, notifyWicket, pushOptions } from '../src/wickets.js'
import * as store from '../src/store.js'

test('push stays disabled without VAPID configuration', async () => {
  assert.equal(pushOptions(readConfig({})), undefined)
  registerWickets(null, {}, null)
  await notifyWicket({ wicket: true }, undefined, () => assert.fail())
})

const uri = process.env.TEST_MONGODB_URI
test('real subscription routes, VAPID encryption, atomic wicket deduplication and opt-out',
  { skip: !uri }, async t => {
    const dbName = 'wickets_' + randomUUID().replaceAll('-', '')
    await mongoose.connect(uri, { dbName })
    const vapid = webpush.generateVAPIDKeys()
    const config = readConfig({ JWT_SECRET: randomUUID(), VAPID_SUBJECT: 'mailto:test@example.org',
      VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey })
    const server = createApp(config, store).listen(0, '127.0.0.1')
    t.after(async () => {
      server.close()
      if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase()
      await mongoose.disconnect()
    })
    await once(server, 'listening')
    await Device.init()
    const base = 'http://127.0.0.1:' + server.address().port
    const url = base + '/api/matches/demo/wickets'
    const match = await store.ensureDemo()
    const earlier = await store.appendDelivery(match, 'wicket')
    assert.equal((await fetch(url)).status, 401)
    const signup = await fetch(base + '/api/auth/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Viewer', email: 'viewer@example.org', password: randomUUID() }) })
    const { token } = await signup.json()
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
    const result = await fetch(url, { headers })
    assert.deepEqual(await result.json(), { publicKey: vapid.publicKey })
    const device = { endpoint: 'https://fcm.googleapis.com/fcm/send/fixture',
      keys: { p256dh: webpush.generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') } }
    const update = (data, method = 'POST') => fetch(url, { headers, method, body: JSON.stringify(data) })
    for (const endpoint of ['http://127.0.0.1/', 'https://fcm.googleapis.com.example.org/evil', 'https://example.org/']) {
      assert.equal((await update({ ...device, endpoint })).status, 400)
    }
    assert.equal((await update(device)).status, 204)
    assert.equal((await update(device)).status, 204)
    assert.equal(await Device.countDocuments(), 1)
    const calls = []
    const notify = event => notifyWicket(event, pushOptions(config), async (subscription, payload, options) => {
      const request = webpush.generateRequestDetails(subscription, payload, options)
      calls.push({ payload: JSON.parse(payload), signed: !!request.headers.Authorization,
        encrypted: !request.body.includes('bowled') })
    })
    await notify(earlier)
    await notify(await store.appendDelivery(match, 4))
    const wicket = await store.appendDelivery(match, 'wicket')
    await Promise.all([notify(wicket), notify(wicket)])
    await notify(wicket)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].payload.seq, wicket.seq)
    assert.ok(calls[0].encrypted && calls[0].signed)
    await store.replayBatch('demo', 0, wicket.seq)
    assert.equal(calls.length, 1)
    assert.equal((await update(device, 'DELETE')).status, 204)
    assert.equal(await Device.countDocuments(), 0)
    assert.equal((await update(device)).status, 204)
    await notifyWicket(await store.appendDelivery(match, 'wicket'), pushOptions(config),
      async () => { throw Object.assign(new Error(), { statusCode: 410 }) })
    assert.equal(await Device.countDocuments(), 0)
  })
