import * as store from './store.js'
import { createSimulator } from './simulator.js'
import mongoose from 'mongoose'
import { createApp } from './app.js'
import { readConfig } from './config.js'

const config = readConfig(process.env)
let simulator
if (config.MONGODB_URI) {
  try {
    await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 5000 })
    const match = await store.ensureDemo()
    simulator = createSimulator(() => store.appendDelivery(match))
    console.log('MongoDB connected')
  } catch {
    console.error('MongoDB initialization failed. Check MONGODB_URI and network access.')
    process.exit(1)
  }
} else {
  console.warn('MongoDB disabled for local health checks')
}

const server = createApp(config, simulator ? store : undefined).listen(config.PORT, error => {
  if (error) throw error
  simulator?.start()
  console.log('API listening on port', config.PORT)
})
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(async () => {
    await simulator?.stop()
    await mongoose.disconnect()
  }))
}
