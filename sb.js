/* Pas à pas : branchement sur Supabase.
   Ce fichier offre à l'appli une interface simple (db, user, assets, downloads) et les fonctions du compte. */
(() => {
  'use strict';
  const CFG = window.PAP_CONFIG || {};
  const sb = window.supabase.createClient(CFG.url, CFG.key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'pap-auth' },
    realtime: { params: { eventsPerSecond: 20 } }
  });
  const clone = o => o === undefined ? undefined : JSON.parse(JSON.stringify(o));
  const rid = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 20);
  const meta = { fromCache: false, hasPendingWrites: false }, metaC = { fromCache: true, hasPendingWrites: false };
  let uid = null, authed = false;

  /* ---------- copie du cercle sur le téléphone : elle s'affiche tout de suite, puis le serveur la remplace ---------- */
  const ls = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} } };
  const KV = (() => {
    let p = null; const P = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    const st = async m => { p = p || P((() => { const r = indexedDB.open('pap-copie', 1); r.onupgradeneeded = () => r.result.createObjectStore('s'); return r; })()); return (await p).transaction('s', m).objectStore('s'); };
    return {
      async get(k) { try { return await P((await st('readonly')).get(k)); } catch (e) { return undefined; } },
      async put(k, v) { try { await P((await st('readwrite')).put(v, k)); } catch (e) {} },
      async drop(pre) { try { const s = await st('readwrite'); await P(pre ? s.delete(IDBKeyRange.bound(pre, pre + '\uffff')) : s.clear()); } catch (e) {} }
    };
  })();
  const keyD = path => uid + '|' + path, keyQ = q => uid + '|' + q.parent + '?' + JSON.stringify([q.w, q.o, q.l]);
  let saveT = 0;
  function saveSoon() { clearTimeout(saveT); saveT = setTimeout(saveAll, 900); }
  function saveAll() {
    clearTimeout(saveT); if (!uid) return;
    for (const [path, s] of docL) for (const l of s) if (l.net && l.data != null && !pend.has(path)) { KV.put(keyD(path), clone(l.data)); break; }
    for (const q of colL) if (q.net && ![...pend.keys()].some(p => q.map.has(p))) KV.put(keyQ(q), runQ(q).map(x => clone(x)));
  }
  function forget() { clearTimeout(saveT); ls.set('pap-uid', null); ls.set('pap-vue', null); ls.set('pap-anon', null); return KV.drop(''); }

  /* ---------- erreurs ---------- */
  function fail(e) {
    const m = (e && (e.message || e.error_description || '')) + '';
    const c = e && e.code;
    if (c === '42501' || /row-level security|forbidden|permission/i.test(m)) return { code: 'invalid_argument', message: m };
    if (c === 'P0002' || /not_found/.test(m)) return { code: 'not_found', message: m };
    if (/Payload too large|exceeded the maximum allowed size|413/i.test(m)) return { code: 'too_large', message: m };
    if (/quota|storage limit/i.test(m)) return { code: 'quota_exceeded', message: m };
    if (/Failed to fetch|NetworkError|network|timeout|Load failed/i.test(m)) return { code: 'unavailable', message: m };
    return { code: c || 'unknown', message: m };
  }
  const ok = r => { if (r.error) throw fail(r.error); return r.data; };

  /* ---------- cache local + temps réel ---------- */
  const docL = new Map();   // chemin -> Set(écouteurs)
  const colL = new Set();   // requêtes écoutées
  let channel = null, wasDown = false;
  const vers = new Map(); // nombre de changements locaux par chemin ou dossier (évite qu'une lecture lente écrase une écriture récente)
  const bump = k => vers.set(k, (vers.get(k) || 0) + 1);
  // modifications envoyées mais pas encore confirmées : on les montre tout de suite, et elles restent visibles
  // même si une réponse plus ancienne du serveur arrive entre-temps (un tap rapide n'est jamais perdu)
  const pend = new Map(); // chemin -> [patch…]
  const patchJ = (a, b) => {
    if (b === null || typeof b !== 'object' || Array.isArray(b)) return b;
    const r = a && typeof a === 'object' && !Array.isArray(a) ? { ...a } : {};
    for (const [k, v] of Object.entries(b)) { if (v === null) delete r[k]; else r[k] = v && typeof v === 'object' && !Array.isArray(v) ? patchJ(r[k], v) : v; }
    return r;
  };
  const withPend = (path, data) => { const ps = pend.get(path); return ps && data != null ? ps.reduce(patchJ, data) : data; };
  function cached(path) {
    const ls = docL.get(path); if (ls) for (const l of ls) if (l.data != null) return l.data;
    for (const q of colL) if (q.map.has(path)) return q.map.get(path);
    return undefined;
  }

  function snap(path, data, m) { return { id: path.split('/').pop(), exists: data != null, data: () => clone(data == null ? undefined : data), metadata: m || meta, ref: docRef(path) }; }
  function qsnap(list, m) { const docs = list.map(([p, d]) => snap(p, d)); return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: m || meta }; }
  function runQ(q) {
    let l = [...q.map.entries()];
    for (const [f, , v] of q.w) l = l.filter(([, d]) => d && d[f] === v);
    if (q.o) { const [f, dir] = q.o, s = dir === 'desc' ? -1 : 1; l.sort((a, b) => { const x = a[1][f] ?? 0, y = b[1][f] ?? 0; return (x > y ? 1 : x < y ? -1 : 0) * s; }); }
    if (q.l) l = l.slice(0, q.l);
    return l;
  }
  const emitQ = q => { try { q.next(qsnap(runQ(q), q.net ? meta : metaC)); } catch (e) { console.warn(e); } };
  function applyLocal(path, data) { // data null = supprimé
    const parent = path.replace(/\/[^/]+$/, '');
    bump(path); bump(parent);
    const ls = docL.get(path); if (ls) ls.forEach(l => { l.data = data; try { l.next(snap(path, data)); } catch (e) { console.warn(e); } });
    for (const q of colL) if (q.parent === parent) {
      const had = q.map.has(path);
      if (data == null) { if (!had) continue; q.map.delete(path); if (q.l && q.full) refetchQ(q); }
      else q.map.set(path, data);
      emitQ(q);
    }
    saveSoon();
  }
  function ensureChannel() {
    if (channel || !uid || !authed) return;
    channel = sb.channel('pap-docs').on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, ev => {
      if (ev.eventType === 'DELETE') { const p = ev.old && ev.old.path; if (p) applyLocal(p, null); }
      else if (ev.new && ev.new.path) applyLocal(ev.new.path, withPend(ev.new.path, ev.new.data));
    }).subscribe(st => {
      if (st === 'SUBSCRIBED') { if (wasDown) { wasDown = false; refetchAll(); } }
      else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT' || st === 'CLOSED') wasDown = true;
    });
  }
  async function fetchDoc(path) { return ok(await sb.from('docs').select('data').eq('path', path).maybeSingle())?.data ?? null; }
  async function fetchQ(q) {
    let r = sb.from('docs').select('path,data').eq('parent', q.parent);
    for (const [f, , v] of q.w) r = r.eq('data->>' + f, String(v));
    if (q.o) r = r.order('data->' + q.o[0], { ascending: q.o[1] !== 'desc', nullsFirst: false });
    r = r.limit(q.l || 1000);
    return ok(await r);
  }
  async function refetchQ(q) {
    const v0 = vers.get(q.parent);
    try { const rows = await fetchQ(q); if (vers.get(q.parent) !== v0) return refetchQ(q); q.map = new Map(rows.map(x => [x.path, x.data])); q.full = !!q.l && rows.length >= q.l; q.net = true; emitQ(q); saveSoon(); }
    catch (e) { q.err && q.err(e); again(e, () => colL.has(q) && refetchQ(q)); }
  }
  // connexion coupée au démarrage : on réessaie tout seul
  const again = (e, f) => { if (fail(e).code === 'unavailable' || e?.code === 'unavailable') setTimeout(f, 5000); };
  async function refetchDoc(path) {
    const v0 = vers.get(path);
    try { const d = await fetchDoc(path); if (vers.get(path) !== v0) return; const ls = docL.get(path); if (ls) ls.forEach(l => { l.data = d; l.net = true; l.next(snap(path, d)); }); saveSoon(); } catch (e) { console.warn(e); again(e, () => docL.has(path) && refetchDoc(path)); }
  }
  function refetchAll() { for (const p of docL.keys()) refetchDoc(p); for (const q of colL) refetchQ(q); }
  let lastHide = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { lastHide = Date.now(); saveAll(); return; }
    if (Date.now() - lastHide > 15000) refetchAll(); // retour sur l'appli : on rafraîchit
  });
  window.addEventListener('online', () => refetchAll());

  /* ---------- interface « base de données » ---------- */
  async function codeLookup(code) {
    const r = ok(await sb.rpc('find_code', { p_code: code }));
    if (!r) return qsnap([]);
    return qsnap([['tribes/' + r.id, { name: r.name, code: String(code).toUpperCase(), banned: r.banned ? { [uid]: true } : {}, _join: r }]]);
  }
  function docRef(path) {
    return {
      id: path.split('/').pop(), path,
      collection: p => colRef(path + '/' + p),
      async get() { return snap(path, await fetchDoc(path)); },
      async set(d) { const was = cached(path)?.tribes || [], r = ok(await sb.rpc('doc_set', { p_path: path, p_data: clone(d) })); applyLocal(path, r);
        // cercle quitté : sa copie s'efface du téléphone
        if (/\/prefs$/.test(path) && d.tribes) was.filter(t => !d.tribes.some(x => x.id === t.id)).forEach(t => KV.drop(uid + '|tribes/' + t.id)); },
      async update(d) {
        const p = clone(d), list = pend.get(path) || []; list.push(p); pend.set(path, list);
        const done = () => { const i = list.indexOf(p); if (i >= 0) list.splice(i, 1); if (!list.length && pend.get(path) === list) pend.delete(path); };
        const c = cached(path); if (c != null) applyLocal(path, patchJ(c, p));
        try { const r = ok(await sb.rpc('doc_update', { p_path: path, p_patch: p })); done(); applyLocal(path, withPend(path, r)); }
        catch (e) { done(); const f = await fetchDoc(path).catch(() => undefined); if (f !== undefined) applyLocal(path, withPend(path, f)); throw e; }
      },
      async delete() { ok(await sb.from('docs').delete().eq('path', path)); applyLocal(path, null); },
      onSnapshot(next, err) {
        ensureChannel();
        const l = { next, err, data: undefined, net: false };
        if (!docL.has(path)) docL.set(path, new Set());
        docL.get(path).add(l);
        const v0 = vers.get(path);
        KV.get(keyD(path)).then(d => { if (d == null || l.net || !docL.get(path)?.has(l) || vers.get(path) !== v0) return; l.data = d; next(snap(path, d, metaC)); });
        fetchDoc(path).then(d => {
          if (!docL.get(path)?.has(l)) return; if (vers.get(path) !== v0) return refetchDoc(path);
          l.data = d; l.net = true; next(snap(path, d)); saveSoon();
          if (d == null && /^tribes\/[^/]+$/.test(path)) KV.drop(keyD(path)); // plus membre : on efface la copie
        }, e => { err && err(e); again(e, () => docL.get(path)?.has(l) && refetchDoc(path)); });
        return () => { const s = docL.get(path); if (s) { s.delete(l); if (!s.size) docL.delete(path); } };
      }
    };
  }
  function colRef(parent, q0 = { w: [], o: null, l: 0 }) {
    const self = {
      path: parent,
      doc: id => docRef(parent + '/' + (id || rid())),
      async add(d) { const r = docRef(parent + '/' + rid()); await r.set(d); return r; },
      where: (f, op, v) => colRef(parent, { ...q0, w: [...q0.w, [f, op, v]] }),
      orderBy: (f, dir) => colRef(parent, { ...q0, o: [f, dir || 'asc'] }),
      limit: n => colRef(parent, { ...q0, l: n }),
      async get() {
        if (parent === 'tribes' && q0.w.length === 1 && q0.w[0][0] === 'code') return codeLookup(q0.w[0][2]);
        const rows = await fetchQ({ parent, ...q0 }); return qsnap(rows.map(x => [x.path, x.data]));
      },
      onSnapshot(next, err) {
        ensureChannel();
        const q = { parent, ...q0, map: new Map(), next, err, full: false, net: false };
        colL.add(q);
        const v0 = vers.get(parent);
        KV.get(keyQ(q)).then(rows => { if (!rows || q.net || !colL.has(q) || vers.get(parent) !== v0) return; q.map = new Map(rows); emitQ(q); });
        fetchQ(q).then(rows => { if (!colL.has(q)) return; if (vers.get(parent) !== v0) return refetchQ(q); q.map = new Map(rows.map(x => [x.path, x.data])); q.full = !!q.l && rows.length >= q.l; q.net = true; emitQ(q); saveSoon(); }, e => { err && err(e); again(e, () => colL.has(q) && refetchQ(q)); });
        return () => colL.delete(q);
      }
    };
    return self;
  }
  const db = { doc: docRef, collection: p => colRef(p) };

  /* ---------- compte ---------- */
  async function loadUid() {
    const { data } = await sb.auth.getSession();
    if (!data.session) { uid = null; return null; }
    const a = data.session.user.id, r = await sb.rpc('pap_uid'), k = ls.get('pap-uid');
    if (r.error && k && k.a === a) uid = k.u; else uid = r.error ? a : r.data;
    if (!r.error) { if (k && (k.a !== a || k.u !== uid)) await forget(); ls.set('pap-uid', { a, u: uid }); }
    authed = true; ensureChannel();
    return uid;
  }
  // déjà venu sur ce téléphone : on ouvre tout de suite, et on vérifie le compte pendant ce temps
  async function quickUid() {
    const k = ls.get('pap-uid'), s = ls.get('pap-auth');
    if (!k || !k.u || !s || !s.user || s.user.id !== k.a) return loadUid();
    uid = k.u;
    const check = async () => {
      const { data, error } = await sb.auth.getSession();
      if (!data.session) { if (error || ls.get('pap-auth')) return setTimeout(check, 5000); await forget(); return location.reload(); }
      const r = await sb.rpc('pap_uid');
      if (r.error) { authed = true; ensureChannel(); return; }
      if (r.data !== k.u) { await forget(); return location.reload(); }
      authed = true; ensureChannel();
    };
    check().catch(e => console.warn(e));
    return uid;
  }
  async function ensureAuth() {
    if (uid) return uid;
    const { data } = await sb.auth.getSession();
    if (!data.session) {
      const r = await sb.auth.signInAnonymously();
      if (r.error) throw /rate limit/i.test(r.error.message) ? { code: 'rate_limited' } : fail(r.error);
    }
    return loadUid();
  }
  sb.auth.onAuthStateChange((ev, session) => {
    if (session?.access_token) sb.realtime.setAuth(session.access_token);
  });
  const user = { id: async () => uid, can: async () => true };

  /* ---------- enregistrements et photos (privés : liens temporaires réservés aux membres) ---------- */
  const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/aac': 'aac', 'audio/wav': 'wav' };
  const URLS = new Map(), WAIT = new Set(); let urlT = 0;
  const TTL = 6 * 24 * 3600; // 6 jours
  async function signBatch(ids) {
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90), r = await sb.storage.from('media').createSignedUrls(part, TTL);
      if (r.error) throw fail(r.error);
      for (const x of r.data || []) if (x.signedUrl && !x.error) URLS.set(x.path, { u: x.signedUrl, t: Date.now() });
    }
  }
  const fresh = id => { const x = URLS.get(id); return x && Date.now() - x.t < (TTL - 3600) * 1000 ? x.u : ''; };
  function mediaUrl(id) {
    if (!id) return ''; const u = fresh(id); if (u) return u;
    if (!uid) return '';
    WAIT.add(id); clearTimeout(urlT);
    urlT = setTimeout(async () => {
      const ids = [...WAIT]; WAIT.clear();
      try { await signBatch(ids); } catch (e) { console.warn(e); return; }
      if (ids.some(fresh)) window.dispatchEvent(new Event('pap-media'));
    }, 30);
    return '';
  }
  async function mediaUrlAsync(id) { const u = fresh(id); if (u) return u; await signBatch([id]); return fresh(id); }
  const assets = {
    async upload(blob, o = {}) {
      const tid = Solo.tribe && Solo.tribe(); if (!tid) throw { code: 'invalid_argument' };
      const type = (o.type || blob.type || 'application/octet-stream').split(';')[0];
      const name = tid + '/' + rid() + '.' + (EXT[type] || 'bin');
      const r = await sb.storage.from('media').upload(name, blob, { contentType: type, cacheControl: '31536000', upsert: false });
      if (r.error) throw fail(r.error);
      // on affiche tout de suite le fichier qu'on vient d'envoyer, sans le retélécharger
      try { URLS.set(name, { u: URL.createObjectURL(blob), t: Date.now() }); } catch (e) {}
      return { id: name, url: fresh(name) };
    },
    async delete(id) { if (!id || String(id).startsWith('demo:')) return {}; const r = await sb.storage.from('media').remove([id]); if (r.error) throw fail(r.error); return {}; },
    async list() { const tid = Solo.tribe && Solo.tribe(); if (!tid) return { usage: null }; const r = await sb.rpc('tribe_usage', { p_tid: tid }); return { usage: r.error || r.data == null ? null : { bytes: +r.data } }; }
  };

  /* ---------- téléchargements ---------- */
  const downloads = {
    async save({ filename, data }) {
      const blob = data instanceof Blob ? data : new Blob([data], { type: /\.ics$/.test(filename) ? 'text/calendar' : /\.json$/.test(filename) ? 'application/json' : 'text/plain' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
      return {};
    }
  };

  /* ---------- fonctions du compte ---------- */
  const Solo = window.Pap = {
    ready: !!(CFG.url && CFG.key), sb, mediaUrl, mediaUrlAsync, ensureAuth, tribe: null,
    get uid() { return uid; },
    async findCode(code) { await ensureAuth(); return ok(await sb.rpc('find_code', { p_code: code })); },
    async codeFree(code) { return ok(await sb.rpc('code_free', { p_code: code })); },
    async join(code, pseudo, color, team) {
      await ensureAuth();
      return ok(await sb.rpc('join_tribe', { p_code: code, p_pseudo: pseudo, p_color: color, p_team: team || 'parents' }));
    },
    /* les appareils d'un enfant (téléphone, tablette…) */
    async linkCreate(tid, kid) { await ensureAuth(); return ok(await sb.rpc('link_create', { p_tid: tid, p_kid: kid })); },
    async kidDevices(tid, kid) { await ensureAuth(); return ok(await sb.rpc('kid_devices', { p_tid: tid, p_kid: kid })) || []; },
    async kidUnlink(tid, kid, dev) { await ensureAuth(); return ok(await sb.rpc('kid_unlink', { p_tid: tid, p_kid: kid, p_dev: dev })); },
    async linkUse(code, label) {
      await ensureAuth();
      const r = ok(await sb.rpc('link_use', { p_code: code, p_label: label || null }));
      await forget(); await loadUid(); URLS.clear(); refetchAll();
      return r;
    },
    async account() { const { data } = await sb.auth.getUser(); const u = data && data.user; return u ? { email: u.email || '', anonymous: !!u.is_anonymous } : null; },
    async saveAccount(email, password) {
      const r = await sb.auth.updateUser({ email, password });
      if (r.error) throw { code: /already|registered|exists/i.test(r.error.message) ? 'email_taken' : /password/i.test(r.error.message) ? 'weak_password' : /email/i.test(r.error.message) ? 'bad_email' : 'unknown', message: r.error.message };
      return true;
    },
    async login(email, password) {
      const r = await sb.auth.signInWithPassword({ email, password });
      if (r.error) throw { code: /invalid/i.test(r.error.message) ? 'bad_login' : 'unknown', message: r.error.message };
      await loadUid(); return uid;
    },
    async logout() { try { await Solo.push.disable(); } catch (e) {} await sb.auth.signOut(); uid = null; authed = false; await forget(); URLS.clear(); if (channel) { sb.removeChannel(channel); channel = null; } },
    async deleteMe() { try { await Solo.push.disable(); } catch (e) {} ok(await sb.rpc('delete_me')); await Solo.logout(); },
    /* notifications sur le téléphone */
    push: {
      get supported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && (location.protocol === 'https:' || location.hostname === 'localhost'); },
      get permission() { return 'Notification' in window ? Notification.permission : 'denied'; },
      async reg() { const r = await navigator.serviceWorker.getRegistration().catch(() => null); return r || Promise.race([navigator.serviceWorker.ready, new Promise(res => setTimeout(() => res(null), 5000))]); },
      async current() { try { const r = await this.reg(); return r ? await r.pushManager.getSubscription() : null; } catch (e) { return null; } },
      async key() {
        let k = ok(await sb.rpc('push_key'));
        if (!k) { const r = await fetch(CFG.url + '/functions/v1/push', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CFG.key }, body: '{"op":"key"}' }); k = (await r.json()).key; }
        if (!k) throw { code: 'unavailable', message: 'push_key' };
        const b = atob(k.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - k.length % 4) % 4));
        return Uint8Array.from(b, c => c.charCodeAt(0));
      },
      async enable(prefs) {
        await ensureAuth();
        if (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') throw { code: 'denied' };
        const r = await this.reg(); if (!r) throw { code: 'unavailable', message: 'sw' };
        let s = await r.pushManager.getSubscription();
        if (!s) s = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: await this.key() });
        const j = s.toJSON();
        const row = { endpoint: j.endpoint, sub: { endpoint: j.endpoint, keys: j.keys }, member_id: uid };
        if (prefs) row.prefs = prefs;
        ok(await sb.from('push_subs').upsert(row, { onConflict: 'endpoint' }));
        return true;
      },
      async prefs() {
        const s = await this.current(); if (!s) return null;
        const r = await sb.from('push_subs').select('prefs').eq('endpoint', s.endpoint).maybeSingle();
        return r.data ? r.data.prefs : null;
      },
      async setPrefs(prefs) { const s = await this.current(); if (!s) return; ok(await sb.from('push_subs').update({ prefs }).eq('endpoint', s.endpoint)); },
      async disable() {
        const s = await this.current(); if (!s) return;
        await sb.from('push_subs').delete().eq('endpoint', s.endpoint);
        await s.unsubscribe().catch(() => {});
      }
    }
  };

  /* ---------- interface utilisée par l'appli ---------- */
  window.claude = {
    async use(name) {
      if (name === 'db') { await quickUid().catch(() => null); return db; }
      if (name === 'user') return user;
      if (name === 'assets') return assets;
      if (name === 'downloads') return downloads;
      throw { code: 'unavailable' };
    }
  };
})();
