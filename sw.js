// Minimale service worker: nodig zodat Android de site als app kan installeren.
// Alles komt gewoon live van internet (geen offline-kopie), zodat de kaart altijd actueel is.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function () {});
