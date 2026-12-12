/* Tom Kit · service worker (v1.0). Copy to the app root as sw.js and set APP below.
   - Network first with a short timeout: when online, every open shows the newest version;
     offline (or a slow network) it opens instantly from the last copy.
   - Activates at once (no "close all tabs" step) and cleans old caches.
   - Generic Web Push: shows what tom-push sends, with the app's own icon and badge. */
const APP = 'ender-link';                       // short app id, same as app.json "id"
const CACHE = APP + '-kit-v1';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'app.json', 'tom-update.js', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
const TIMEOUT = 3000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k.startsWith(APP + '-kit-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function fresh(req) {
  // no-cache = revalidate with the server (ETag), so GitHub Pages' 10-minute cache can't serve an old copy
  const r = req.mode === 'navigate' ? new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' }) : new Request(req, { cache: 'no-cache' });
  return fetch(r);
}

self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.endsWith('/app.json') && url.search.includes('t=')) return;   // update checks always go to the network
  const key = req.mode === 'navigate' ? 'index.html' : req;
  e.respondWith(new Promise((resolve) => {
    let done = false;
    const fromCache = () => caches.match(key, { ignoreSearch: req.mode === 'navigate' });
    const t = setTimeout(() => fromCache().then((hit) => { if (hit && !done) { done = true; resolve(hit); } }), TIMEOUT);
    fresh(req).then((res) => {
      clearTimeout(t);
      if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(key, copy)).catch(() => {}); }
      if (!done) { done = true; resolve(res); }
    }).catch(() => {
      clearTimeout(t);
      fromCache().then((hit) => { if (!done) { done = true; resolve(hit || Response.error()); } });
    });
  }));
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || APP, {
    body: d.body || '', icon: d.icon || 'icons/icon-192.png', badge: 'icons/badge-96.png',
    tag: d.tag || undefined, data: { url: d.url || self.registration.scope }
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    for (const c of cs) if (c.url.startsWith(self.registration.scope) && 'focus' in c) return c.focus();
    return self.clients.openWindow(url);
  }));
});
