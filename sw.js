// Minimale service worker: nodig zodat Android de site als app kan installeren.
// Alles komt gewoon live van internet (geen offline-kopie), zodat de kaart altijd actueel is.
// Uitzondering: "Delen → Volg Johnny" (foto's van Johnny) wordt opgevangen en doorgegeven aan /stuur/.
var BAK = 'vj-gedeeld';
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'POST' || !/\/stuur\/ontvang$/.test(url.pathname)) return;
  e.respondWith((async function () {
    var basis = new URL('stuur/', self.registration.scope).href;
    try {
      var fd = await e.request.formData();
      var bestanden = fd.getAll('bestanden').filter(function (f) { return f && f.size; });
      var tekst = String(fd.get('text') || fd.get('title') || '').trim();
      if (/^https?:\/\/\S+$/.test(tekst)) tekst = '';
      var bak = await caches.open(BAK);
      var oud = await bak.keys();
      await Promise.all(oud.map(function (k) { return bak.delete(k); }));
      var lijst = [];
      for (var i = 0; i < bestanden.length; i++) {
        var f = bestanden[i], sleutel = new URL('gedeeld/' + i, basis).href;
        await bak.put(sleutel, new Response(f, { headers: { 'Content-Type': f.type || 'application/octet-stream' } }));
        lijst.push({ sleutel: sleutel, naam: f.name || ('foto-' + (i + 1) + '.jpg'), type: f.type || '' });
      }
      await bak.put(new URL('gedeeld/lijst', basis).href,
        new Response(JSON.stringify({ lijst: lijst, tekst: tekst }), { headers: { 'Content-Type': 'application/json' } }));
    } catch (err) {}
    return Response.redirect(new URL('?gedeeld=1', basis).href, 303);
  })());
});

// ---- Seintje als Johnny vertrekt (zie js/meldingen.js en worker/volgjohnny-push.js)
// De melding komt zonder inhoud binnen; de tekst halen we op bij de worker.
var WORKER = 'https://volgjohnny-push.johnnyuitterhoeve.workers.dev';
self.addEventListener('push', function (e) {
  e.waitUntil(self.registration.pushManager.getSubscription()
    .then(function (sub) {                         // eigen bericht van dit toestel (proef, of alleen voor Johnny)
      return fetch(WORKER + '/laatste' + (sub ? '?sub=' + encodeURIComponent(sub.endpoint) : ''), { cache: 'no-store' });
    })
    .then(function (a) { return a.json(); })
    .catch(function () { return { titel: 'Johnny is vertrokken 🚴', tekst: 'Tik om hem live te volgen.', url: '/' }; })
    .then(function (m) {
      return self.registration.showNotification(m.titel || 'Volg Johnny', {
        body: m.tekst || '', icon: 'icoon-192.png', badge: 'icoon-192.png', tag: 'volgjohnny', renotify: true,
        data: { url: m.url || '/' }
      });
    }));
});
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var doel = new URL((e.notification.data && e.notification.data.url) || '/', self.registration.scope).href;
  if (doel.indexOf(self.registration.scope) !== 0) {              // bijv. WhatsApp: gewoon openen
    e.waitUntil(self.clients.openWindow(doel));
    return;
  }
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (vensters) {
    for (var i = 0; i < vensters.length; i++) {
      if (vensters[i].url.indexOf(self.registration.scope) === 0 && 'focus' in vensters[i]) { vensters[i].navigate(doel); return vensters[i].focus(); }
    }
    return self.clients.openWindow(doel);
  }));
});
