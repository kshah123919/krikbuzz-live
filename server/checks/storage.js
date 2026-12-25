// Explicitly loopback only. Never read the application's Atlas URI.
import { randomUUID } from 'node:crypto'
import mongoose from 'mongoose'
import { teams, initialState, deliver, randomOutcome } from '../src/cricket.js'
import { compact } from '../src/compact.js'
import { Ball } from '../src/store.js'

const db = 'capacity_' + randomUUID().replaceAll('-', '')
await mongoose.connect('mongodb://127.0.0.1:27017/' + db, { serverSelectionTimeoutMS: 3000 })
try {
  await Ball.init()
  let state = initialState(teams)
  let seq = 0
  let snapshotBytes = 0
  for (let batch = 0; batch < 40; batch++) {
    const rows = []
    for (let i = 0; i < 500; i++) {
      const next = deliver(teams, state, randomOutcome())
      const before = state
      state = next.state
      const row = compact({ matchId: 'demo', seq: ++seq, ...next.ball, commentaryStatus: 'pending' }, before)
      snapshotBytes += row.cp?.length ?? 0
      rows.push(row)
    }
    await Ball.insertMany(rows)
    // Exercise index churn with synthetic IDs. No provider calls or published events.
    const filter = { matchId: 'demo', seq: { $gt: seq - rows.length, $lte: seq } }
    await Ball.updateMany(filter, { $set: { commentaryStatus: 'running' } })
    await Ball.updateMany(filter, { $set: { commentaryStatus: 'ready', k: 0 } })
  }
  // Allow the normal WiredTiger checkpoint to flush newly built index pages.
  await new Promise(resolve => setTimeout(resolve, 65000))
  const stats = await mongoose.connection.db.command({ collStats: Ball.collection.name })
  if (stats.count !== seq || stats.nindexes !== 4 || stats.totalIndexSize <= 16384) {
    throw new Error('Incomplete document or index statistics. Check local WiredTiger checkpoint timing.')
  }
  const perBall = (stats.size + stats.totalIndexSize) / seq
  const daily = perBall * 34560
  console.log({ seq, cycle: state.cycle, documentBytes: stats.size / seq,
    snapshotBytes: snapshotBytes / seq, indexBytes: stats.totalIndexSize / seq,
    perBall, daily, days38: daily * 38, days37: daily * 37, daysTo512MB: 512e6 / daily })
  if (perBall >= 250) throw new Error('Amortized storage exceeds the target')
} finally {
  if (mongoose.connection.name === db) await mongoose.connection.dropDatabase()
  await mongoose.disconnect()
}
