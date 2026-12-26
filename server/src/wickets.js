import mongoose from 'mongoose'
import webpush from 'web-push'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { authenticate } from './auth.js'

// These capability URLs are private. Only send to known browser push services.
const endpoint = z.string().max(2048).refine(value => {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  const hosts = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com']
  return url.protocol === 'https:' && hosts.includes(url.hostname) && !url.port &&
    !url.username && !url.password && !url.hash && url.pathname.length > 1 && url.href === value
})
const subscription = z.object({
  endpoint,
  keys: z.object({
    p256dh: z.string().regex(/^B[A-Za-z0-9_-]{86}$/),
    auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/)
  })
})

export const Device = mongoose.model('WicketDevice', new mongoose.Schema({
  endpoint: { type: String, unique: true },
  keys: { p256dh: String, auth: String },
  lastSeq: Number
}, { versionKey: false, bufferCommands: false }))

export function pushOptions(config) {
  if (!config.VAPID_PUBLIC_KEY || !config.VAPID_PRIVATE_KEY || !config.VAPID_SUBJECT) return
  return { publicKey: config.VAPID_PUBLIC_KEY, privateKey: config.VAPID_PRIVATE_KEY, subject: config.VAPID_SUBJECT }
}

export function registerWickets(app, config, store) {
  const options = pushOptions(config)
  if (!config.JWT_SECRET || !store) return
  const path = '/api/matches/demo/wickets'
  app.use(path, authenticate(config.JWT_SECRET), rateLimit({
    windowMs: 60000, limit: 10, keyGenerator: req => req.user.id, legacyHeaders: false
  }), (_req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })
  app.get(path, (_req, res) => res.json({ publicKey: options?.publicKey ?? null }))
  if (!options) return
  app.post(path, async (req, res) => {
    const input = subscription.safeParse(req.body)
    if (!input.success) return res.status(400).json({ error: 'Invalid push subscription' })
    const { endpoint, keys } = input.data
    const seq = await store.watermark('demo')
    if (seq === null) return res.sendStatus(404)
    await Device.updateOne({ endpoint }, { $set: { keys }, $max: { lastSeq: seq } }, { upsert: true })
    res.sendStatus(204)
  })
  app.delete(path, async (req, res) => {
    const input = subscription.safeParse(req.body)
    if (!input.success) return res.sendStatus(400)
    await Device.deleteOne({ endpoint: input.data.endpoint, 'keys.auth': input.data.keys.auth })
    res.sendStatus(204)
  })
}

// Single demo writer. Claim before sending for at-most-once attempts per device.
// Never called by WebSocket subscriptions, replay, REST or score restoration.
export async function notifyWicket(ball, options, send = webpush.sendNotification.bind(webpush)) {
  if (!options || ball.matchId !== 'demo' || !ball.wicket) return
  const payload = JSON.stringify({ seq: ball.seq, body: ball.striker + ' bowled by ' + ball.bowler +
    ' · ' + ball.total + '/' + ball.wickets + ' after ' + ball.overs + ' overs' })
  const devices = Device.find({ lastSeq: { $lt: ball.seq } }).lean().cursor()
  await devices.eachAsync(async device => {
    const claim = await Device.updateOne({ _id: device._id, lastSeq: { $lt: ball.seq } },
      { $set: { lastSeq: ball.seq } })
    if (!claim.modifiedCount) return
    try {
      await send({ endpoint: device.endpoint, keys: device.keys }, payload,
        { vapidDetails: options, TTL: 60, timeout: 6000, topic: 'wicket-' + ball.seq })
    } catch (error) {
      if ([404, 410].includes(error.statusCode)) await Device.deleteOne({ _id: device._id })
      else console.warn('Wicket push failed', { seq: ball.seq, status: Number(error.statusCode) || 0 })
    }
  }, { parallel: 4 })
}
