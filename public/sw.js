const SHELL_CACHE = 'jgcian-shell-v1';

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/manifest.json',
  '/icon.svg',
  '/icon-maskable.svg',
];

function shouldBypass(url) {
  const path = url.pathname;
  if (path === '/health' || path.startsWith('/health/')) return true;
  if (path.startsWith('/socket.io')) return true;
  if (path.startsWith('/admin')) return true;
  if (path.startsWith('/api/')) return true;
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== SHELL_CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;

  // Never intercept non-GET requests (POST, PUT, DELETE, etc.)
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Ignore cross-origin requests completely
  if (url.origin !== self.location.origin) return;

  // CRITICAL: Never cache Socket.io, health checks, API calls, or Admin panel
  if (shouldBypass(url)) return;

  // Navigation requests for the main app: network-first, offline shell fallback
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && (url.pathname === '/' || url.pathname === '/index.html')) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put('/index.html', copy));
          }
          return res;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Only cache-serve explicitly listed static user app shell files
  if (!SHELL_ASSETS.includes(url.pathname)) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
