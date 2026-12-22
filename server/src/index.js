import mongoose from 'mongoose'
import { createApp } from './app.js'
import { readConfig } from './config.js'

const config = readConfig(process.env)
if (config.MONGODB_URI) {
  try {
    await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 5000 })
    console.log('MongoDB connected')
  } catch {
    console.error('MongoDB connection failed. Check MONGODB_URI and network access.')
    process.exit(1)
  }
} else {
  console.warn('MongoDB disabled for local health checks')
}

const server = createApp(config).listen(config.PORT, () => {
  console.log('API listening on port', config.PORT)
})
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => mongoose.disconnect()))
}
