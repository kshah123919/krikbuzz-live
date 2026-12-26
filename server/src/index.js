import { Summary, ended, summarize, recoverSummaries } from './summaries.js'
import { claimWriter, connectBus, gatewayServer } from './cluster.js'
import { Device, notifyWicket, pushOptions } from './wickets.js'
import { createAI } from './ai.js'
import { Chat } from './community.js'
import { commentaryQueue } from './commentary.js'
import { Prediction, settle } from './predictions.js'
import { User } from './user.js'
import { attachHub } from './hub.js'
import * as store from './store.js'
import { createSimulator } from './simulator.js'
import mongoose from 'mongoose'
import { createApp } from './app.js'
import { readConfig, socketOrigins } from './config.js'

const config = readConfig(process.env)
const vapid = pushOptions(config)
const gateway = config.INSTANCE_ROLE === 'gateway'
let simulator, hub, settlement, lease, bus
const jobs = new Set()
function background(job) {
  jobs.add(job)
  job.catch(() => console.error('Innings summary storage unavailable')).finally(() => jobs.delete(job))
}
const ai = createAI(config)
const notify = event => {
  hub?.notify(event)
  bus?.send(event)
}
const commentary = commentaryQueue(ai, notify)

function scheduleSettlement() {
  if (settlement) return
  settlement = settle('demo').then(changed => {
    if (changed) notify({ type: 'leaderboard', matchId: 'demo' })
  }).catch(() => console.error('Settlement failed. Retrying on next delivery.'))
    .finally(() => { settlement = undefined })
}
if (gateway) {
  try {
    await mongoose.connect(config.MONGODB_URI, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 5000 })
  } catch {
    console.error('Gateway database unavailable. Check MONGODB_URI and network access.')
    process.exit(1)
  }
} else if (config.MONGODB_URI) {
  try {
    await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 5000 })
    if (config.REDIS_URL) lease = await claimWriter()
    await Promise.all([Summary.init(), User.init(), Prediction.init(), Chat.init()])
    if (vapid) await Device.init()
    const match = await store.ensureDemo()
    await commentary.recover(match._id)
    background(recoverSummaries(match._id, ai, notify))
    simulator = createSimulator(async () => {
      const event = await store.appendDelivery(match, undefined, commentary.initialStatus(), lease?.check)
      hub.publish(event)
      bus?.send({ ...event, type: 'ball' })
      if (ended(event)) background(summarize(event, ai, notify))
      if (event.wicket && vapid) {
        notifyWicket(event, vapid).catch(() => console.warn('Wicket push storage unavailable'))
      }
      commentary.enqueue(event)
      scheduleSettlement()
      return event
    })
    console.log('MongoDB connected')
  } catch {
    console.error('MongoDB initialization failed. Check MONGODB_URI and network access.')
    process.exit(1)
  }
} else {
  console.warn('MongoDB disabled for local health checks')
}

const app = gateway ? gatewayServer(config.WRITER_ORIGIN) : createApp(config, simulator ? store : undefined, simulator, ai, notify)
const server = app.listen(config.PORT, error => {
  if (error) throw error
  if (simulator) scheduleSettlement()
  simulator?.start()
  console.log('API listening on port', config.PORT)
})
if (simulator || gateway) {
  hub = attachHub(server, store, socketOrigins(config), 30000, () => !gateway || bus?.available())
  if (config.REDIS_URL) bus = connectBus(config.REDIS_URL, gateway, hub)
}
if (lease) server.prependListener('request', lease.check)
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    hub?.close()
    bus?.close()
    const drained = new Promise(resolve => server.close(resolve))
    await simulator?.stop()
    await settlement
    await commentary.stop()
    await Promise.allSettled([...jobs, drained])
    await lease?.release()
    console.log('AI usage', ai.usage)
    await mongoose.disconnect()
  })
}
