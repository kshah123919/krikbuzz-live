import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { deliver } from './cricket.js'
import { restoreLine } from './phrases-v1.js'

// Version 1 uses the current cricket rules and immutable Match.teams.
// Keep this decoder and its rules when introducing a new format.
export const interval = 64
export function compact(event, before) {
  const { matchId, seq, cycle, innings, over, runs, outcome, commentaryStatus } = event
  const row = { v: 1, matchId, seq, cycle, innings, over, runs, outcome, commentaryStatus }
  // Embed the pre-delivery checkpoint in the same atomic journal write.
  if ((seq - 1) % interval === 0) row.cp = deflateRawSync(JSON.stringify(before))
  return row
}

export function expand(teams, previous, row) {
  const { v, cp, k, ...fields } = row
  let event
  if (v === undefined && fields.state) {
    event = fields // Original documents include a complete post-delivery snapshot.
  } else {
    if (v !== 1) throw new Error('Unsupported delivery version')
    if (cp) {
      // Lean MongoDB reads return BSON Binary, hydrated documents use Buffer.
      const bytes = Buffer.isBuffer(cp) ? cp : cp.value()
      previous = JSON.parse(inflateRawSync(bytes, { maxOutputLength: 65536 }).toString())
    }
    if (!previous) throw new Error('Missing checkpoint')
    const outcome = /^\d$/.test(row.outcome) ? Number(row.outcome) : row.outcome
    const { ball, state } = deliver(teams, previous, outcome)
    for (const key of ['cycle', 'innings', 'over', 'runs', 'outcome']) {
      if (ball[key] !== fields[key]) throw new Error('Inconsistent delivery')
    }
    event = { ...fields, ...ball, state }
  }
  if (k !== undefined) event.commentary = restoreLine(event, k)
  return event
}
