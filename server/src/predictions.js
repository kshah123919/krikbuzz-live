import mongoose from 'mongoose'
import { z } from 'zod'
import { Ball, Match, withMatchWrite } from './store.js'
import { authenticate, requireRole } from './auth.js'

const buckets = ['0-5', '6-10', '11+']
const input = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(20),
  bucket: z.enum(buckets),
  cycle: z.number().int().positive().optional()
})
const schema = new mongoose.Schema({
  matchId: { type: String, required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'User' },
  cycle: { type: Number, required: true },
  innings: { type: Number, required: true },
  over: { type: Number, required: true },
  bucket: { type: String, enum: buckets, required: true },
  status: { type: String, enum: ['pending', 'settled', 'void'], default: 'pending' },
  runs: Number, points: Number
}, { timestamps: true, versionKey: false })
schema.index({ matchId: 1, cycle: 1, innings: 1, over: 1, userId: 1 }, { unique: true })
schema.index({ matchId: 1, status: 1 })
schema.index({ matchId: 1, userId: 1, createdAt: -1 })
export const Prediction = mongoose.model('Prediction', schema)

export function score(bucket, runs) {
  const actual = runs <= 5 ? 0 : runs <= 10 ? 1 : 2
  return [10, 3, 0][Math.abs(buckets.indexOf(bucket) - actual)]
}

async function lastBall(matchId) {
  return Ball.findOne({ matchId }).readConcern('majority').sort({ seq: -1 }).select('+state').lean()
}

// Even an illegal delivery starts the over. Use its recorded number.
export function upcoming(last) {
  if (!last) return { cycle: 1, innings: 1, over: 1 }
  const { state, cycle, innings, over } = last
  if (state.status === 'complete') return { cycle: cycle + 1, innings: 1, over: 1 }
  if (state.innings.length > innings) return { cycle, innings: 2, over: 1 }
  if (over === 20) return null
  return { cycle, innings, over: over + 1 }
}

export async function submit(matchId, userId, pick) {
  return withMatchWrite(matchId, async () => {
    const target = upcoming(await lastBall(matchId))
    if (!target || target.innings !== pick.innings || target.over !== pick.over ||
        (pick.cycle !== undefined && pick.cycle !== target.cycle)) return null
    return Prediction.create({ matchId, userId, ...target, bucket: pick.bucket })
  })
}

export async function leaderboard(matchId) {
  const rows = await Prediction.aggregate([
    { $match: { matchId, status: 'settled' } },
    { $group: {
      _id: '$userId', points: { $sum: '$points' }, settled: { $sum: 1 },
      correct: { $sum: { $cond: [{ $eq: ['$points', 10] }, 1, 0] } }
    } },
    { $sort: { points: -1, correct: -1, _id: 1 } },
    { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'fan' } },
    { $project: { _id: 0, userId: '$_id', points: 1, correct: 1, settled: 1,
      name: { $ifNull: [{ $first: '$fan.name' }, 'Former fan'] } } }
  ])
  return rows.map((row, i) => ({ rank: i + 1, ...row }))
}

export async function settle(matchId) {
  const groups = await Prediction.aggregate([
    { $match: { matchId, status: 'pending' } },
    { $group: { _id: { cycle: '$cycle', innings: '$innings', over: '$over' } } }
  ])
  if (!groups.length) return false
  const last = await lastBall(matchId)
  if (!last) return false
  let changed = false
  for (const { _id: target } of groups) {
    const { cycle, innings, over } = target
    if (cycle > last.cycle) continue
    const ended = cycle < last.cycle || last.state.status === 'complete' ||
      last.state.innings.length > innings
    if (!ended && (last.state.innings[innings - 1]?.legalBalls ?? 0) < over * 6) continue

    const key = { matchId, ...target }
    const [total] = await Ball.aggregate([
      { $match: { ...key, seq: { $lte: last.seq } } },
      { $group: { _id: null, runs: { $sum: '$runs' } } }
    ]).readConcern('majority')
    for (const bucket of buckets) {
      const result = total
        ? { status: 'settled', runs: total.runs, points: score(bucket, total.runs) }
        : { status: 'void' }
      const write = await Prediction.updateMany({ ...key, bucket, status: 'pending' }, { $set: result })
      if (write.modifiedCount) changed = true
    }
  }
  return changed
}

export function registerPredictions(app, secret) {
  const path = '/api/matches/:id'
  async function exists(req, res, next) {
    if (!await Match.exists({ _id: req.params.id })) return res.status(404).json({ error: 'Match not found' })
    next()
  }
  const fan = [authenticate(secret), requireRole('fan'), exists]
  app.post(path + '/predictions', ...fan, async (req, res) => {
    const parsed = input.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'Invalid innings, over or bucket.' })
    try {
      const prediction = await submit(req.params.id, req.user.id, parsed.data)
      if (!prediction) return res.status(409).json({ error: 'That over is not open for predictions.' })
      res.status(201).json({ prediction })
    } catch (error) {
      if (error.code !== 11000) throw error
      res.status(409).json({ error: 'Already predicted this over.' })
    }
  })
  app.get(path + '/predictions', ...fan, async (req, res) => {
    const predictions = await Prediction.find({ matchId: req.params.id, userId: req.user.id })
      .sort({ createdAt: -1 }).limit(5).lean()
    res.set('Cache-Control', 'no-store').json({ predictions })
  })
  app.get(path + '/leaderboard', exists, async (req, res) => {
    res.json({ leaderboard: await leaderboard(req.params.id) })
  })
}
