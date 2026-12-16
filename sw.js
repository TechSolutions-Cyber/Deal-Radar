const CACHE = 'deal-radar-v2';
const ASSETS = ['/', '/index.html', '/manifest.json', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
  ));
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Seite und Angebotsdaten: immer zuerst aus dem Netz, damit neue Angebote
  // sofort ankommen; Cache nur als Offline-Fallback.
  if (e.request.mode === 'navigate' || url.pathname.startsWith('/data/')) {
    e.respondWith(
      fetch(e.request)
        .then(res => {
          if (res.ok && e.request.method === 'GET') {
            const copy = res.clone();
            caches.open(CACHE).then(c => c.put(e.request, copy));
          }
          return res;
        })
        .catch(() => caches.match(e.request).then(c => c || caches.match('/index.html')))
    );
    return;
  }
  e.respondWith(
    caches.match(e.request).then(cached => cached || fetch(e.request))
  );
});

self.addEventListener('push', e => {
  e.waitUntil(self.registration.showNotification('Deal Radar', {
    body: e.data ? e.data.text() : 'Neue Angebote verfügbar!',
    icon: '/icon.png',
    badge: '/icon.png'
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  clients.openWindow('/');
});
