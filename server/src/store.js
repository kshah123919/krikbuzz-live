import { compact, expand, interval } from './compact.js'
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
  v: Number, cp: Buffer, k: Number,
  state: { type: Schema.Types.Mixed, select: false },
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

// Reconstruct only from the checkpoint containing the first requested ball.
// A fixed upper bound excludes writes that race a replay or history response.
export async function* range(match, since, through) {
  if (since >= through) return
  let seq = since - since % interval
  let state
  const rows = Ball.find({ matchId: match._id, seq: { $gt: seq, $lte: through } })
    .readConcern('majority').select('+state -_id').sort({ seq: 1 }).lean().cursor({ batchSize: 128 })
  try {
    for await (const row of rows) {
      if (row.seq !== ++seq) throw new Error('Delivery gap')
      const event = expand(match.teams, state, row)
      state = event.state
      if (seq > since) yield event
    }
    if (seq !== through) throw new Error('Incomplete delivery range')
  } finally {
    await rows.close()
  }
}

// Pending sequences can be sparse after retries. Read each necessary block once.
export async function selectedBalls(matchId, sequences) {
  if (!sequences.length) return []
  const match = await Match.findById(matchId).lean()
  const selected = new Set(sequences)
  const events = []
  let first = 0
  while (first < sequences.length) {
    let last = first
    while (last + 1 < sequences.length && sequences[last + 1] - sequences[first] < interval) last++
    for await (const ball of range(match, sequences[first] - 1, sequences[last])) {
      if (selected.has(ball.seq)) events.push(ball)
    }
    first = last + 1
  }
  return events
}

export async function readBall(matchId, seq) {
  const match = await Match.findById(matchId).lean()
  if (!match) return null
  seq ??= await watermark(matchId)
  if (!seq) return null
  for await (const event of range(match, seq - 1, seq)) return event
}

// Recheck the committed head even after an ambiguous write. The cache is
// bounded to the single most recent snapshot and never supplies commentary.
let cached
async function latest(match) {
  const head = await Ball.findOne({ matchId: match._id })
    .readConcern('majority').sort({ seq: -1 }).select('seq').lean()
  if (!head) return { seq: 0, state: initialState(match.teams) }
  if (cached?.id === String(head._id) && cached.seq === head.seq) return cached
  const { state } = await readBall(match._id, head.seq)
  return { seq: head.seq, state }
}

export async function listMatches() {
  const matches = await Match.find().lean()
  return Promise.all(matches.map(async match => {
    const { seq, state } = await latest(match)
    return { id: match._id, teams: match.teams, seq, ...state }
  }))
}

export async function historyRows(matchId, since) {
  const match = await Match.findById(matchId).lean()
  if (!match) return null
  return range(match, since, await watermark(matchId))
}

export async function history(matchId, since) {
  const rows = await historyRows(matchId, since)
  if (!rows) return null
  const balls = []
  for await (const { state, ...ball } of rows) balls.push(ball)
  return balls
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

export function appendDelivery(match, outcome = randomOutcome(), commentary = false, check) {
  const status = commentary === true || commentary === 'pending' ? 'pending'
    : commentary === 'quota_exhausted' ? commentary : 'unavailable'
  return withMatchWrite(match._id, () => persist(match, outcome, status, check))
}

async function persist(match, outcome, commentaryStatus, check) {
  // Re-read on every tick, including after a restart or an ambiguous write error.
  const last = await latest(match)
  check?.()
  const { ball, state } = deliver(match.teams, last.state, outcome)
  const event = { matchId: match._id, seq: last.seq + 1, ...ball, commentaryStatus }
  const saved = await new Ball(compact(event, last.state)).save({ w: 'majority', j: true })
  cached = { id: String(saved._id), seq: event.seq, state: structuredClone(state) }
  return { ...event, state, createdAt: saved.createdAt }
}

export async function watermark(matchId) {
  if (!await Match.exists({ _id: matchId })) return null
  const last = await Ball.findOne({ matchId }).readConcern('majority').sort({ seq: -1 }).select('seq').lean()
  return last?.seq ?? 0
}

export async function replayBatch(matchId, since, through) {
  const match = await Match.findById(matchId).lean()
  return Array.fromAsync(range(match, since, Math.min(through, since + 32)))
}
