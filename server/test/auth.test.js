import { test } from 'node:test'
import { once } from 'node:events'
import { randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { createApp } from '../src/app.js'
import { readConfig } from '../src/config.js'
import { User } from '../src/user.js'
import * as store from '../src/store.js'
import { createSimulator } from '../src/simulator.js'

const uri = process.env.TEST_MONGODB_URI
test('authentication and roles', { skip: !uri && 'Set TEST_MONGODB_URI' }, async t => {
  const db = 'auth_test_' + randomUUID().replaceAll('-', '')
  const url = new URL(uri)
  url.pathname = '/' + db
  await mongoose.connect(url.href)
  await User.init()
  const demo = await store.ensureDemo()
  const simulator = createSimulator(() => store.appendDelivery(demo))
  const secret = randomBytes(32).toString('hex')
  const server = createApp(readConfig({ JWT_SECRET: secret }), store, simulator).listen(0, '127.0.0.1')
  t.after(async () => {
    server.close()
    if (mongoose.connection.name === db) await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })
  await once(server, 'listening')
  async function request(path, data, token) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
      body: JSON.stringify(data)
    })
    return { status: response.status, body: await response.json() }
  }
  const password = randomBytes(24).toString('hex')
  const fan = { name: ' Fan ', email: ' FAN@example.org ', password, role: 'admin', isAdmin: true }
  const route = 'matches/demo/simulate'
  let session
  function checkSession(body) {
    assert.deepEqual(Object.keys(body).sort(), ['token', 'user'])
    assert.deepEqual(Object.keys(body.user).sort(), ['email', 'id', 'name', 'role'])
    assert.equal(body.user.role, 'fan')
    assert.equal(body.user.email, 'fan@example.org')
    assert.equal(body.user.name, 'Fan')
    const claims = jwt.verify(body.token, secret)
    assert.equal(claims.exp - claims.iat, 3600)
    assert.equal(claims.sub, body.user.id)
  }
  await t.test('concurrent normalized signups create one fan and exclude secrets', async () => {
    const results = await Promise.all([request('auth/signup', fan),
      request('auth/signup', { ...fan, email: 'fan@example.org' })])
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409])
    session = results.find(r => r.status === 201).body
    checkSession(session)
    assert.equal(await User.countDocuments(), 1)
    const stored = await User.findOne().select('+passwordHash')
    assert.match(stored.passwordHash, /^\$2[ab]\$12\$/)
    assert.ok(stored.createdAt && stored.updatedAt)
  })
  await t.test('login and refresh expose only public fields', async () => {
    const login = await request('auth/login', fan)
    assert.equal(login.status, 200)
    checkSession(login.body)
    const me = await request('auth/me', undefined, login.body.token)
    assert.deepEqual(me.body, { user: session.user })
  })
  await t.test('invalid email, blank name and unsafe password lengths fail validation', async () => {
    for (const fields of [{ email: 'bad' }, { name: ' ' }, { password: 'short' }, { password: '界'.repeat(25) }]) {
      assert.equal((await request('auth/signup', { ...fan, ...fields })).status, 400)
    }
  })
  await t.test('wrong password and unknown user give identical errors', async () => {
    const wrong = await request('auth/login', { ...fan, password: password + 'x' })
    assert.equal(wrong.status, 401)
    assert.deepEqual(await request('auth/login', { ...fan, email: 'unknown@example.org' }), wrong)
  })
  await t.test('missing, malformed, expired and incorrectly signed credentials return 401', async () => {
    const claims = { sub: session.user.id, iss: 'krikbuzz' }
    for (const token of [undefined, 'invalid', jwt.sign(claims, secret, { expiresIn: -1 }),
      jwt.sign(claims, randomBytes(32), { expiresIn: 100 })]) {
      assert.equal((await request(route, {}, token)).status, 401)
    }
  })
  await t.test('fan cannot simulate or supply a role', async () => {
    assert.equal((await request(route, { role: 'admin' }, session.token)).status, 403)
    assert.equal(await store.watermark('demo'), 0)
  })
  await t.test('CLI creates a new admin, refuses promotion and database demotion applies immediately', async () => {
    async function provision(email) {
      const child = spawn(process.execPath, ['src/create-admin.js', 'Operator', email], {
        cwd: new URL('../', import.meta.url), env: { ...process.env, MONGODB_URI: url.href }
      })
      child.stdin.end(password)
      return (await once(child, 'exit'))[0]
    }
    assert.equal(await provision(fan.email), 1)
    const email = 'operator@example.org'
    assert.equal(await provision(email), 0)
    const { body } = await request('auth/login', { email, password })
    assert.equal(body.user.role, 'admin')
    assert.deepEqual(await request(route, {}, body.token), { status: 200, body: { seq: 1 } })
    assert.equal(await store.watermark('demo'), 1)
    await User.updateOne({ email }, { role: 'fan' })
    assert.equal((await request(route, {}, body.token)).status, 403)
    await User.deleteOne({ email })
    assert.equal((await request(route, {}, body.token)).status, 401)
  })
  await t.test('signup and login share an IP limit while public viewing remains available', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await request('auth/login', {})).status, 400)
    assert.equal((await request('auth/signup', fan)).status, 429)
    assert.equal((await request('matches')).status, 200)
  })
})
