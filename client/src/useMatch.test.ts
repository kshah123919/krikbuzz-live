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

import { mergeMessages, annotate, type Ball } from './useMatch'

test('chat reconnect and POST echo merge into one ordered list', () => {
  const first = { name: 'Raj', createdAt: '2026-01-01', text: 'Go!', id: '1' }
  const last = { ...first, id: '2' }
  expect(mergeMessages([last], [first, last, first])).toEqual([first, last])
})

test('out of order commentary updates never rearrange balls', () => {
  const balls = [{ seq: 9 }, { seq: 8 }] as Ball[]
  const recent = annotate(balls, { seq: 9, commentary: 'Nine' })
  expect(annotate(recent, { seq: 8, commentary: 'Eight' }).map(b => b.commentary)).toEqual(['Nine', 'Eight'])
})
