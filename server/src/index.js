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
import { readConfig } from './config.js'

const config = readConfig(process.env)
const vapid = pushOptions(config)
let simulator, hub, settlement
const ai = createAI(config)
const notify = event => hub?.notify(event)
const commentary = commentaryQueue(ai, notify)

function scheduleSettlement() {
  if (settlement) return
  settlement = settle('demo').then(changed => {
    if (changed) hub.leaderboardChanged('demo')
  }).catch(() => console.error('Settlement failed. Retrying on next delivery.'))
    .finally(() => { settlement = undefined })
}
if (config.MONGODB_URI) {
  try {
    await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 5000 })
    await Promise.all([User.init(), Prediction.init(), Chat.init()])
    if (vapid) await Device.init()
    const match = await store.ensureDemo()
    await commentary.recover(match._id)
    simulator = createSimulator(async () => {
      const event = await store.appendDelivery(match, undefined, ai.enabled)
      hub.publish(event)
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

const server = createApp(config, simulator ? store : undefined, simulator, ai, notify).listen(config.PORT, error => {
  if (error) throw error
  if (simulator) scheduleSettlement()
  simulator?.start()
  console.log('API listening on port', config.PORT)
})
if (simulator) hub = attachHub(server, store, config.CLIENT_ORIGIN)
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    hub?.close()
    server.close()
    await simulator?.stop()
    await settlement
    await commentary.stop()
    console.log('AI usage', ai.usage)
    await mongoose.disconnect()
  })
}
