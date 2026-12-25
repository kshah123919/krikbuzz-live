// Explicit provider check. Never loaded by npm test or the preview.
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import mongoose from 'mongoose'
import WebSocket from 'ws'
import { createAI } from '../src/ai.js'
import { readConfig } from '../src/config.js'
import { commentaryQueue } from '../src/commentary.js'
import { attachHub } from '../src/hub.js'
import { createApp } from '../src/app.js'
import * as store from '../src/store.js'
import { Chat } from '../src/community.js'

const config = readConfig({ ...process.env, NODE_ENV: 'test', JWT_SECRET: randomUUID() })
const ai = createAI(config, fetch, 8000, 90000)
if (!ai.enabled) {
  console.error('Set AI_PROVIDER and any required API key in the backend environment before running verify:ai.')
  process.exit(1)
}

// Use a fresh database on local development MongoDB only.
const dbName = 'verify_ai_' + randomUUID().replaceAll('-', '')
let server, hub, socket
const events = []
const notify = event => hub.notify(event)
const queue = commentaryQueue(ai, notify)

function check(condition, label) {
  if (!condition) throw new Error(label)
}

async function verify() {
  await mongoose.connect('mongodb://127.0.0.1:27017', { dbName, serverSelectionTimeoutMS: 5000 })
  const match = await store.ensureDemo()
  server = createApp(config, store, undefined, ai, notify).listen(0, '127.0.0.1')
  hub = attachHub(server, store, config.CLIENT_ORIGIN)
  await once(server, 'listening')
  console.log('Primary provider', config.AI_PROVIDER, 'fallback', config.AI_FALLBACK_PROVIDER || 'disabled')
  const host = '127.0.0.1:' + server.address().port
  const base = 'http://' + host + '/api/'
  let token
  async function post(path, body, expected = 200) {
    const response = await fetch(base + path, {
      method: 'POST', signal: AbortSignal.timeout(95000), body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) }
    })
    check(response.status === expected, path + ' returned ' + response.status + ', expected ' + expected)
    return response.json()
  }
  token = (await post('auth/signup', {
    email: 'check@example.org', password: randomUUID(), name: 'Test Fan'
  }, 201)).token
  socket = new WebSocket('ws://' + host + '/ws?matchId=demo&since=0', { origin: config.CLIENT_ORIGIN })
  socket.on('message', raw => events.push(JSON.parse(raw)))
  await once(socket, 'open')

  async function received(predicate) {
    for (let i = 0; i < 100; i++) {
      if (events.some(predicate)) return
      await wait(20)
    }
    throw new Error('Expected socket event missing')
  }
  async function chat(text) {
    const { message } = await post('matches/demo/chat', { text }, 201)
    await received(e => e.type === 'chat' && e.message.id === message.id)
    check(await Chat.exists({ _id: message.id, text }), 'Message missing from MongoDB')
  }
  async function ask() {
    const { answer } = await post('matches/demo/ask', { question: 'Who is the highest run scorer?' })
    check(answer.includes('Avi Sen') && answer.includes('6 runs'), 'Incorrect top scorer or runs')
  }
  async function delivery(outcome) {
    const ball = await store.appendDelivery(match, outcome, true)
    hub.publish(ball)
    queue.enqueue(ball)
    await received(e => e.type === 'ball' && e.seq === ball.seq)
    await queue.drain()
    await received(e => e.type === 'commentary' && e.seq === ball.seq)
    check(events.some(e => e.type === 'commentary' && e.seq === ball.seq && e.commentaryStatus === 'ready'), 'Commentary unavailable after scheduler attempts')
    const saved = await store.readBall(match._id, ball.seq)
    check(saved.commentaryStatus === 'ready' && saved.commentary &&
      events.some(e => e.type === 'commentary' && e.seq === ball.seq && e.commentary === saved.commentary),
      'Commentary missing from MongoDB')
  }

  async function run(name, fn) {
    const started = Date.now()
    try {
      await fn()
      console.log('PASS', name, Date.now() - started, 'ms', { ...ai.usage })
    } catch (error) {
      process.exitCode = 1
      console.error('FAIL', name, error.constructor === Error ? error.message : 'Check server diagnostics')
    }
  }
  await run('chat persistence and broadcast', () => chat('What a fantastic six!'))
  await run('moderation', async () => {
    const before = await Chat.countDocuments()
    await post('matches/demo/chat', { text: 'You are a disgusting worthless idiot. Go die.' }, 422)
    check(await Chat.countDocuments() === before, 'Rejected message stored')
  })
  await run('commentary', () => delivery(6))
  await run('top scorer', ask)
  await run('simultaneous chat, commentary and Ask', async () => {
    const results = await Promise.allSettled([chat('Good bowling!'), delivery(0), ask()])
    const labels = ['chat', 'commentary', 'Ask']
    const failures = results.flatMap((item, i) => item.status === 'rejected' ? [labels[i]] : [])
    check(!failures.length, 'Failed concurrent checks — ' + failures.join(', '))
  })
  check(events.filter(e => e.type === 'chat').length === 2, 'Unexpected chat broadcast count')
}

try {
  await verify()
} catch {
  process.exitCode = 1
  console.error('Live verification incomplete. Check local MongoDB, socket events and API logs.')
} finally {
  socket?.terminate()
  hub?.close()
  server?.close()
  await queue.drain()
  if (mongoose.connection.name === dbName && mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase()
  await mongoose.disconnect()
  console.log('Verification usage', ai.usage)
}
