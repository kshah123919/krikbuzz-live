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

self.addEventListener('push', event => {
  const data = event.data?.json()
  if (!Number.isSafeInteger(data?.seq) || typeof data.body !== 'string') return
  event.waitUntil(self.registration.showNotification('Wicket! · Krikbuzz Live', {
    body: data.body, icon: '/icon-192.png', tag: 'demo-wicket-' + data.seq, renotify: false
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const dashboard = windows.find(client => new URL(client.url).pathname === '/dashboard')
    if (dashboard) return dashboard.focus()
    return self.clients.openWindow('/dashboard')
  })())
})
