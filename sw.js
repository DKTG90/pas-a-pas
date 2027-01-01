/* Pas à pas : ouverture immédiate depuis le téléphone, et appli installable.
   La page et les polices viennent du téléphone ; une nouvelle version se télécharge en arrière-plan. */
const V = 'pap-2f578827fd', VER = '2f578827fd';
const OCR = 'pap-ocr-7'; // la lecture de photo : gardée à part, pour ne pas la retélécharger à chaque mise à jour
const FONT = 'pap-polices-1'; // les polices aussi (changer le numéro si un fichier change)
const SHELL = ["univers.json", "./", "index.html", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "config.js", "sb.js", "vendor/supabase.js"];
const POLICES = ["vendor/fonts/nunito-latin.woff2", "vendor/fonts/montserrat-latin.woff2", "vendor/fonts/montserrat-i-latin.woff2", "vendor/fonts/caveat-latin.woff2", "vendor/fonts/amiri-400-latin.woff2", "vendor/fonts/amiri-700-latin.woff2", "vendor/fonts/amiri-400-arabic.woff2", "vendor/fonts/amiri-700-arabic.woff2", "vendor/fonts/nunito-latin-ext.woff2", "vendor/fonts/montserrat-latin-ext.woff2"];
const KEEP = [V, OCR, FONT], root = new URL('./', self.location).pathname;
self.addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(V);
  await c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })));
  // le site met parfois quelques minutes à se mettre à jour partout : on refuse une page d'une autre version
  const t = await (await c.match('index.html')).text();
  if (!t.includes('name="pap-v" content="' + VER + '"')) { await caches.delete(V); throw new Error('version pas encore prête'); }
  const f = await caches.open(FONT);
  await Promise.all(POLICES.map(async u => { if (!await f.match(u)) await f.add(u); })).catch(() => {});
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('pap-') && !KEEP.includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
const keep = async (name, r) => { const c = await caches.open(name), hit = await c.match(r.url); if (hit) return hit; const res = await fetch(r); if (res.ok) c.put(r.url, res.clone()).catch(() => {}); return res; };
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || /\.(mp4|webm|m4a)$/.test(u.pathname)) return;
  if (/\/vendor\/ocr\//.test(u.pathname)) { e.respondWith(keep(OCR, r)); return; }
  if (/\/vendor\/fonts\//.test(u.pathname)) { e.respondWith(keep(FONT, r)); return; }
  if (r.mode === 'navigate') {
    if (u.pathname !== root && u.pathname !== root + 'index.html') return;
    e.respondWith(caches.open(V).then(c => c.match('index.html')).then(hit => hit || fetch(r))); return;
  }
  const rel = u.pathname.slice(root.length);
  if (!u.search && SHELL.includes(rel)) { e.respondWith(caches.open(V).then(c => c.match(rel)).then(hit => hit || fetch(r))); return; }
  e.respondWith(caches.match(r).then(hit => { const net = fetch(r).then(res => { if (res.ok && !u.search) { const c = res.clone(); caches.open(V).then(x => x.put(r, c)); } return res; }).catch(x => { if (hit) return hit; throw x; }); return hit || net; }));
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
