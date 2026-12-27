// This service worker never receives File objects or scan data. The version
// follows the shell files: `npm run ma-media:versao` updates it and a test
// checks it. Do not touch other MA-CODE caches.
const prefix = 'ma-media-shell-'
const version = '08dc61ac00b5'
const cacheName = prefix + version
const root = '/ma-media/'
const assets = ['', 'app.js', 'scan.js', 'picks.js', 'list.js', 'manage.js', 'style.css', 'mark.svg', 'scene.svg',
  'app.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'].map(name => root + name)

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName)
    const requests = assets.map(path => new Request(path, { credentials: 'omit', cache: 'reload', redirect: 'error', referrerPolicy: 'no-referrer' }))
    await cache.addAll(requests)
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return
  const path = url.pathname === '/ma-media' ? root : url.pathname
  if (!assets.includes(path)) return
  // Never forward an arbitrary query, referrer or request body.
  event.respondWith((async () => {
    const cache = await caches.open(cacheName)
    const hit = await cache.match(path)
    if (hit) return hit
    const response = await fetch(path, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' })
    if (response.ok) await cache.put(path, response.clone()).catch(() => {})
    return response
  })())
})

self.addEventListener('message', event => {
  if (event.data !== 'ready' || !event.ports[0]) return
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName)
    const entries = await Promise.all(assets.map(path => cache.match(path)))
    event.ports[0].postMessage(entries.every(Boolean))
  })())
})
