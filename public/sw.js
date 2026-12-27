const STATIC_CACHE = 'krikbuzz-static-v2';
const DATA_CACHE = 'krikbuzz-data-v2';
const STATIC_ASSETS = ['/', '/index.html', '/styles.css', '/app.js', '/manifest.json', '/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => cache.addAll(STATIC_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== STATIC_CACHE && k !== DATA_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache authenticated requests, auth endpoints, push endpoints, or private data
  if (req.headers.get('Authorization')) return;
  if (
    url.pathname.startsWith('/api/auth/') ||
    url.pathname.startsWith('/api/push/') ||
    url.pathname.includes('/predictions')
  ) {
    return;
  }

  // Network-first with offline cache fallback for public scorecard & balls only
  if (url.pathname.endsWith('/scorecard') || url.pathname.endsWith('/balls')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(DATA_CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // Do not intercept other API calls or WebSockets
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) {
    return;
  }

  // Cache-first for static app shell so offline scorecard renders immediately
  event.respondWith(
    caches.match(req).then(
      (cached) =>
        cached ||
        fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        })
    )
  );
});

// Genuine background Web Push handler for wicket notifications (requires VAPID env vars)
self.addEventListener('push', (event) => {
  let data = { title: 'WICKET! — Krikbuzz Live', body: 'A wicket just fell in the match.', url: '/' };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch (_err) {
    // use default payload
  }

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icon.svg',
      badge: '/icon.svg',
      tag: data.seq ? `wicket-${data.seq}` : 'wicket-alert',
      renotify: false,
      data: { url: data.url || '/' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification?.data?.url || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
      return null;
    })
  );
});
