import { randomBytes } from 'node:crypto'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../src/app.js'
import { readConfig, socketOrigins } from '../src/config.js'

const config = readConfig({})
const server = createApp(config).listen(0, '127.0.0.1')
await once(server, 'listening')
after(() => server.close())
const base = 'http://127.0.0.1:' + server.address().port

test('health returns the exact competition response', async () => {
  const res = await fetch(base + '/api/health')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /^application\/json/)
  assert.equal(await res.text(), '{"status":"ok"}')
})

test('only the configured origin gets CORS permission', async () => {
  for (const origin of [config.CLIENT_ORIGIN, 'https://other.example']) {
    const res = await fetch(base + '/api/health', { headers: { origin } })
    assert.equal(res.headers.get('access-control-allow-origin'),
      origin === config.CLIENT_ORIGIN ? origin : null)
  }
})

test('malformed JSON gets a sanitized error', async () => {
  const res = await fetch(base, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{private'
  })
  assert.equal(res.status, 400)
  assert.deepEqual(await res.json(), { error: 'Invalid request' })
})

test('unknown routes return JSON', async () => {
  const res = await fetch(base + '/missing')
  assert.equal(res.status, 404)
  assert.deepEqual(await res.json(), { error: 'Not found' })
})

test('rejects invalid settings and requires MongoDB in production', () => {
  for (const env of [{ PORT: '0' }, { CLIENT_ORIGIN: 'https://example.org/path' },
    { MONGODB_URI: 'invalid' }, { NODE_ENV: 'production' }]) {
    assert.throws(() => readConfig(env), /Invalid configuration/)
  }
  const uri = 'mongodb://127.0.0.1/krikbuzz'
  assert.throws(() => readConfig({ NODE_ENV: 'production', MONGODB_URI: uri }), /JWT_SECRET/)
  assert.equal(readConfig({ NODE_ENV: 'production', CLIENT_ORIGIN: 'https://fans.example', JWT_SECRET: randomBytes(32).toString('hex'), MONGODB_URI: uri }).MONGODB_URI, uri)
})

test('Codespaces development selects only the forwarded frontend origin', () => {
  const env = {
    CODESPACES: 'true', CODESPACE_NAME: 'krik-check',
    GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: 'app.github.dev',
    CLIENT_ORIGIN: 'http://localhost:5173'
  }
  assert.equal(readConfig(env).CLIENT_ORIGIN, 'https://krik-check-5173.app.github.dev')
  const config = readConfig(env)
  assert.deepEqual(socketOrigins(config, env), [config.CLIENT_ORIGIN,
    'http://localhost:5173', 'http://127.0.0.1:5173', 'http://[::1]:5173'])
  assert.deepEqual(socketOrigins({ ...config, NODE_ENV: 'production' }, env), [config.CLIENT_ORIGIN])
  const custom = 'https://sports.example.org'
  assert.deepEqual(socketOrigins(readConfig({ ...env, CLIENT_ORIGIN: custom }), env), [custom])
  assert.equal(readConfig({ ...env, CLIENT_ORIGIN: custom }).CLIENT_ORIGIN, custom)
  assert.equal(readConfig({ ...env, CODESPACES: 'false' }).CLIENT_ORIGIN, env.CLIENT_ORIGIN)
  assert.throws(() => readConfig({ ...env, NODE_ENV: 'production', JWT_SECRET: randomBytes(32).toString('hex'),
    MONGODB_URI: 'mongodb://localhost/test' }), /CLIENT_ORIGIN/)
})

test('production requires a secure frontend and explicitly configured proxy trust', () => {
  const env = { NODE_ENV: 'production', JWT_SECRET: randomBytes(32).toString('hex'),
    MONGODB_URI: 'mongodb://localhost/test' }
  assert.throws(() => readConfig(env), /CLIENT_ORIGIN/)
  const config = readConfig({ ...env, CLIENT_ORIGIN: 'https://fans.example' })
  assert.equal(createApp(config).get('trust proxy'), false)
  assert.throws(() => readConfig({ ...config, TRUST_PROXY_HOPS: 'true' }), /TRUST_PROXY_HOPS/)
  assert.equal(createApp(readConfig({ ...config, TRUST_PROXY_HOPS: '1' })).get('trust proxy'), 1)
})
