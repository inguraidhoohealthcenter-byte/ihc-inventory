// Service worker for the IHC app.
//  - Lets phones install the app full-screen.
//  - Read offline: the app's own files and the last copy of each screen's data (GET requests)
//    are kept on this device. Online, everything is always fetched live first; the saved copy
//    is used only when there is no connection (or the connection is too slow to answer).
//  - Nothing is ever saved offline: changes (POST / PUT / DELETE) need a connection.
//  - Signing out deletes the saved data from the device (see clearOfflineData in app.js).
const SHELL = 'ihc-shell-v38';
const DATA = 'ihc-data-v1';
const SHELL_FILES = ['/', '/index.html', '/app.js', '/styles.css', '/icons.js', '/xlsx.js', '/roster-export.js', '/plan-export.js', '/sf-voucher.js',
  '/manifest.webmanifest', '/fonts/inter-latin-var.woff2', '/fonts/faruma-pv.woff2', '/img/ihc-logo.png', '/img/logos.jpg', '/img/emblem.jpg',
  '/pv.js', '/anniv.js', '/pv-template.js', '/favicon.ico', '/apple-touch-icon.png', '/img/app-icon-192.png'];
// Query values that only pick a date or week: if the exact screen was never saved,
// the most recent saved copy of the same screen is shown instead (it shows its own dates).
const DATE_PARAMS = ['week', 'date', 'from', 'to'];
const API_TIMEOUT = 8000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== DATA).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('message', (e) => {
  if (e.data === 'clear-data') e.waitUntil(caches.delete(DATA));
});

const json = (status, body, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...extra } });
const sameScreen = (url) => { const u = new URL(url); const p = [...u.searchParams].filter(([k]) => !DATE_PARAMS.includes(k)).sort(); return u.pathname + '?' + new URLSearchParams(p); };

async function savedCopy(req) {
  const cache = await caches.open(DATA);
  const exact = await cache.match(req, { ignoreVary: true });
  if (exact) return exact;
  const want = sameScreen(req.url);
  let best = null, bestAt = '';
  for (const k of await cache.keys()) {
    if (sameScreen(k.url) !== want) continue;
    const r = await cache.match(k, { ignoreVary: true });
    const at = r && r.headers.get('x-ihc-saved-at') || '';
    if (r && at > bestAt) { best = r; bestAt = at; }
  }
  return best;
}

async function apiGet(req) {
  const live = fetch(req).then(async (res) => {
    if (res.ok) {
      const body = await res.clone().arrayBuffer();
      const h = new Headers(res.headers); h.set('x-ihc-saved-at', new Date().toISOString()); h.delete('cache-control');
      caches.open(DATA).then((c) => c.put(req, new Response(body, { status: 200, headers: h }))).catch(() => {});
    }
    return res;
  });
  // Slow island connection: after a while, show the saved copy if there is one (marked as saved data)
  const slow = new Promise((resolve) => setTimeout(() => resolve('slow'), API_TIMEOUT));
  try {
    const first = await Promise.race([live, slow]);
    if (first !== 'slow') return first;
    const saved = await savedCopy(req);
    return saved || await live;
  } catch {
    const saved = await savedCopy(req);
    return saved || json(503, { error: 'No internet connection, and this screen has not been saved on this device yet.', offline: true });
  }
}

async function shellFile(req) {
  try {
    const res = await fetch(req);
    if (res.ok && req.method === 'GET') { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(req, copy)).catch(() => {}); }
    return res;
  } catch {
    const cache = await caches.open(SHELL);
    const hit = await cache.match(req, { ignoreSearch: true }) || (req.mode === 'navigate' ? await cache.match('/index.html') || await cache.match('/') : null);
    if (hit) return hit;
    if (req.mode === 'navigate') return new Response('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>IHC</title><body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#F5F7FA;color:#0F172A;text-align:center"><div><h2>No internet connection</h2><p style="color:#64748B">Open the app once while online so it can be used offline.</p><button onclick="location.reload()" style="padding:12px 20px;border:0;border-radius:10px;background:#0D9488;color:#fff;font-size:16px">Try again</button></div>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
    return Response.error();
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) {
    if (req.method === 'GET' && url.pathname !== '/api/setup') { e.respondWith(apiGet(req)); return; }
    if (req.method === 'GET') return; // sign-in screen info: never saved
    // Changes always need a connection
    e.respondWith(fetch(req).catch(() => json(503, { error: 'No internet connection — nothing was saved. Try again when you are back online.', offline: true })));
    return;
  }
  if (req.method === 'GET') e.respondWith(shellFile(req));
});
