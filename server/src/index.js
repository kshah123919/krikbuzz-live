import { User } from './user.js'
import { attachHub } from './hub.js'
import * as store from './store.js'
import { createSimulator } from './simulator.js'
import mongoose from 'mongoose'
import { createApp } from './app.js'
import { readConfig } from './config.js'

const config = readConfig(process.env)
let simulator, hub
if (config.MONGODB_URI) {
  try {
    await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 5000 })
    await User.init()
    const match = await store.ensureDemo()
    simulator = createSimulator(async () => {
      const event = await store.appendDelivery(match)
      hub.publish(event)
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

const server = createApp(config, simulator ? store : undefined, simulator).listen(config.PORT, error => {
  if (error) throw error
  simulator?.start()
  console.log('API listening on port', config.PORT)
})
if (simulator) hub = attachHub(server, store, config.CLIENT_ORIGIN)
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    hub?.close()
    server.close()
    await simulator?.stop()
    await mongoose.disconnect()
  })
}
