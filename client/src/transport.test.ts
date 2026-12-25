import { test, expect, vi } from 'vitest'
import { backendOrigin, streamUrl } from './transport'

test('local Vite and HTTPS deployments preserve the replay cursor', () => {
  expect(streamUrl('demo', 42, 'http://localhost:5173')).toBe('ws://localhost:5173/ws?matchId=demo&since=42')
  expect(streamUrl('demo', 42, 'https://api.example')).toBe('wss://api.example/ws?matchId=demo&since=42')
})

test('reject unsafe or ambiguous backend origins', () => {
  for (const value of ['http://api.example', 'https://api.example/', 'https://api.example/api',
    'https://api.example?x', 'https://user@api.example', 'javascript:void(0)']) {
    expect(() => backendOrigin(value)).toThrow()
  }
})

test('REST and WebSocket share the configured backend', async () => {
  vi.resetModules()
  vi.stubEnv('VITE_API_ORIGIN', 'https://backend.example')
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  try {
    const deployed = await import('./transport')
    deployed.apiFetch('/api/matches')
    expect(request).toHaveBeenCalledWith('https://backend.example/api/matches', undefined)
    expect(deployed.streamUrl('demo', 7)).toBe('wss://backend.example/ws?matchId=demo&since=7')
    expect(() => deployed.apiFetch('//other.example')).toThrow()
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})
