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
