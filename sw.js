/* Pas à pas : ouverture rapide et appli installable. Les données du cercle restent toujours en direct. */
const V = 'pap-eaef06d6a7';
const OCR = 'pap-ocr-7'; // la lecture de photo : gardée à part, pour ne pas la retélécharger à chaque mise à jour
const SHELL = ["./", "index.html", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "config.js", "sb.js", "vendor/supabase.js"];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V && k !== OCR).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || /\.(mp4|webm|m4a)$/.test(u.pathname)) return;
  if (/\/vendor\/ocr\//.test(u.pathname)) { e.respondWith(caches.open(OCR).then(async c => { const hit = await c.match(r.url); if (hit) return hit; const res = await fetch(r); if (res.ok) c.put(r.url, res.clone()).catch(() => {}); return res; })); return; }
  if (r.mode === 'navigate') { e.respondWith(fetch(r).then(res => { const c = res.clone(); caches.open(V).then(x => x.put('index.html', c)); return res; }).catch(() => caches.match('index.html'))); return; }
  e.respondWith(caches.match(r).then(hit => { const net = fetch(r).then(res => { if (res.ok) { const c = res.clone(); caches.open(V).then(x => x.put(r, c)); } return res; }).catch(() => hit); return hit || net; }));
});

/* notifications sur le téléphone */
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (x) { d = { body: e.data && e.data.text() }; }
  const opt = { body: d.body || 'Du nouveau dans ton cercle', icon: 'icons/icon-192.png', badge: 'icons/badge-96.png', tag: d.tag || 'pap', renotify: true, silent: !!d.silent, data: { url: d.url || './' } };
  e.waitUntil(Promise.all([
    self.registration.showNotification(d.title || 'Pas à pas', opt),
    navigator.setAppBadge ? self.registration.getNotifications().then(n => navigator.setAppBadge(n.length || 1)).catch(() => {}) : null
  ]));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data && e.notification.data.url || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    const c = cs.find(x => x.url.startsWith(self.registration.scope));
    if (c) { c.postMessage({ pap: 'open', url }); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
self.addEventListener('pushsubscriptionchange', e => {
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(cs => cs.forEach(c => c.postMessage({ pap: 'resub' }))));
});
