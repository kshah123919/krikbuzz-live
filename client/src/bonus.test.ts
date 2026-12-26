import { afterEach, expect, test, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { Dictate, voiceError } from './Voice'
import { saveScore, savedScore } from './scoreCache'
import type { Match } from './useMatch'

afterEach(() => vi.unstubAllGlobals())

test('speech is optional and failures leave a text alternative', () => {
  expect(renderToStaticMarkup(createElement(Dictate, { disabled: false, onText: vi.fn() }))).toContain('Type a question')
  expect(voiceError('not-allowed')).toContain('blocked')
  expect(voiceError('no-speech')).toContain('No speech')
  expect(voiceError('audio-capture')).toContain('No microphone')
  expect(voiceError('network')).toContain('type')
})

test('cache allowlist drops private fields including nested extras and tolerates disabled storage', () => {
  let raw = ''
  vi.stubGlobal('localStorage', { setItem: (_: string, value: string) => { raw = value }, getItem: () => raw })
  const sample = { id: 'demo', seq: 7, teams: [{name: 'Surat', email: 'private'}], token: 'private',
    innings: [{ runRate: 4, batting: [], bowling: [], chat: 'private' }] } as unknown as Match
  saveScore(sample, 1200)
  expect(raw).not.toContain('private')
  expect(savedScore('demo')?.match.seq).toBe(7)
  expect(savedScore('other')).toBeUndefined()
  raw = '{'
  expect(savedScore('demo')).toBeUndefined()
  vi.stubGlobal('localStorage', undefined)
  expect(() => saveScore(sample, 1200)).not.toThrow()
})
