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
  if (d.tag === 'ender-now') return e.waitUntil(showNow(d));
  if ((nowRead(d.url) || {}).off) { d.url = ''; e.waitUntil(nowEnd(+(/^ender-(\d{9,})$/.exec(d.tag || '') || [0, 0])[1] / 16 * 1000 || Date.now())); }
  if (d.tag === 'ender-alarm') return e.waitUntil(ringAlarm(d));
  e.waitUntil(self.registration.showNotification(d.title || APP, {
    body: d.body || '', icon: d.icon || 'icon-192.png', badge: 'badge-96.png',
    tag: d.tag || undefined, data: { url: d.url || self.registration.scope }
  }));
});
self.addEventListener('notificationclick', (e) => {
  if (e.notification.tag === 'ender-now') return e.waitUntil(nowOpen());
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
  const id = (/#sw=(\d+)/.exec(d.url || '') || [])[1], c = await caches.open(AL); d.url = '';   // v1.50: Silence is for one change; the next one, minutes later, rings
  if (id) { const r = await c.match('id'), was = r ? await r.text() : ''; if (was !== id) { await c.put('id', new Response(id)); if (was) { quietTo = 0; await c.delete('until'); } } }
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
/* Ender Link v1.49 · the print in progress as one notice that stays (added to sw.js by tools/build_site.py).
   The printer sends a push every 1 %: "…#now=state|%|seconds left|layer|layers|nozzle|bed|elapsed|when|seconds to the filament change|next filament|file".
   It replaces the one before, without sound, with the picture drawn here. Swiped away, it comes back with the next one. Tapping it opens the app and it stays.
   Any other notice with no print going says "#now=off". The page takes it away too. */
const NOW = 'ender-now', nowTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const nowDur = (s) => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0'); };
function nowRead(url) {
  const i = String(url || '').indexOf('#now='); if (i < 0) return null;
  const v = url.slice(i + 5); if (v === 'off') return { off: true };
  const a = v.split('|'); if (a.length < 12) return null;
  const n = a.slice(1, 10).map((x) => +x || 0);
  return { c: a[0], p: Math.min(100, Math.max(0, n[0])), left: n[1], layer: n[2], layers: n[3], h: n[4], b: n[5], el: n[6], t: (n[7] || Date.now() / 1000) * 1000, sw: n[8], next: a[10], file: a.slice(11).join('|').replace(/\.(gcode|gco|g)$/i, '') };
}
function nowText(d) {
  const p = Math.floor(d.p) + '%', end = d.left >= 0 ? nowTime(d.t + d.left * 1000) : '';   // the hour it ends stays true between updates; "time left" would not
  const title = d.c === 'F' ? p + ' · change the filament' : d.c === 'Z' ? p + ' · paused' : d.c === 'L' ? p + ' · no contact with the printer' : d.c === 'H' ? 'Heating' + (end ? ' · ends ' + end : '') : p + (end ? ' · ends ' + end : ' · printing');
  const chg = d.sw >= 0 && d.c === 'P' ? 'Filament' + (d.next ? ' ' + d.next : '') + ' at ' + nowTime(d.t + d.sw * 1000) : '';
  const lay = d.layer > 0 ? 'Layer ' + d.layer + (d.layers > 0 ? '/' + d.layers : '') : '';
  return { title, end, chg, lay, body: [chg, lay, d.h + '°/' + d.b + '°', d.file].filter(Boolean).join(' · ') };
}
/* The icon's nozzle and layers: the piece grows with the print, the nozzle stands over the layer being made */
function nowPiece(g, x, y, w, d) {
  const N = 12, v = d.p / 100 * N, n = Math.max(1, Math.ceil(v)), hx = w / 2, hy = hx * .36, lh = w * .062, still = d.c !== 'P', hot = still ? '#96969e' : '#ff9d45';
  const slab = (cy, top, l, r) => { const f = (c, ...q) => { g.fillStyle = c; g.beginPath(); q.forEach(([a, b], i) => g[i ? 'lineTo' : 'moveTo'](x + a, cy + b)); g.fill(); };
    f(l, [-hx, 0], [0, hy], [0, hy + lh * .8], [-hx, lh * .8]); f(r, [hx, 0], [0, hy], [0, hy + lh * .8], [hx, lh * .8]); f(top, [-hx, 0], [0, -hy], [hx, 0], [0, hy]); };
  g.strokeStyle = '#2f2f34'; g.lineWidth = w * .012; g.beginPath(); [[-1.25, 0], [0, -1.25], [1.25, 0], [0, 1.25]].forEach(([a, b], i) => g[i ? 'lineTo' : 'moveTo'](x + a * hx, y + lh + b * hy)); g.closePath(); g.stroke();
  let cy = y; for (let i = 0; i < n; i++) { cy = y - i * lh; const last = i === n - 1; slab(cy, last ? hot : '#6d6d75', last && !still ? '#c2581c' : '#4a4a51', last && !still ? '#8f3f13' : '#37373c'); }
  const a = d.p * 2.4, nx = x + Math.cos(a) * hx * .42, ny = cy + Math.sin(a * 1.7) * hy * .42 - (d.c === 'Z' || d.c === 'F' ? w * .12 : 0), u = w * .15;
  if (!still) { const q = g.createRadialGradient(nx, ny, 0, nx, ny, u * 1.5); q.addColorStop(0, 'rgba(255,195,110,.95)'); q.addColorStop(1, 'rgba(255,157,69,0)'); g.fillStyle = q; g.fillRect(nx - u * 2, ny - u * 2, u * 4, u * 4); }
  g.fillStyle = '#ececee'; g.beginPath(); [[-.18, 0], [.18, 0], [.75, -.75], [.75, -1.7], [-.75, -1.7], [-.75, -.75]].forEach(([b, c], i) => g[i ? 'lineTo' : 'moveTo'](nx + b * u, ny + c * u)); g.fill();
  g.fillStyle = '#96969e'; g.fillRect(nx - u * 1.05, ny - u * 2.25, u * 2.1, u * .55);
}
async function nowUrl(cv) {
  const b = new Uint8Array(await (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer()); let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return 'data:image/png;base64,' + btoa(s);
}
async function nowIcon(d) {
  const cv = new OffscreenCanvas(192, 192), g = cv.getContext('2d'); g.fillStyle = '#141416'; g.fillRect(0, 0, 192, 192);
  nowPiece(g, 96, 146, 118, d); return nowUrl(cv);
}
async function nowImage(d, t, egg) {
  const W = 960, H = 480, cv = new OffscreenCanvas(W, H), g = cv.getContext('2d'), F = (z, w) => { g.font = (w || 400) + ' ' + z + 'px system-ui, Roboto, sans-serif'; };
  const fit = (s, x, y, max) => { let z = s; if (g.measureText(z).width > max) { while (z && g.measureText(z + '…').width > max) z = z.slice(0, -1); z += '…'; } g.fillText(z, x, y); };
  g.fillStyle = '#141416'; g.fillRect(0, 0, W, H);
  if (egg) { const h = new Date(d.t).getHours(); if (h < 6) { g.fillStyle = '#ececee'; for (let i = 0; i < 14; i++) g.fillRect(40 + i * 137 % 300, 24 + i * 71 % 130, i % 3 ? 3 : 5, i % 3 ? 3 : 5); g.beginPath(); g.arc(66, 74, 24, 0, 7); g.fill(); g.fillStyle = '#141416'; g.beginPath(); g.arc(77, 67, 21, 0, 7); g.fill(); } }   // docs/EASTER_EGGS.md
  nowPiece(g, 200, 335, 250, d);
  const x = 400, w = W - x - 44; g.textBaseline = 'alphabetic';
  g.fillStyle = '#ececee'; F(118, 700); const big = Math.floor(d.p) + '%'; g.fillText(big, x - 4, 140);
  const bw = g.measureText(big).width; g.fillStyle = '#96969e'; F(32); fit({ F: 'Change the filament', Z: 'Paused', L: 'No contact', H: 'Heating' }[d.c] || (d.left >= 0 ? nowDur(d.left) + ' left' : 'Printing'), x + bw + 22, 100, w - bw - 22);
  g.fillStyle = '#ececee'; F(36, 600); if (t.end && (d.c === 'P' || d.c === 'H')) fit('ends ' + t.end, x + bw + 22, 140, w - bw - 22);
  g.fillStyle = '#2a2a2e'; g.beginPath(); g.roundRect(x, 176, w, 16, 8); g.fill(); g.fillStyle = d.c === 'P' ? '#ff9d45' : '#96969e'; g.beginPath(); g.roundRect(x, 176, Math.max(16, w * d.p / 100), 16, 8); g.fill();
  const cell = (k, v, cx, c) => { g.fillStyle = '#96969e'; F(25); g.fillText(k, cx, 246); g.fillStyle = c; F(44, 600); fit(v, cx, 294, 165); };
  cell('Nozzle', d.h + '°', x, '#ff9d45'); cell('Bed', d.b + '°', x + 172, '#7fb3ff'); if (d.layer > 0) cell('Layer', d.layer + (d.layers > 0 ? '/' + d.layers : ''), x + 344, '#ececee'); else cell('Printing for', nowDur(d.el), x + 344, '#ececee');
  g.fillStyle = '#ffc36e'; F(29, 600); if (t.chg) fit(t.chg, x, 360, w); g.fillStyle = '#96969e'; F(29); fit(d.file, x, t.chg ? 406 : 366, w);
  return nowUrl(cv);
}
/* v1.51.1: this file updates itself with the notices too. Before, the phone kept the old one until the app was opened, and the card came as bare text ("9%") */
let updAt = 0;
self.addEventListener('push', (e) => { if (Date.now() - updAt < 3600000) return; updAt = Date.now(); e.waitUntil(self.registration.update().catch(() => {})); });
const nowList = () => self.registration.getNotifications({ tag: NOW });
async function nowOff() { for (const n of await nowList()) if (n.tag === NOW) n.close(); }
let nowTurn = Promise.resolve();   // one at a time: a phone that wakes up gets several together
const showNow = (msg) => (nowTurn = nowTurn.then(() => showNow1(msg)).catch(() => {}));
async function showNow1(msg) {
  let d = nowRead(msg.url), on = null; const c = await caches.open('ender-log'); if (!d || d.off) d = null;
  const r = await c.match('now-off'), off = r ? +(await r.text()) : 0;
  for (const n of await nowList()) if (n.tag === NOW && n.data && n.data.now) on = n.data.now;
  const late = d && d.t < off; if (on && d && on.t > d.t) d = on;   // an old one that came after: the newer stays
  const o = { body: msg.body || '', icon: 'icon-192.png', badge: 'badge-96.png', tag: NOW, renotify: false, silent: true, data: { url: self.registration.scope, now: d } }; let title = msg.title || 'Printing';
  if (d) {
    const t = nowText(d); title = t.title; o.body = t.body; o.timestamp = d.t;
    try { o.icon = await nowIcon(d); o.image = await nowImage(d, t, !(await c.match('noegg'))); o.body = '';   // v1.51.2 (Tom): the picture says it all; Android always keeps the title, which is also what shows folded and on the lock screen
      if (t.chg && d.sw < 1800) title = Math.floor(d.p) + '% · filament at ' + nowTime(d.t + d.sw * 1000); } catch (e) { /* no canvas here: the plain card */ }
  }
  try { await self.registration.showNotification(title, o); } catch (e) { self.nowErr = String(e); if (o.image) { delete o.image; if (d) o.body = nowText(d).body; o.icon = 'icon-192.png'; await self.registration.showNotification(title, o).catch(() => {}); } }   // the plain card before none
  if (late) await nowOff();   // the print was over before this one arrived (a push has to show something)
}
async function nowEnd(at) { await (await caches.open('ender-log')).put('now-off', new Response(String(at))); await nowTurn; await nowOff(); }
async function nowOpen() {
  for (const w of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) if (w.url.startsWith(self.registration.scope) && 'focus' in w) return w.focus();
  return self.clients.openWindow(self.registration.scope);
}
self.addEventListener('message', (e) => {
  if (e.data === 'now-off') e.waitUntil(nowOff());
  else if (e.data && 'noegg' in e.data) e.waitUntil(caches.open('ender-log').then((c) => e.data.noegg ? c.put('noegg', new Response('1')) : c.delete('noegg')));
});
