// Service worker: keeps the app itself (not what is in it) on the device, all of one build together, so it opens at
// once and also when the server is out of reach. Never touches the server's API, streams, pictures, or what other
// apps ask for (playlists, guides).

const CACHE = 'broadcastr-%BUILD_ID%'
/** The app as this build has it: what the page asks for, by the very same address */
const PROGRAM = ['assets/app.js?v=%BUILD_ID%', 'assets/app.css?v=%BUILD_ID%', ...['%PARTS%']]
/** These keep their address from build to build, so the browser may still have the last one's */
const REST = ['./', 'tv.html', 'manifest.webmanifest', 'favicon.svg', 'icon-192.png', 'icon-512.png', 'tmdb.svg']
/** A server that says nothing gets this long (ms) before the page that is here is taken */
const PATIENCE = 4000

const BASE = new URL('./', self.location.href)
const inApp = (url) => url.pathname.slice(BASE.pathname.length)

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll([...PROGRAM, ...REST.map((u) => new Request(u, { cache: 'reload' }))]))
    .then(() => self.skipWaiting()))
})

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith('broadcastr-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()))
})

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== BASE.origin || !url.pathname.startsWith(BASE.pathname)) return
  const path = inApp(url)
  if (e.request.mode === 'navigate') {
    // (not a file or a playlist somebody opens at an address of its own)
    if (['', 'index.html', 'tv.html'].includes(path)) e.respondWith(page(e.request, path === 'tv.html' ? path : './'))
  } else if (/^assets\/(chunks|fonts)\//.test(path) || (path.startsWith('assets/') && url.searchParams.has('v'))) {
    e.respondWith(forGood(e.request))
  } else if (REST.includes(path)) {
    e.respondWith(fetch(e.request).catch(() => kept(path)))
  }
})

/** From the cache of this build; an answer that is no answer where there is none */
const kept = (what) => caches.open(CACHE).then((c) => c.match(what)).then((r) => r || Response.error())

/** What never changes under its address: from here if it is here, else fetched once and kept */
async function forGood (request) {
  const cache = await caches.open(CACHE)
  const had = await cache.match(request)
  if (had) return had
  const res = await fetch(request)
  // (a copy that can't be kept, the disk being full, is no reason to go without)
  if (res.ok) await cache.put(request, res.clone()).catch(() => undefined)
  return res
}

/** The page: the server's own, or the one that is here when the server isn't, or takes its time */
function page (request, name) {
  return new Promise((done) => {
    const late = setTimeout(() => caches.open(CACHE).then((c) => c.match(name)).then((r) => { if (r) done(r) }), PATIENCE)
    fetch(request).then(
      (res) => { clearTimeout(late); done(res) },
      () => { clearTimeout(late); done(kept(name)) }
    )
  })
}
