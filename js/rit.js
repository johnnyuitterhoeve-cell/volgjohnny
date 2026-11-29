/* Volg Johnny — één gearchiveerde rit (archief/ritten/<id>.json) */
(function () {
  var el = function (id) { return document.getElementById(id); };
  var id = new URLSearchParams(location.search).get('id') || '';

  var kaart = L.map('kaart', { zoomControl: false }).setView([51.5, 3.85], 10);
  L.control.zoom({ position: 'topright' }).addTo(kaart);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(kaart);

  var datumFmt = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });
  var tijdFmt = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
  function tijd(sec) {
    var u = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
    return u + ':' + (m < 10 ? '0' : '') + m;
  }
  function komma(x) { return x.toFixed(1).replace('.', ','); }

  function fout(tekst) {
    el('kop-tekst').textContent = 'Deze rit bestaat niet.';
    el('ondertitel').textContent = tekst;
  }

  if (!/^[\w-]+$/.test(id)) { fout('Kies een rit uit het overzicht.'); return; }

  VJPrivacy.klaar.then(function () { return fetch('archief/ritten/' + id + '.json', { cache: 'no-store' }); })
    .then(function (a) { if (!a.ok) throw new Error(a.status); return a.json(); })
    .then(function (r) {
      var start = new Date(r.start);
      var datum = datumFmt.format(start);
      el('kop-tekst').textContent = datum.charAt(0).toUpperCase() + datum.slice(1);
      document.title = 'Rit van ' + datum + ' — Volg Johnny';
      var delen = (r.sessies || []).length;
      el('ondertitel').textContent = 'Vertrokken om ' + tijdFmt.format(start) +
        (delen > 1 ? ', gereden in ' + delen + ' delen' : '') + '.';

      el('afstand').textContent = komma(r.afstand / 1000);
      el('rijtijd').textContent = tijd(r.rijtijd);
      el('gemiddeld').textContent = r.rijtijd > 0 ? komma((r.afstand / 1000) / (r.rijtijd / 3600)) : '–';
      el('max').textContent = r.max ? Math.round(r.max) : '–';
      el('voet').textContent = 'Totale duur inclusief pauzes: ' + tijd(r.duur) + '.';

      var groep = L.featureGroup().addTo(kaart);
      (r.sessies || Object.keys(r.segmenten)).forEach(function (s) {
        var pts = VJPrivacy.stukken(r.segmenten[s]);   // zonder het stuk rond huis
        if (!pts.length) return;
        L.polyline(pts, { color: '#FFFFFF', weight: 9, opacity: .9 }).addTo(groep);
        L.polyline(pts, { color: '#F0561D', weight: 5 }).addTo(groep);
      });
      if (groep.getLayers().length) kaart.fitBounds(groep.getBounds(), { padding: [36, 36] });
    })
    .catch(function () { fout('Kies een rit uit het overzicht.'); });
})();
