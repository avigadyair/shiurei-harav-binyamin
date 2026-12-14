// שומר את מעטפת האתר כדי שייפתח מהר וגם בלי רשת; את רשימת השיעורים והקבצים לא שומר.
const C = 'shell-v6';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'logo-256.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x)))));
  self.clients.claim();
});
// רשת קודם, עם הגבלת זמן: ברשת איטית מאוד נפתח מהעותק השמור אחרי 6 שניות
const timeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const net = fetch(e.request).then(r => {
    // שומרים רק תשובות תקינות, כדי שדף שגיאה לא יחליף את האתר השמור
    if (r.ok && r.type === 'basic') { const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); }
    return r;
  });
  const cached = () => caches.match(e.request, { ignoreSearch: true }).then(r => r || (e.request.mode === 'navigate' ? caches.match('index.html') : undefined));
  e.respondWith(timeout(net, 6000)
    .then(r => r.ok ? r : cached().then(c => c || r))
    .catch(() => cached().then(c => c || net)));
});
