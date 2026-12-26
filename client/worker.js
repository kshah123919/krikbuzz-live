// shell and version are set by build-worker.mjs. No runtime response caching.
self.addEventListener('install', event => {
  event.waitUntil(caches.open(version).then(cache => cache.addAll(
    shell.map(path => new Request(path, { credentials: 'omit', cache: 'reload' }))
  )))
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('krikbuzz-shell-') && key !== version) await caches.delete(key)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || request.headers.has('authorization')) return
  const route = request.mode === 'navigate' && ['/', '/dashboard', '/dashboard/', '/login', '/signup'].includes(url.pathname)
  if (!route && !shell.includes(url.pathname)) return
  const cached = async () => (await caches.open(version)).match(route ? '/' : url.pathname)
  event.respondWith(route ? fetch(request).catch(cached) : cached().then(hit => hit || fetch(request)))
})
