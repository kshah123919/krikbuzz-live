import { Summary } from './summaries.js'
import { registerWickets } from './wickets.js'
import { pipeline } from 'node:stream/promises'
import { registerCommunity } from './community.js'
import { createAI } from './ai.js'
import { registerPredictions } from './predictions.js'
import { registerAuth } from './auth.js'
import express from 'express'
import cors from 'cors'

export function createApp(config, store, simulator, ai = createAI(config), notify = () => {}) {
  const app = express()
  app.disable('x-powered-by')
  // Enable only behind a single ingress which replaces or appends the real client IP.
  if (config.TRUST_PROXY_HOPS === '1') app.set('trust proxy', 1)
  app.use(cors({ origin: [config.CLIENT_ORIGIN] }))
  app.use(express.json({ limit: '32kb' }))
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }))
  registerAuth(app, store && config.JWT_SECRET, simulator)
  app.use('/api/matches', (_req, res, next) => {
    if (!store) return res.status(503).json({ error: 'Database unavailable' })
    next()
  })
  registerWickets(app, config, store)
  registerPredictions(app, config.JWT_SECRET)
  registerCommunity(app, config.JWT_SECRET, ai, notify)
  app.get('/api/matches', async (_req, res) => {
    res.json({ matches: await store.listMatches() })
  })
  app.get('/api/matches/:id/summaries', async (req, res) => {
    if (await store.watermark(req.params.id) === null) return res.status(404).json({ error: 'Unknown match' })
    const summaries = await Summary.find({ matchId: req.params.id }).sort({ cycle: -1, innings: -1 })
      .limit(2).select('-_id').lean()
    res.set('Cache-Control', 'no-store').json({ summaries })
  })
  app.get('/api/matches/:id/balls', async (req, res) => {
    const since = req.query.since ?? '0'
    if (typeof since !== 'string' || !/^[0-9]+$/.test(since) || !Number.isSafeInteger(Number(since))) {
      return res.status(400).json({ error: 'Invalid sequence' })
    }
    const balls = await store.historyRows(req.params.id, Number(since))
    if (!balls) return res.status(404).json({ error: 'Match not found' })
    res.type('json')
    // Stream the exact JSON envelope with backpressure even for since=0.
    async function* response() {
      let first = true
      yield '{"balls":['
      for await (const { state, ...ball } of balls) {
        yield (first ? '' : ',') + JSON.stringify(ball)
        first = false
      }
      yield ']}'
    }
    await pipeline(response(), res)
  })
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
