// The BEFORE tree's service worker (server/index.js, BEFORE), served as
// /before/sw.js and so scoped to /before/. A page of the older tree loads
// everything by absolute path (/display/..., /assets/...); every such request
// a page under /before/ makes is sent to the older tree's copy instead. The
// dev server's own endpoints (/api/...) stay as they are.
/* global self */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/before/') || url.pathname.startsWith('/api/')) return;
  url.pathname = '/before' + url.pathname;
  e.respondWith(fetch(new Request(url, e.request)));
});
