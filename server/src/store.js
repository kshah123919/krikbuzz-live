import mongoose from 'mongoose'
import { teams, initialState, deliver, randomOutcome } from './cricket.js'

const { Schema } = mongoose
// The permanent string _id already has a unique MongoDB index.
export const Match = mongoose.model('Match', new Schema({
  _id: String,
  teams: [{ _id: false, name: String, players: [String] }]
}, { versionKey: false }))

const ballSchema = new Schema({
  matchId: { type: String, required: true },
  seq: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  commentaryStatus: String, commentary: String,
  cycle: Number, innings: Number, over: Number,
  striker: String, nonStriker: String, bowler: String,
  outcome: String, legal: Boolean, wicket: Boolean, freeHit: Boolean,
  runs: Number, batRuns: Number, total: Number, wickets: Number,
  overs: String, runRate: Number,
  state: { type: Schema.Types.Mixed, required: true, select: false },
  createdAt: { type: Date, default: Date.now }
}, { versionKey: false, bufferCommands: false })
ballSchema.index({ matchId: 1, seq: 1 }, { unique: true })
ballSchema.index({ matchId: 1, cycle: 1, innings: 1, over: 1 })
ballSchema.index({ matchId: 1, commentaryStatus: 1, seq: -1 })
export const Ball = mongoose.model('Ball', ballSchema)

export async function ensureDemo() {
  await Ball.init()
  return Match.findOneAndUpdate({ _id: 'demo' }, { $setOnInsert: { teams } },
    { upsert: true, returnDocument: 'after' }).lean()
}

async function latest(match) {
  const last = await Ball.findOne({ matchId: match._id })
    .readConcern('majority').sort({ seq: -1 }).select('seq state').lean()
  return last ?? { seq: 0, state: initialState(match.teams) }
}

export async function listMatches() {
  const matches = await Match.find().lean()
  return Promise.all(matches.map(async match => {
    const { seq, state } = await latest(match)
    return { id: match._id, teams: match.teams, seq, ...state }
  }))
}

export async function history(matchId, since) {
  if (!await Match.exists({ _id: matchId })) return null
  return Ball.find({ matchId, seq: { $gt: since } }).readConcern('majority').select('-_id').sort({ seq: 1 }).lean()
}

// One simulator process owns this match. Keep validation + insertion together
// with respect to both scheduled and admin deliveries, even across awaits.
const writes = new Map()
export async function withMatchWrite(id, operation) {
  const previous = writes.get(id) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(operation)
  writes.set(id, current)
  try {
    return await current
  } finally {
    if (writes.get(id) === current) writes.delete(id)
  }
}

export function appendDelivery(match, outcome = randomOutcome(), commentaryEnabled = false) {
  return withMatchWrite(match._id, () => persist(match, outcome, commentaryEnabled))
}

async function persist(match, outcome, commentaryEnabled) {
  // Re-read on every tick, including after a restart or an ambiguous write error.
  const last = await latest(match)
  const { ball, state } = deliver(match.teams, last.state, outcome)
  const event = { matchId: match._id, seq: last.seq + 1, ...ball, commentaryStatus: commentaryEnabled ? 'pending' : 'unavailable' }
  const saved = await new Ball({ ...event, state }).save({ w: 'majority', j: true })
  return { ...event, state, createdAt: saved.createdAt }
}

export async function watermark(matchId) {
  if (!await Match.exists({ _id: matchId })) return null
  const last = await Ball.findOne({ matchId }).readConcern('majority').sort({ seq: -1 }).select('seq').lean()
  return last?.seq ?? 0
}

export function replayBatch(matchId, since, through) {
  return Ball.find({ matchId, seq: { $gt: since, $lte: through } })
    .readConcern('majority').select('+state -_id').sort({ seq: 1 }).limit(32).lean()
}
