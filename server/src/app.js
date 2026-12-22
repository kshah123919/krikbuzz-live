import express from 'express'
import cors from 'cors'

export function createApp(config) {
  const app = express()
  app.disable('x-powered-by')
  app.use(cors({ origin: [config.CLIENT_ORIGIN] }))
  app.use(express.json({ limit: '32kb' }))
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }))
  app.use((_req, res) => res.status(404).json({ error: 'Not found' }))
  app.use((err, _req, res, next) => {
    if (res.headersSent) return next(err)
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: 'Invalid request' })
    }
    console.error('Unhandled request error')
    res.status(500).json({ error: 'Internal server error' })
  })
  return app
}
