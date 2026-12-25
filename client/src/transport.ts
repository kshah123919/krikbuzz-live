// Vite supplies the public backend origin at build time. Development uses its proxy.
export function backendOrigin(value?: string) {
  if (!value) return ''
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.origin !== value) {
    throw new Error('VITE_API_ORIGIN must be a bare HTTPS origin without a trailing slash')
  }
  return url.origin
}

const origin = backendOrigin(import.meta.env.VITE_API_ORIGIN)

export function apiFetch(path: string, options?: RequestInit) {
  if (!path.startsWith('/api/')) throw new Error('Invalid API path')
  return fetch(origin + path, options)
}

export function streamUrl(id: string, cursor: number, base = origin || location.origin) {
  const url = new URL('/ws', base)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('matchId', id)
  url.searchParams.set('since', String(cursor))
  return url.href
}
