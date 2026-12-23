import { expect, test } from 'vitest'
import { sequence } from './useMatch'

test('gap leaves the cursor unchanged until ordered replay catches up', () => {
  let cursor = 41
  const applied = []
  for (const seq of [42, 42, 44, 42, 43, 44, 45]) {
    if (sequence(cursor, seq) !== 'apply') continue
    cursor = seq
    applied.push(seq)
  }
  expect(applied).toEqual([42, 43, 44, 45])
  expect(sequence(42, 44)).toBe('gap')
  expect(sequence(42, 41)).toBe('duplicate')
})
