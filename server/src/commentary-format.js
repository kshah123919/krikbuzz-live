import { z } from 'zod'

// Both providers can constrain this fixed shape. Keep the per-ball rules
// locally as the available endings vary across innings and match boundaries.
const envelope = z.strictObject({ lines: z.array(z.unknown()).max(10) })
const id = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)])
  .transform(Number).refine(Number.isSafeInteger)

export function commentaryFormat(deliveries) {
  const expected = new Map(deliveries.map(d => [d.context.seq, d]))
  const schema = z.strictObject({
    lines: z.array(z.strictObject({
      seq: z.enum([...expected.keys()].map(String)),
      opening: z.enum(['start0', 'start1']),
      ending: z.enum(['end0', 'end1', 'end2'])
    }))
  })

  function validate(value, metadata) {
    const { lines } = envelope.parse(value)
    const seen = new Set()
    const accepted = new Map()
    const issues = []
    for (const [index, row] of lines.entries()) {
      const parsed = id.safeParse(row?.seq)
      if (!parsed.success || !expected.has(parsed.data)) {
        issues.push({ index, code: 'unexpected_sequence' })
        continue
      }
      const seq = parsed.data
      if (seen.has(seq)) {
        accepted.delete(seq)
        issues.push({ index, seq, code: 'duplicate_sequence' })
        continue
      }
      seen.add(seq)
      const { starts, finishes } = expected.get(seq)
      const result = z.strictObject({
        seq: id, opening: z.enum(Object.keys(starts)), ending: z.enum(Object.keys(finishes))
      }).safeParse(row)
      if (!result.success) {
        for (const issue of result.error.issues) {
          issues.push({ index, seq, field: issue.path[0] ?? 'row', code: issue.code })
        }
        continue
      }
      accepted.set(seq, starts[result.data.opening] + ' ' + finishes[result.data.ending])
    }
    const missing = [...expected.keys()].filter(seq => !accepted.has(seq))
    if (issues.length || missing.length) {
      console.warn('Commentary validation', { ...metadata, issues, missing, accepted: accepted.size })
    }
    return accepted
  }
  return { schema, validate }
}

// A rejected array schema gets one simpler request. Each required property
// represents one unresolved sequence, with only that ball's valid pair IDs.
export function repairFormat(deliveries) {
  const shape = {}
  for (const { context, starts, finishes } of deliveries) {
    const pairs = Object.keys(starts).flatMap(start =>
      Object.keys(finishes).map(end => start + '_' + end))
    shape['ball_' + context.seq] = z.enum(pairs)
  }
  const schema = z.strictObject(shape)
  function validate(value, metadata) {
    const rows = z.record(z.string(), z.unknown()).parse(value)
    const accepted = new Map()
    for (const { context, starts, finishes } of deliveries) {
      const key = 'ball_' + context.seq
      const pair = shape[key].safeParse(rows[key])
      if (!pair.success) {
        console.warn('Invalid repair choice', { ...metadata, seq: context.seq })
        continue
      }
      const [start, end] = pair.data.split('_')
      accepted.set(context.seq, starts[start] + ' ' + finishes[end])
    }
    return accepted
  }
  return { schema, validate }
}
