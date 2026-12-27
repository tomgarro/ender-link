/* Tom Kit · service worker (v1.0). Copy to the app root as sw.js and set APP below.
   - Network first with a short timeout: when online, every open shows the newest version;
     offline (or a slow network) it opens instantly from the last copy.
   - Activates at once (no "close all tabs" step) and cleans old caches.
   - Generic Web Push: shows what tom-push sends, with the app's own icon and badge. */
const APP = 'ender-link';                       // short app id, same as app.json "id"
const CACHE = APP + '-kit-v1';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'app.json', 'tom-update.js', 'tom-push-client.js', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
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
  if (d.tag === 'ender-alarm') return e.waitUntil(ringAlarm(d));
  e.waitUntil(self.registration.showNotification(d.title || APP, {
    body: d.body || '', icon: d.icon || 'icon-192.png', badge: 'badge-96.png',
    tag: d.tag || undefined, data: { url: d.url || self.registration.scope }
  }));
});
self.addEventListener('notificationclick', (e) => {
  if (e.notification.tag === 'ender-alarm') e.waitUntil(quietAlarm());
  if (e.action === 'quiet') return e.notification.close();
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    for (const c of cs) if (c.url.startsWith(self.registration.scope) && 'focus' in c) return c.focus();
    return self.clients.openWindow(url);
  }));
});
/* Ender Link v1.34 · filament change alarm (added to sw.js by tools/build_site.py).
   One push = the same notice shown again every 3 s for 24 s, so the phone rings and vibrates like an alarm. The ESP32 sends
   another every 30 s for 5 min while the printer waits. Tapping it, Silence or swiping it away stops it for 10 min. */
const AL = 'alarm-quiet';
async function quietAlarm() { const c = await caches.open(AL); await c.put('until', new Response(String(Date.now() + 600000))); }
async function isQuiet() { const r = await (await caches.open(AL)).match('until'); return !!r && Date.now() < +(await r.text()); }
let ringing = 0;
async function ringAlarm(d) {
  const show = (loud) => self.registration.showNotification(d.title || 'Change the filament now', {
    body: d.body || '', icon: 'icon-192.png', badge: 'badge-96.png', tag: 'ender-alarm', renotify: loud, silent: !loud, requireInteraction: true,
    ...(loud ? { vibrate: [700, 200, 700, 200, 700] } : {}), actions: [{ action: 'quiet', title: 'Silence' }], data: { url: d.url || self.registration.scope } });
  if (await isQuiet()) return show(false);
  const me = ++ringing;
  for (let i = 0; i < 8; i++) {
    if (me !== ringing || await isQuiet()) return;
    show(true).catch(() => {}); await new Promise((r) => setTimeout(r, 3000));
  }
}
self.addEventListener('notificationclose', (e) => { if (e.notification.tag === 'ender-alarm') e.waitUntil(quietAlarm()); });
