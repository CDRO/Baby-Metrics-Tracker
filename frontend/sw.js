// Service worker: keeps a copy of the page so the diary still opens when the server
// cannot be reached. The network is tried first; the cache only answers when it fails
// or takes too long. API calls are never cached.
const CACHE = 'babytagebuch-v1';
const FILES = ['./', 'style.css', 'app.js'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  const fromNet = fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  });
  fromNet.catch(() => {});   // handled below; avoids an unhandled rejection when the cache answers first
  const tooSlow = new Promise((_, reject) => setTimeout(reject, 4000));
  event.respondWith(
    Promise.race([fromNet, tooSlow])
      .catch(() => caches.match(req, { ignoreSearch: true }).then(hit => hit || caches.match('./')))
      .then(res => res || fromNet)
  );
});
