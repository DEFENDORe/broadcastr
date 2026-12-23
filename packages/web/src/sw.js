// Service worker: caches the app shell so broadcastr opens instantly. Never touches the server's
// API, streams, or anything else (provider traffic, images).

const CACHE = 'broadcastr-%BUILD_ID%'
const SHELL = [
  './', 'index.html', 'assets/app.js', 'assets/app.css', 'manifest.webmanifest', 'favicon.svg',
  'icon-192.png', 'icon-512.png',
]

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith('broadcastr-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()))
})

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  // Only same-origin app files; everything else (streams, APIs, images) goes straight to the network
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)) }
      return res
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
  )
})
