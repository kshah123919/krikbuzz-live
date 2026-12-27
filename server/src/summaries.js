import mongoose from 'mongoose'
import { z } from 'zod'
import { Ball, readBall } from './store.js'

const schema = new mongoose.Schema({
  matchId: String, cycle: Number, innings: Number, seq: Number,
  status: { type: String, enum: ['pending', 'ready', 'unavailable', 'quota_exhausted'] },
  highlights: [String]
}, { versionKey: false, writeConcern: { w: 'majority' } })
schema.index({ matchId: 1, cycle: -1, innings: -1 }, { unique: true })
export const Summary = mongoose.model('InningsSummary', schema)

export function ended(event) {
  return event && (event.state.status === 'complete' || event.innings < event.state.innings.length)
}

// Like Ask the Match, let the model edit by selection. Never interpolate
// provider text, even for a valid-looking player name or score.
export async function highlights(ai, { state, innings }) {
  const s = state.innings[innings - 1]
  const bat = s.batting.filter(p => p.balls).sort((a, b) => b.runs - a.runs)
  const bowl = s.bowling.filter(p => p.legalBalls || p.runs).sort((a, b) => b.wickets - a.wickets)
  const outcome = innings === 1 ? 'Target ' + state.target
    : state.result === 'tie' ? 'Match tied' : state.result + ' won'
  const score = s.team + ' finished on ' + s.runs + '/' + s.wickets
  const options = {
    batting: bat.slice(0, 3).map(p => p.name + ' scored ' + p.runs + ' off ' + p.balls +
      ', including ' + p.fours + ' fours and ' + p.sixes + ' sixes.'),
    bowling: bowl.map(p => p.name + ' took ' + p.wickets + ' for ' + p.runs + ' in ' + p.legalBalls + ' legal deliveries.'),
    match: [score + ' in ' + s.overs + ' overs. ' + outcome + '.',
      score + ', including ' + s.extras + ' extras. ' + outcome + '.']
  }
  if (!bat.length) options.batting.push(s.team + ' reached the target without facing a legal delivery.')
  const facts = {}
  const shape = {}
  for (const [key, lines] of Object.entries(options)) {
    facts[key] = Object.fromEntries(lines.map((line, i) => [key + i, line]))
    shape[key] = z.enum(Object.keys(facts[key]))
  }
  const contract = z.strictObject(shape)
  const picks = contract.parse(await ai.run(
    'Create an innings recap. Select the most impactful batting performance, bowling spell and match insight. Return JSON with batting, bowling and match set to their respective option IDs only.',
    facts, contract, 'summary'))
  return Object.keys(options).map(key => facts[key][picks[key]])
}

export async function summarize(event, ai, notify) {
  if (!ended(event)) return
  const { matchId, cycle, innings, seq } = event
  const changed = () => notify({ type: 'summary', matchId, cycle, innings })
  let claim
  try {
    claim = await Summary.create({ matchId, cycle, innings, seq, status: 'pending' })
  } catch (error) {
    if (error.code === 11000) return
    throw error
  }
  changed()
  let result = { status: 'unavailable' }
  if (ai.enabled) {
    try {
      const stored = await readBall(matchId, seq)
      if (ended(stored) && stored.cycle === cycle && stored.innings === innings) {
        result = { status: 'ready', highlights: await highlights(ai, stored) }
      }
    } catch (error) {
      if (error.reason?.includes('quota')) result.status = 'quota_exhausted'
      console.warn('Innings summary failed', { cycle, innings, status: result.status })
    }
  }
  await Summary.updateOne({ _id: claim._id, status: 'pending' }, result)
  changed()
}

export async function recoverSummaries(matchId, ai, notify) {
  // An interrupted provider call might have been billed. Never resubmit it.
  await Summary.updateMany({ matchId, status: 'pending' }, { status: 'unavailable' })
  const latest = await readBall(matchId)
  if (!latest) return
  if (latest.innings === 2) {
    const first = await Ball.findOne({ matchId, cycle: latest.cycle, innings: 1 }).sort({ seq: -1 }).lean()
    if (first) await summarize(await readBall(matchId, first.seq), ai, notify)
  }
  await summarize(latest, ai, notify)
}
