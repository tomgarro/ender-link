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
  e.waitUntil(logPush(d).catch(() => {}));
  if (d.tag === 'ender-alarm') return e.waitUntil(ringAlarm(d));
  e.waitUntil(self.registration.showNotification(d.title || APP, {
    body: d.body || '', icon: d.icon || 'icon-192.png', badge: 'badge-96.png',
    tag: d.tag || undefined, data: { url: d.url || self.registration.scope }
  }));
});
self.addEventListener('notificationclick', (e) => {
  if (e.notification.tag === 'ender-alarm') e.waitUntil(quietAlarm(true));
  if (e.action === 'quiet') return e.notification.close();
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    for (const c of cs) if (c.url.startsWith(self.registration.scope) && 'focus' in c) return c.focus();
    return self.clients.openWindow(url);
  }));
});
/* Ender Link v1.35 · filament change alarm (added to sw.js by tools/build_site.py).
   One push = the same notice shown again every 7 s for 21 s, with the phone's own notification sound (the browser gives no other).
   If the app is open and already playing the music, the notice comes without sound. The ESP32 sends another every 30 s for 5 min.
   Tapping it, Silence or swiping it away stops everything: this notice, the open pages, and the printer's next pushes. */
const AL = 'alarm-quiet';
let ringing = 0, quietTo = 0;   // quietTo first, at once: the cache takes a moment and a ring could slip in between
async function quietAlarm(tell) {
  quietTo = Date.now() + 600000; ringing++;
  const c = await caches.open(AL); await c.put('until', new Response(String(quietTo)));
  for (const n of await self.registration.getNotifications({ tag: 'ender-alarm' })) n.close();
  if (!tell) return;
  for (const w of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) w.postMessage('alarm-quiet');
  const u = await c.match('hush'), now = Date.now(); if (!u) return;   // the printer too: it stops sending (relay, from firmware 1.35)
  await fetch(await u.text(), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: {
    c: { stringValue: [Math.random().toString(36).slice(2, 10), now, 'cmd', 'hush', '0'].join('|') }, w: { integerValue: String(now) } } }) }).catch(() => {});
}
async function isQuiet() { if (Date.now() < quietTo) return true; const r = await (await caches.open(AL)).match('until'); return !!r && Date.now() < +(await r.text()); }
async function isHeard() {   // is an open page playing the music?
  const ws = await self.clients.matchAll({ type: 'window' });
  return (await Promise.all(ws.map((w) => new Promise((r) => { const m = new MessageChannel(); m.port1.onmessage = (e) => r(!!e.data); setTimeout(() => r(false), 500); w.postMessage('alarm-heard?', [m.port2]); })))).some(Boolean);
}
async function ringAlarm(d) {
  const show = (loud) => self.registration.showNotification(d.title || 'Change the filament now', {
    body: d.body || '', icon: 'icon-192.png', badge: 'badge-96.png', tag: 'ender-alarm', renotify: loud, silent: !loud, requireInteraction: true,
    ...(loud ? { vibrate: [300, 200, 300] } : {}), actions: [{ action: 'quiet', title: 'Silence' }], data: { url: d.url || self.registration.scope } });
  if (await isQuiet()) return show(false);
  const me = ++ringing;
  for (let i = 0; i < 3; i++) {
    const heard = await isHeard(); if (me !== ringing || await isQuiet()) return;
    if (!heard || !i) await show(!heard).catch(() => {});
    if (await isQuiet()) { for (const n of await self.registration.getNotifications({ tag: 'ender-alarm' })) n.close(); return; }
    await new Promise((r) => setTimeout(r, 7000));
  }
}
self.addEventListener('notificationclose', (e) => { if (e.notification.tag === 'ender-alarm') e.waitUntil(quietAlarm(true)); });
self.addEventListener('message', (e) => {
  if (e.data === 'alarm-quiet') e.waitUntil(quietAlarm(false));
  else if (e.data && e.data.hush) e.waitUntil(caches.open(AL).then((c) => c.put('hush', new Response(e.data.hush))));
});
/* v1.36: how long each notice took to get here. The tag carries the time the printer made it (seconds x 16). Shown in Settings > This phone */
async function logPush(d) {
  const m = /^ender-(\d{9,})$/.exec(d.tag || ''), t = m ? Math.floor(+m[1] / 16) : 0, now = Date.now() / 1000;
  if (t < 1.7e9 || t > now + 600) return;
  const c = await caches.open('ender-log'), r = await c.match('late'), a = r ? await r.json() : [];
  a.push([Math.round(now), Math.max(0, Math.round(now - t))]); await c.put('late', new Response(JSON.stringify(a.slice(-10))));
}
