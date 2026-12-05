// Service worker: lets phones install the app full-screen (no browser bar).
// It does NOT store pages or data — every request goes straight to the live site,
// so stock, rosters and leave are always current. Only when the phone is offline
// does it show a short "no connection" page.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return; // everything else: normal network
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>IHC</title>' +
    '<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#F5F7FA;color:#0F172A;text-align:center">' +
    '<div><h2>No internet connection</h2><p style="color:#64748B">Check the connection and try again.</p>' +
    '<button onclick="location.reload()" style="padding:12px 20px;border:0;border-radius:10px;background:#0D9488;color:#fff;font-size:16px">Try again</button></div>',
    { headers: { 'content-type': 'text/html; charset=utf-8' } })));
});
