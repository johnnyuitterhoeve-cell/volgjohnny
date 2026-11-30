// Foto naar Volg Johnny — vangt "Delen → Stuur foto" op en geeft de bestanden door aan de pagina.
var BAK = 'vj-gedeeld';
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'POST' || !/\/stuur\/ontvang$/.test(url.pathname)) return;
  e.respondWith((async function () {
    var terug = new URL('./?gedeeld=1', self.registration.scope).href;
    try {
      var fd = await e.request.formData();
      var bestanden = fd.getAll('bestanden').filter(function (f) { return f && f.size; });
      var tekst = String(fd.get('text') || fd.get('title') || '').trim();
      if (/^https?:\/\/\S+$/.test(tekst)) tekst = '';          // sommige apps sturen alleen een link mee
      var bak = await caches.open(BAK);
      var oud = await bak.keys();
      await Promise.all(oud.map(function (k) { return bak.delete(k); }));
      var lijst = [];
      for (var i = 0; i < bestanden.length; i++) {
        var f = bestanden[i], sleutel = new URL('./gedeeld/' + i, self.registration.scope).href;
        await bak.put(sleutel, new Response(f, { headers: { 'Content-Type': f.type || 'application/octet-stream' } }));
        lijst.push({ sleutel: sleutel, naam: f.name || ('foto-' + (i + 1) + '.jpg'), type: f.type || '' });
      }
      await bak.put(new URL('./gedeeld/lijst', self.registration.scope).href,
        new Response(JSON.stringify({ lijst: lijst, tekst: tekst }), { headers: { 'Content-Type': 'application/json' } }));
    } catch (err) {}
    return Response.redirect(terug, 303);
  })());
});
