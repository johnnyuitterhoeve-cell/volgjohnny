/* Volg Johnny — één gearchiveerde rit (archief/ritten/<id>.json) */
(function () {
  var el = function (id) { return document.getElementById(id); };
  var id = new URLSearchParams(location.search).get('id') || '';

  var kaart = L.map('kaart', { zoomControl: false }).setView([51.5, 3.85], 10);
  if (window.VJTweeVingers) VJTweeVingers(kaart);
  L.control.zoom({ position: 'topright' }).addTo(kaart);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(kaart);

  function ritTitel(r) {                       // eigen titel, anders de herkende route (vast rondje, geplande route), anders null
    if (r.titel) return r.titel;
    var g = (r.routes || []).slice().sort(function (a, b) { return (b.pct || 0) - (a.pct || 0); })[0];
    return g && g.titel ? g.titel + (g.dag ? ' (dag ' + g.dag + ')' : '') : null;
  }
  var datumFmt = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });
  var tijdFmt = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', hourCycle: 'h23', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
  function tijd(sec) {
    var u = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
    return u + ':' + (m < 10 ? '0' : '') + m;
  }
  function komma(x) { return x.toFixed(1).replace('.', ','); }

  /* ---------- pauzes (≥ 5 min), gevonden door het archief-script ---------- */
  function toonPauzes(pauzes) {
    var KOPJE = '<span class="kopje kopje--klein" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9z"/><path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16"/><path d="M8 3.5c0 1 1 1.4 1 2.5M11.5 3.5c0 1 1 1.4 1 2.5"/></svg></span>';
    var uur = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', hourCycle: 'h23', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
    pauzes.forEach(function (p) {
      if (p.lat == null || VJPrivacy.binnen([p.lat, p.lng])) return;
      var tekst = (p.koffie ? 'Koffie' : 'Pauze') + (p.plaats ? (p.koffie ? ' in ' : ' bij ') + p.plaats : '') +
        ' · ' + uur.format(new Date(p.van)) + ', ' + p.min + ' min';
      L.marker([p.lat, p.lng], {
        icon: L.divIcon({ className: '', html: KOPJE, iconSize: [30, 30], iconAnchor: [15, 15] }),
        title: tekst, keyboard: false
      }).bindTooltip(tekst, { direction: 'top', offset: [0, -14] }).addTo(kaart);
    });
    if (!pauzes.length) return;
    var totaal = pauzes.reduce(function (n, p) { return n + p.min; }, 0);
    el('ondertitel').appendChild(document.createTextNode(' ' + (pauzes.length === 1 ? '1 pauze' : pauzes.length + ' pauzes') +
      ', samen ' + (totaal >= 60 ? Math.floor(totaal / 60) + ' uur ' + (totaal % 60) + ' min' : totaal + ' min') + '.'));
  }

  /* ---------- hoogteprofiel (gemaakt door het archief-script, punten: lat, lng, km, hoogte, nieuw stuk) ---------- */
  function toonProfiel(pr) {
    var pts = pr.punten, W = 1000, H = 100;
    var min = pr.laagste, max = pr.hoogste;
    if (max - min < 30) { var mid = (max + min) / 2; min = mid - 15; max = mid + 15; }
    var lengte = pts[pts.length - 1][2] || 1;
    var x = function (p) { return (p[2] / lengte * W).toFixed(1); };
    var y = function (p) { return (H - 8 - (p[3] - min) / (max - min) * 76).toFixed(1); };
    var d = '', begin = 0;
    for (var i = 0; i <= pts.length; i++) {             // elk stuk (onderbroken door privacyzone/pauze) apart
      if (i === pts.length || (i > begin && pts[i][4])) {
        var stuk = pts.slice(begin, i);
        d += 'M' + x(stuk[0]) + ',' + H + stuk.map(function (p) { return ' L' + x(p) + ',' + y(p); }).join('') +
             ' L' + x(stuk[stuk.length - 1]) + ',' + H + ' Z ';
        begin = i;
      }
    }
    el('rp-vlak').setAttribute('d', d);
    el('rp-hoog').textContent = Math.round(max) + ' m';
    el('rp-laag').textContent = Math.round(min) + ' m';
    el('rp-lengte').textContent = komma(lengte) + ' km';
    el('rp-sam').textContent = pr.op + ' m klimmen · hoogste punt ' + pr.hoogste + ' m';
    el('ritprofiel').hidden = false;

    var vak = el('rp'), lijn = el('rp-lijn'), info = el('rp-info');
    var stip = L.circleMarker([0, 0], { radius: 7, color: '#fff', weight: 3, fillColor: '#123B46', fillOpacity: 1 });
    function toon(evt) {
      var r = vak.getBoundingClientRect();
      var cx = ((evt.touches ? evt.touches[0].clientX : evt.clientX) - r.left) / r.width;
      if (cx < 0 || cx > 1) return verberg();
      var km = cx * lengte, best = pts[0];
      pts.forEach(function (p) { if (Math.abs(p[2] - km) < Math.abs(best[2] - km)) best = p; });
      lijn.style.left = (best[2] / lengte * 100) + '%'; lijn.hidden = false;
      info.textContent = 'km ' + komma(best[2]) + ' · ' + best[3] + ' m';
      info.style.left = Math.min(Math.max(best[2] / lengte * 100, 8), 92) + '%'; info.hidden = false;
      stip.setLatLng([best[0], best[1]]).addTo(kaart);
    }
    function verberg() { lijn.hidden = true; info.hidden = true; if (kaart.hasLayer(stip)) kaart.removeLayer(stip); }
    vak.addEventListener('mousemove', toon);
    vak.addEventListener('touchmove', toon, { passive: true });
    vak.addEventListener('touchstart', toon, { passive: true });
    vak.addEventListener('mouseleave', verberg);
    vak.addEventListener('touchend', function () { setTimeout(verberg, 1500); });
  }

  // Verslag(en): één per dag die de rit raakt. Johnny ziet per dag een knop om te schrijven/aan te passen.
  function toonVerslagen(r) {
    var vak = document.createElement('div');
    vak.className = 'verslagen';
    el('kop-tekst').parentNode.appendChild(vak);
    var deel = el('kop-tekst').parentNode.querySelector('.bewerk--deel');   // "Delen op Instagram" onderaan
    if (deel) el('kop-tekst').parentNode.appendChild(deel);
    var dagen = VJVerslag.dagenVan(r.start, r.eind);
    var lang = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Amsterdam' });
    var auto = /[?&]verslag=1/.test(location.search);
    VJVerslag.laad().then(function (alle) {
      function teken() {
        vak.innerHTML = '';
        dagen.forEach(function (d, i) {
          var v = alle[d];
          var label = dagen.length > 1 ? 'Dag ' + (i + 1) + ' · ' + lang.format(new Date(d + 'T12:00:00')) : '';
          if (v) vak.appendChild(VJVerslag.blok(v, label, { url: 'https://volgjohnny.nl/rit.html?id=' + encodeURIComponent(r.id) + '#' + VJVerslag.anker(d),
            titel: ritTitel(r) || 'Rit van ' + lang.format(new Date(d + 'T12:00:00')) }, d));
          VJVerslag.knop(vak, {
            sleutel: d, verslag: v, knopLabel: dagen.length > 1 ? 'dag ' + (i + 1) : '',
            titel: (ritTitel(r) || 'Rit') + ' · ' + lang.format(new Date(d + 'T12:00:00')),
            pagina: 'rit.html?id=' + encodeURIComponent(r.id) + '#' + VJVerslag.anker(d)
          }, function (nieuw) { if (nieuw) alle[d] = nieuw; else delete alle[d]; teken(); });
        });
      }
      teken(); VJVerslag.naarAnker();
      if (auto && window.VJBewerk && VJBewerk.actief()) {          // vanuit het camera-menu: meteen het schrijfvak (vandaag, anders de laatste dag)
        var d = dagen.indexOf(VJVerslag.dag(Date.now())) >= 0 ? VJVerslag.dag(Date.now()) : dagen[dagen.length - 1];
        VJVerslag.schrijf({ sleutel: d, verslag: alle[d], titel: (ritTitel(r) || 'Rit') + ' · ' + lang.format(new Date(d + 'T12:00:00')),
          pagina: 'rit.html?id=' + encodeURIComponent(r.id) + '#' + VJVerslag.anker(d) }, function (nieuw) { if (nieuw) alle[d] = nieuw; else delete alle[d]; teken(); });
      }
    });
  }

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
      var Datum = datum.charAt(0).toUpperCase() + datum.slice(1);
      var delen = (r.sessies || []).length;
      function toonTitel() {                                  // eigen titel (aan te passen op Johnny's telefoon) of de datum
        el('kop-tekst').textContent = ritTitel(r) || Datum;
        document.title = (ritTitel(r) || 'Rit van ' + datum) + ' — Volg Johnny';
        el('ondertitel').firstChild.textContent = (ritTitel(r) ? Datum + ', vertrokken om ' : 'Vertrokken om ') + tijdFmt.format(start) +
          (delen > 1 ? ', gereden in ' + delen + ' delen' : '') + '.';
      }
      el('ondertitel').textContent = ' ';
      toonTitel();
      if (window.VJBewerk) VJBewerk.titelKnop(el('kop-tekst').parentNode, r, toonTitel);
      if (window.VJDeel) VJDeel.knop(el('kop-tekst').parentNode, r);         // plaatje voor Instagram (alleen Johnny)
      if (r.reis) {                                           // deel van een reis over meerdere dagen
        var reis = document.createElement('a');
        reis.href = 'route.html?reis=' + encodeURIComponent(r.reis);
        reis.textContent = 'Bekijk de reis' + (r.reisTitel ? ': ' + r.reisTitel : '');
        el('ondertitel').appendChild(document.createTextNode(' '));
        el('ondertitel').appendChild(reis);
      }
      if (r.club) {                                           // gereden met de club (TCA-knop stond aan)
        var tca = document.createElement('span');
        tca.className = 'rit__label rit__label--tca';
        tca.textContent = 'Met TCA';
        el('ondertitel').appendChild(document.createTextNode(' '));
        el('ondertitel').appendChild(tca);
      }
      (r.routes || []).forEach(function (g) {             // geplande route(s) die met deze rit gereden zijn
        var link = document.createElement('a');
        link.href = 'route.html?r=' + encodeURIComponent(g.naam);
        link.textContent = g.titel + (g.dag ? ' dag ' + g.dag : '') + ' (' + g.pct + '%)';
        link.className = 'gereden-label';
        el('ondertitel').appendChild(document.createTextNode(' '));
        el('ondertitel').appendChild(link);
      });

      if (window.VJVerslag) toonVerslagen(r);

      el('afstand').textContent = komma(r.afstand / 1000);
      el('rijtijd').textContent = tijd(r.rijtijd);
      if (r.soort === 'lopen') {                      // hardlopen (via Strava)
        el('rijtijd').closest('div').querySelector('dt').textContent = 'Looptijd';
        document.documentElement.classList.add('is-loop');
      }
      el('gemiddeld').textContent = r.rijtijd > 0 ? komma((r.afstand / 1000) / (r.rijtijd / 3600)) : '–';
      el('max').textContent = r.max ? Math.round(r.max) : '–';
      el('voet').textContent = 'Totale duur inclusief pauzes: ' + tijd(r.duur) + '.';

      var groep = L.featureGroup().addTo(kaart);
      (r.sessies || Object.keys(r.segmenten)).forEach(function (s) {
        var pts = VJPrivacy.stukken(r.segmenten[s]);   // zonder het stuk rond huis
        if (!pts.length) return;
        L.polyline(pts, { color: '#FFFFFF', weight: 9, opacity: .9 }).addTo(groep);
        L.polyline(pts, { color: r.club ? '#2f27d3' : '#F0561D', weight: 5 }).addTo(groep);
      });
      if (groep.getLayers().length) kaart.fitBounds(groep.getBounds(), { padding: [36, 36] });
      if (r.profiel && r.profiel.punten && r.profiel.punten.length > 1) toonProfiel(r.profiel);
      VJFotoboek.maak(kaart, el('fotovak')).laad(r.sessies || Object.keys(r.segmenten), r.start, r.eind);
      toonPauzes(r.pauzes || []);
    })
    .catch(function () { fout('Kies een rit uit het overzicht.'); });
})();
