import { createClient } from '@redis/client'
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import mongoose from 'mongoose'

// Mongo owns the lease so Redis restarts cannot elect another simulator.
export async function claimWriter() {
  const locks = mongoose.connection.collection('writers')
  const owner = randomUUID()
  const options = { writeConcern: { w: 'majority' } }
  let deadline = performance.now() + 12000
  const update = [{ $set: { owner, expires: { $add: ['$$NOW', 15000] } } }]
  try {
    const acquired = await locks.updateOne({ _id: 'demo', $expr: { $lte: ['$expires', '$$NOW'] } }, update, options)
    if (!acquired.matchedCount) {
      await locks.updateOne({ _id: 'demo', owner }, update, { ...options, upsert: true })
    }
  } catch (error) {
    if (error.code === 11000) console.error('Another simulator owns demo')
    throw error
  }
  function lost() {
    console.error('Writer lease lost. Stopping to protect match ordering.')
    process.exit(1)
  }
  function check() {
    if (performance.now() >= deadline) lost()
  }
  const timer = setInterval(async () => {
    check()
    const next = performance.now() + 12000
    try {
      const result = await locks.updateOne({ _id: 'demo', owner }, update, options)
      check()
      if (!result.matchedCount) lost()
      deadline = Math.max(deadline, next)
    } catch { lost() }
  }, 3000)
  return { check, async release() {
    clearInterval(timer)
    await locks.deleteOne({ _id: 'demo', owner }, options)
  } }
}

// One ordered channel. A new publisher epoch invalidates subscribers even
// when the interruption was shorter than the heartbeat timeout.
export function connectBus(url, gateway, hub) {
  const channel = 'krikbuzz:' + mongoose.connection.name
  const name = (gateway ? 'gateway-' : 'writer-') + mongoose.connection.name
  const client = createClient({ url, name, disableOfflineQueue: true, commandsQueueMaxLength: 128 })
  let epoch, last = 0
  function reset() {
    last = 0
    epoch = undefined
    if (gateway) hub.disconnect()
  }
  function receive(frame) {
    try {
      const event = JSON.parse(frame)
      if (event.type === 'heartbeat') {
        if (epoch !== event.epoch) reset()
        epoch = event.epoch
        last = Date.now()
      } else if (last && event.type === 'ball') hub.publish(event)
      else if (last) hub.notify(event)
    } catch { reset() }
  }
  function send(event) {
    if (!client.isReady || gateway) return
    client.publish(channel, JSON.stringify(event)).catch(reset)
  }
  function pulse() {
    if (gateway) {
      if (last && Date.now() - last > 3500) reset()
    } else if (client.isReady) {
      epoch ??= randomUUID()
      send({ type: 'heartbeat', epoch })
    }
  }
  client.on('error', () => {
    reset()
    console.warn('Redis unavailable. Check REDIS_URL and connectivity.')
  })
  client.on('reconnecting', reset)
  client.on('ready', pulse)
  client.connect().then(async () => {
    if (gateway) await client.subscribe(channel, receive)
  }).catch(() => {
    reset()
    if (client.isOpen) client.destroy()
  })
  const timer = setInterval(pulse, 1000)
  return { send, available: () => !gateway || Boolean(last), close() {
    clearInterval(timer)
    if (client.isOpen) client.destroy()
  } }
}

// Keep prediction locks, moderation and provider counters in one process.
export function gatewayServer(origin) {
  const transport = origin.startsWith('https:') ? https : http
  return http.createServer((req, res) => {
    if (!req.url.startsWith('/api/')) return res.writeHead(404).end()
    const headers = {}
    for (const key of ['authorization', 'content-type', 'content-length', 'origin',
      'access-control-request-method', 'access-control-request-headers']) {
      if (req.headers[key]) headers[key] = req.headers[key]
    }
    const upstream = transport.request(origin, { method: req.method, path: req.url, headers }, response => {
      res.writeHead(response.statusCode, response.headers)
      response.on('error', () => res.destroy()).pipe(res)
    })
    upstream.setTimeout(40000, () => upstream.destroy())
    upstream.on('error', () => {
      if (res.headersSent) return res.destroy()
      res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"Writer unavailable"}')
    })
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
  })
}
