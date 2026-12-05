/* Volg Johnny — geplande route met interactief hoogteprofiel en klimmen (routes/<naam>.json) */
(function () {
  var el = function (id) { return document.getElementById(id); };
  var zoek = new URLSearchParams(location.search);
  var reis = zoek.get('reis');                     // gereden reis (reizen/<naam>.json), oranje
  var naam = reis || zoek.get('r') || 'voorbeeld';
  var KLEUR = ['#9DBF7E', '#F2B84B', '#F0561D', '#A8320E'];
  function kleur(pct) { return pct < 3 ? KLEUR[0] : pct < 6 ? KLEUR[1] : pct < 9 ? KLEUR[2] : KLEUR[3]; }
  function komma(x, d) { return x.toFixed(d == null ? 1 : d).replace('.', ','); }
  function duizend(x) { return Math.round(x).toLocaleString('nl-NL'); }

  var kaart = L.map('kaart', { zoomControl: false }).setView([45.1, 6.3], 9);
  if (window.VJTweeVingers) VJTweeVingers(kaart);
  L.control.zoom({ position: 'topright' }).addTo(kaart);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(kaart);

  var GEPLAND = reis ? '#F0561D' : '#1F66B8';   // geplande routes blauw; gereden (reizen, live) oranje
  var cursor = L.circleMarker([0, 0], { radius: 7, color: '#fff', weight: 3, fillColor: '#123B46', fillOpacity: 1 });
  var route, gekozen = -1;  // -1 = hele trip
  var lagen = [], topLagen = [];
  var fotos = [], fotoLagen = [];   // foto's onderweg (fotos/<naam>.json)
  var hier = null;          // voorbeeld: "Johnny is hier"

  /* ---------- gegevens per selectie ---------- */
  function selectie() {
    var dagen = gekozen < 0 ? route.dagen : [route.dagen[gekozen]];
    var pts = [], klimmen = [];
    dagen.forEach(function (d) {
      var dagNr = route.dagen.indexOf(d);
      d.klimmen.forEach(function (k) { klimmen.push({ k: k, dag: dagNr, punten: d.punten }); });
      pts = pts.concat(d.punten);
    });
    return { dagen: dagen, pts: pts, klimmen: klimmen, km0: pts[0][3], km1: pts[pts.length - 1][3] };
  }

  /* ---------- kaart ---------- */
  function tekenKaart(s) {
    lagen.forEach(function (l) { kaart.removeLayer(l); }); lagen = [];
    topLagen.forEach(function (l) { kaart.removeLayer(l); }); topLagen = [];
    route.dagen.forEach(function (d, i) {
      var actief = gekozen < 0 || gekozen === i;
      var ll = d.punten.map(function (p) { return [p[0], p[1]]; });
      lagen.push(L.polyline(ll, { color: '#FFFFFF', weight: actief ? 9 : 5, opacity: actief ? .9 : .5 }).addTo(kaart));
      var lijn = L.polyline(ll, { color: GEPLAND, weight: actief ? 5 : 3, opacity: actief ? 1 : .35 }).addTo(kaart);
      lijn.on('mousemove', function (e) { toonPunt(dichtstbij(e.latlng), true); });
      lagen.push(lijn);
      if (i > 0 && !route.slaapplekken_verborgen) {   // bij reizen geen dagmarkers: die verraden de slaapplek
        lagen.push(L.marker(ll[0], { icon: L.divIcon({ className: '', html: '<div class="dagpunt">' + (i + 1) + '</div>', iconSize: [26, 26], iconAnchor: [13, 13] }), title: 'Start dag ' + (i + 1) }).addTo(kaart));
      }
    });
    s.klimmen.forEach(function (c) {
      var t = c.punten[c.k.tot];
      var label = c.k.top ? c.k.top.naam : 'Klim';
      topLagen.push(L.marker([t[0], t[1]], {
        icon: L.divIcon({ className: '', html: '<div class="toppunt" title="' + label + '">▲</div>', iconSize: [20, 20], iconAnchor: [10, 14] }),
        title: label
      }).on('click', function () { kiesKlim(c); }).addTo(kaart));
    });
    var b = L.latLngBounds(s.pts.map(function (p) { return [p[0], p[1]]; }));
    kaart.fitBounds(b, { padding: [30, 30] });
  }

  function dichtstbij(latlng) {
    var s = pz, best = 0, bd = Infinity;
    for (var i = 0; i < s.pts.length; i++) {
      var d = Math.pow(s.pts[i][0] - latlng.lat, 2) + Math.pow((s.pts[i][1] - latlng.lng) * .7, 2);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  /* ---------- profiel ---------- */
  var svg = el('profiel-svg'), NS = 'http://www.w3.org/2000/svg';
  var huidig, pz, maat;   // huidig = gekozen dag(en), pz = wat het profiel toont (kan ingezoomd zijn)
  function maak(tag, attr, ouder) {
    var e = document.createElementNS(NS, tag);
    for (var k in attr) e.setAttribute(k, attr[k]);
    (ouder || svg).appendChild(e); return e;
  }

  function tekenProfiel(s) {
    var B = svg.clientWidth || 800, H = svg.clientHeight || 240;
    var m = { l: 44, r: 12, t: 34, b: 26 };
    var hmin = Math.min.apply(null, s.pts.map(function (p) { return p[2]; }));
    var hmax = Math.max.apply(null, s.pts.map(function (p) { return p[2]; }));
    var stapH = hmax - hmin > 1500 ? 500 : hmax - hmin > 600 ? 250 : 100;
    var y0 = Math.floor(hmin / stapH) * stapH, y1 = Math.ceil((hmax + stapH * .35) / stapH) * stapH;
    var x = function (km) { return m.l + (km - s.km0) / (s.km1 - s.km0) * (B - m.l - m.r); };
    var y = function (h) { return H - m.b - (h - y0) / (y1 - y0) * (H - m.t - m.b); };
    maat = { x: x, y: y, B: B, H: H, m: m };
    svg.setAttribute('viewBox', '0 0 ' + B + ' ' + H);
    svg.innerHTML = '';

    // rasterlijnen
    for (var h = y0; h <= y1; h += stapH) {
      maak('line', { x1: m.l, x2: B - m.r, y1: y(h), y2: y(h), class: 'raster' });
      maak('text', { x: m.l - 6, y: y(h) + 4, class: 'as', 'text-anchor': 'end' }).textContent = duizend(h);
    }
    var bereik = s.km1 - s.km0, basis = s.basis != null ? s.basis : s.km0;
    var kmStap = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(function (st) { return st * (B - m.l - m.r) / bereik >= 58; }) || 1000;   // labels niet over elkaar
    for (var k = basis + Math.ceil((s.km0 - basis) / kmStap) * kmStap; k <= s.km1; k += kmStap) {
      maak('text', { x: x(k), y: H - 6, class: 'as', 'text-anchor': 'middle' }).textContent = Math.round(k - basis) + ' km';
    }
    // dagovergangen
    var dagRand = -Infinity;
    if (gekozen < 0) route.dagen.slice(1).forEach(function (d, i) {
      if (d.punten[0][3] < s.km0 || d.punten[0][3] > s.km1) return;
      var kx = x(d.punten[0][3]);
      maak('line', { x1: kx, x2: kx, y1: m.t - 10, y2: H - m.b, class: 'daglijn' });
      // label alleen als er ruimte is: 'Dag 12', of alleen '12' bij veel dagen
      var ruimte = (B - m.l - m.r) / route.dagen.length;
      var elke = ruimte >= 22 ? 1 : ruimte >= 11 ? 2 : 5;      // weinig ruimte: alleen elke 2e of 5e dag een nummer
      if ((i + 2) % elke !== 0 && elke !== 1) return;
      var dl = maak('text', { x: kx + 3, y: m.t - 14, class: 'daglabel' });
      dl.textContent = (ruimte >= 62 ? 'Dag ' : '') + (i + 2);
      var db = null; try { db = dl.getBBox(); } catch (e) {}
      var rechts = kx + 3 + (db && db.width ? db.width : 14);
      if (kx + 3 < dagRand + 6 || rechts > B - 44) { dl.remove(); return; }    // botst met het vorige nummer, of onder de knop "groot"
      dagRand = rechts;
    });

    // vlakken per stukje van ±400 m, gekleurd naar helling
    var p = s.pts, i = 0, onder = H - m.b;
    while (i < p.length - 1) {
      var j = i + 1;
      while (j < p.length - 1 && p[j][3] - p[i][3] < 0.4 && p[j + 1][3] >= p[j][3]) j++;
      var dkm = p[j][3] - p[i][3];
      var pct = dkm > 0 ? (p[j][2] - p[i][2]) / (dkm * 10) : 0;
      var d = 'M' + x(p[i][3]) + ' ' + onder;
      for (var n = i; n <= j; n++) d += 'L' + x(p[n][3]).toFixed(1) + ' ' + y(p[n][2]).toFixed(1);
      d += 'L' + x(p[j][3]) + ' ' + onder + 'Z';
      maak('path', { d: d, fill: kleur(pct), stroke: kleur(pct), class: 'vlak' });
      i = j;
    }
    // lijn erover
    maak('path', { d: p.map(function (q, n) { return (n ? 'L' : 'M') + x(q[3]).toFixed(1) + ' ' + y(q[2]).toFixed(1); }).join(''), class: 'profiellijn' });

    // klimlabels
    var bezet = [], maxLabels = Math.max(2, Math.floor((B - m.l - m.r) / 95));
    s.klimmen.slice().sort(function (a, b) { return b.k.stijging - a.k.stijging; }).forEach(function (c) {
      var t = c.punten[c.k.tot];
      if (t[3] < s.km0 || t[3] > s.km1) return;
      var tx = x(t[3]), ty = y(t[2]);
      maak('circle', { cx: tx, cy: ty, r: 4, class: 'topstip' });
      if (!c.k.top || c.k.stijging < 150) return;
      // staat er een foto bij de top, dan de naam een stukje hoger, boven het cameraatje
      var hoger = fotos.some(function (f) { return f.km != null && Math.abs(f.km - t[3]) < Math.max(0.8, (s.km1 - s.km0) / 120); }) ? 26 : 0;
      ty -= hoger;
      if (bezet.length >= maxLabels) return;                // smal (telefoon): alleen de grootste klimmen
      var lab = maak('text', { x: tx, y: ty - 9, class: 'toplabel', 'text-anchor': 'middle' });
      lab.textContent = c.k.top.naam;
      var bb = null; try { bb = lab.getBBox(); } catch (e) {}
      var w = bb && bb.width ? bb.width : c.k.top.naam.length * 6.4, ruim = 8;   // echte breedte, met wat lucht ertussen
      var vak = [tx - w / 2 - ruim, ty - 24, tx + w / 2 + ruim, ty - 4];
      var botst = vak[0] < m.l - 20 || vak[2] - ruim > B - m.r ||
        bezet.some(function (b) { return vak[0] < b[2] && vak[2] > b[0] && vak[1] < b[3] && vak[3] > b[1]; });
      if (botst) { lab.remove(); return; }
      bezet.push(vak);
    });
    [].slice.call(svg.querySelectorAll('.toplabel')).forEach(function (t) { svg.appendChild(t); });   // namen bovenop de stippen

    // "Johnny is hier" (voorbeeld)
    if (hier && hier.km >= s.km0 && hier.km <= s.km1) {
      var hx = x(hier.km), hy = y(hier.h);
      maak('line', { x1: hx, x2: hx, y1: hy, y2: onder, class: 'hierlijn' });
      maak('circle', { cx: hx, cy: hy, r: 7, class: 'hierstip' });
    }

    // foto's: cameraatje op de plek in het profiel
    fotos.forEach(function (f, i) {
      if (f.km == null || f.lat == null || f.km < s.km0 || f.km > s.km1) return;   // zonder GPS: geen cameraatje
      var g = maak('g', { class: 'fotopunt', transform: 'translate(' + x(f.km).toFixed(1) + ',' + (y(f.hoogte) - 18).toFixed(1) + ')',
        tabindex: 0, role: 'button', 'aria-label': 'Foto bekijken: ' + f.tekst });
      maak('line', { x1: 0, x2: 0, y1: 9, y2: 18, class: 'fotopunt__steel' }, g);
      maak('circle', { r: 10, class: 'fotopunt__rond' }, g);
      maak('path', { d: 'M-5 -2.5h2.2l1.1-1.7h3.4l1.1 1.7h2.2v6.2h-10z', class: 'fotopunt__camera' }, g);
      maak('circle', { cx: 0, cy: 0.6, r: 1.6, class: 'fotopunt__lens' }, g);
      g.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
      g.addEventListener('click', function (e) { e.stopPropagation(); openFoto(i); });
      g.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openFoto(i); } });
    });

    // cursor
    maak('line', { x1: 0, x2: 0, y1: m.t - 6, y2: onder, class: 'cursorlijn', id: 'cl', visibility: 'hidden' });
    maak('circle', { cx: 0, cy: 0, r: 6, class: 'cursorstip', id: 'cs', visibility: 'hidden' });
  }

  function hellingBij(i) {
    var p = pz.pts, a = i, b = i;
    while (a > 0 && p[i][3] - p[a][3] < 0.25) a--;
    while (b < p.length - 1 && p[b][3] - p[i][3] < 0.25) b++;
    var dkm = p[b][3] - p[a][3];
    return dkm > 0 ? (p[b][2] - p[a][2]) / (dkm * 10) : 0;
  }

  function klimBij(km) {
    for (var n = 0; n < pz.klimmen.length; n++) {
      var c = pz.klimmen[n], s0 = c.punten[c.k.van][3], s1 = c.punten[c.k.tot][3];
      if (km >= s0 && km <= s1) return c;
    }
    return null;
  }

  function toonPunt(i, vanKaart) {
    var p = pz.pts[i]; if (!p) return;
    var cx = maat.x(p[3]), cy = maat.y(p[2]);
    var cl = el('cl'), cs = el('cs');
    cl.setAttribute('x1', cx); cl.setAttribute('x2', cx); cl.setAttribute('visibility', 'visible');
    cs.setAttribute('cx', cx); cs.setAttribute('cy', cy); cs.setAttribute('visibility', 'visible');
    cursor.setLatLng([p[0], p[1]]).addTo(kaart);
    var pct = hellingBij(i), c = klimBij(p[3]);
    var dagNr = route.dagen.findIndex(function (d) { return p[3] >= d.punten[0][3] && p[3] <= d.punten[d.punten.length - 1][3]; });
    var kmDag = p[3] - route.dagen[dagNr].punten[0][3];
    var tekst = '<strong>' + (route.dagen.length > 1 ? 'Dag ' + (dagNr + 1) + ', ' : '') + 'km ' + komma(kmDag) + '</strong>' +
      '<span>' + duizend(p[2]) + ' m</span><span style="color:' + kleur(Math.abs(pct)) + '">' + (pct >= 0 ? '+' : '') + komma(pct) + '%</span>';
    if (c) {
      var rest = c.punten[c.k.tot][3] - p[3], hoger = c.punten[c.k.tot][2] - p[2];
      var kn = c.k.top ? c.k.top.naam : 'Klim';
      tekst += '<em>' + (rest < 0.1 ? 'Top van ' + kn : kn + ': nog ' + komma(rest) + ' km en ' + duizend(Math.max(0, hoger)) + ' m klimmen') + '</em>';
    }
    el('profiel-info').innerHTML = tekst;
    if (vanKaart) return;
  }

  function opProfiel(e) {
    var r = svg.getBoundingClientRect();
    var px = (e.clientX - r.left) / r.width * maat.B;
    var km = pz.km0 + (px - maat.m.l) / (maat.B - maat.m.l - maat.m.r) * (pz.km1 - pz.km0);
    var p = pz.pts, lo = 0, hi = p.length - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (p[mid][3] < km) lo = mid; else hi = mid; }
    toonPunt(Math.abs(p[lo][3] - km) < Math.abs(p[hi][3] - km) ? lo : hi);
  }
  svg.addEventListener('pointermove', opProfiel);
  svg.addEventListener('pointerdown', opProfiel);

  /* ---------- klimmenlijst ---------- */
  function tekenKlimmen(s) {
    var lijst = el('klimlijst');
    el('klim-aantal').textContent = s.klimmen.length ? '(' + s.klimmen.length + ')' : '';
    if (!s.klimmen.length) { lijst.innerHTML = '<li class="rittenlijst__leeg">Geen klimmen van betekenis op dit stuk.</li>'; return; }
    lijst.innerHTML = '';
    s.klimmen.forEach(function (c) {
      var k = c.k, t = k.top;
      var li = document.createElement('li');
      var knop = document.createElement('button');
      knop.type = 'button'; knop.className = 'rit klim';
      var kmDag = c.punten[k.van][3] - route.dagen[c.dag].punten[0][3];
      var titel = t ? (t.soort === 'plaats' ? 'Klim naar ' + t.naam : t.naam) : 'Naamloze klim';
      knop.innerHTML =
        '<span class="klim__balk" style="background:' + kleur(k.gem) + '"></span>' +
        '<span><span class="rit__datum">' + titel + '</span>' +
        '<span class="rit__meer">' + (route.dagen.length > 1 ? 'Dag ' + (c.dag + 1) + ', ' : '') + 'begint bij km ' + komma(kmDag) +
        ': ' + komma(k.lengte) + ' km aan ' + komma(k.gem) + '% gemiddeld, steilste stuk ' + komma(k.max) + '%</span></span>' +
        '<span class="rit__km">' + duizend(k.topHoogte) + '<small>m</small></span>';
      knop.addEventListener('click', function () { kiesKlim(c); });
      li.appendChild(knop); lijst.appendChild(li);
    });
  }

  function kiesKlim(c) {
    var stuk = c.punten.slice(c.k.van, c.k.tot + 1).map(function (p) { return [p[0], p[1]]; });
    kaart.fitBounds(L.latLngBounds(stuk), { padding: [40, 40] });
    // profiel inzoomen op de klim, met wat aanloop en afdaling erbij
    var a = c.punten[c.k.van][3], b = c.punten[c.k.tot][3], rand = Math.max(1, (b - a) * .25);
    var pts = huidig.pts.filter(function (p) { return p[3] >= a - rand && p[3] <= b + rand; });
    var dag = route.dagen[c.dag];
    pz = { pts: pts, klimmen: huidig.klimmen, km0: pts[0][3], km1: pts[pts.length - 1][3], basis: dag.punten[0][3] };
    tekenProfiel(pz);
    el('uitzoomen').hidden = false;
    var idx = pz.pts.indexOf(c.punten[c.k.tot]);
    if (idx >= 0) toonPunt(idx);
    el('profiel').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  // Hoogteprofiel groot: schermvullend (op Android ook liggend), nog eens tikken = terug
  var profielVak = el('profiel');
  function groot(aan) {
    profielVak.classList.toggle('profiel--groot', aan);
    document.documentElement.classList.toggle('geen-scroll', aan);
    el('vergroot').setAttribute('aria-label', aan ? 'Hoogteprofiel sluiten' : 'Hoogteprofiel groot bekijken');
    try {
      if (aan && profielVak.requestFullscreen) {
        profielVak.requestFullscreen().then(function () {
          if (screen.orientation && screen.orientation.lock) return screen.orientation.lock('landscape');
        }).catch(function () {});
      } else if (!aan && document.fullscreenElement) {
        if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock();
        document.exitFullscreen().catch(function () {});
      }
    } catch (e) {}
    setTimeout(function () { tekenProfiel(pz); }, 60);
    setTimeout(function () { tekenProfiel(pz); }, 450);   // na het draaien van het scherm
  }
  el('vergroot').addEventListener('click', function () { groot(!profielVak.classList.contains('profiel--groot')); });
  document.addEventListener('fullscreenchange', function () {
    if (!document.fullscreenElement && profielVak.classList.contains('profiel--groot')) groot(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && profielVak.classList.contains('profiel--groot')) groot(false);
  });

  el('uitzoomen').addEventListener('click', function () {
    pz = huidig; tekenProfiel(pz); el('uitzoomen').hidden = true;
    kaart.fitBounds(L.latLngBounds(huidig.pts.map(function (p) { return [p[0], p[1]]; })), { padding: [30, 30] });
    el('profiel-info').innerHTML = '<span class="hint">Beweeg over het profiel of de route om te zien waar je bent.</span>';
  });


  /* ---------- ontbrekende bergnamen in de browser opzoeken (OpenStreetMap) ---------- */
  function afstandM(a, b) {
    var t = Math.PI / 180, dLat = (b[0] - a[0]) * t, dLng = (b[1] - a[1]) * t;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a[0] * t) * Math.cos(b[0] * t) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 12742000 * Math.asin(Math.sqrt(x));
  }
  function vulNamen() {
    var zonder = [];
    route.dagen.forEach(function (d) { d.klimmen.forEach(function (k) { if (!k.top) zonder.push({ k: k, t: d.punten[k.tot] }); }); });
    if (!zonder.length) return;
    var sleutel = 'vj-namen3-' + route.naam + '-' + route.gemaakt;
    var bewaard = null;
    try { bewaard = JSON.parse(localStorage.getItem(sleutel)); } catch (e) {}
    function zet(namen) {
      zonder.forEach(function (z, i) { if (namen[i]) z.k.top = namen[i]; });
      tekenProfiel(pz); tekenKlimmen(huidig);
    }
    if (bewaard) { zet(bewaard); return; }
    var groepen = [];
    for (var g = 0; g < zonder.length; g += 10) groepen.push(zonder.slice(g, g + 10));
    var alleNamen = [];
    (function volgende(gi) {
      if (gi >= groepen.length) {
        if (alleNamen.some(Boolean)) try { localStorage.setItem(sleutel, JSON.stringify(alleNamen)); } catch (e) {}
        return;
      }
      zoekGroep(groepen[gi]).then(function (namen) {
        alleNamen = alleNamen.concat(namen);
        groepen[gi].forEach(function (z, i) { if (namen[i]) z.k.top = namen[i]; });
        tekenProfiel(pz); tekenKlimmen(huidig);
        volgende(gi + 1);
      });
    })(0);
  }
  function zoekGroep(zonder) {
    var delen = zonder.map(function (z) {
      var a = z.t[0] + ',' + z.t[1];
      return 'node(around:700,' + a + ')["mountain_pass"="yes"]["name"];node(around:700,' + a + ')["natural"~"^(peak|saddle)$"]["name"];node(around:2000,' + a + ')["place"~"^(town|village|hamlet|locality)$"]["name"];';
    }).join('');
    var servers = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
    function vraag(n) {
      if (n >= servers.length) return Promise.reject(new Error('geen server'));
      var stop = new AbortController(), klok = setTimeout(function () { stop.abort(); }, 15000);
      return fetch(servers[n], { method: 'POST', signal: stop.signal, body: 'data=' + encodeURIComponent('[out:json][timeout:25];(' + delen + ');out body;'),
        headers: { 'content-type': 'application/x-www-form-urlencoded' } })
        .then(function (a) { clearTimeout(klok); if (!a.ok) throw new Error(a.status); return a.json(); })
        .catch(function () { clearTimeout(klok); return vraag(n + 1); });
    }
    return vraag(0)
      .then(function (j) {
        var namen = zonder.map(function (z) {
          var beste = null;
          (j.elements || []).forEach(function (e) {
            var t = e.tags || {}, d = afstandM([z.t[0], z.t[1]], [e.lat, e.lon]), soort;
            if (t.mountain_pass === 'yes' || t.natural === 'saddle') { if (d > 700) return; soort = 'pas'; }
            else if (t.natural === 'peak') { if (d > 700) return; soort = 'top'; d += 200; }
            else { if (d > 2000) return; soort = 'plaats'; d += ({ town: 2000, village: 3000, hamlet: 5000, locality: 6000 })[t.place] || 6000; }
            if (!beste || d < beste.d) beste = { d: d, naam: t['name:nl'] || t.name, soort: soort, hoogte: t.ele ? Math.round(parseFloat(t.ele)) : null };
          });
          return beste ? { naam: beste.naam, soort: beste.soort, hoogte: beste.hoogte } : null;
        });
        return namen;
      })
      .catch(function () { return zonder.map(function () { return null; }); });
  }


  /* ---------- foto's onderweg ---------- */
  var dagFmt = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' });
  var uurFmt = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', hourCycle: 'h23', minute: '2-digit' });
  function fotoPlek(f) {
    // naam van de klim als de foto vlak bij een top is gemaakt
    var d = route.dagen[f.dag - 1], beste = null;
    d.klimmen.forEach(function (k) {
      var t = d.punten[k.tot];
      if (k.top && f.km != null && Math.abs(t[3] - f.km) < 0.8) beste = k.top.soort === 'plaats' ? k.top.naam : k.top.naam;
    });
    return beste;
  }
  function fotoMeta(f, metDag) {
    var t = new Date(f.tijd), delen = [];
    if (metDag) delen.push('Dag ' + f.dag);
    delen.push(uurFmt.format(t));
    var plek = fotoPlek(f); if (plek) delen.push(plek);
    if (f.hoogte != null) delen.push(duizend(f.hoogte) + ' m');
    if (f.km != null) delen.push('km ' + komma(f.km - route.dagen[f.dag - 1].punten[0][3]));
    return delen.join(' · ');
  }
  function plekRegel(f) {                              // onder de foto: klim, hoogte, km van die dag
    var delen = [], plek = fotoPlek(f);
    if (plek) delen.push(plek);
    if (f.hoogte != null) delen.push(duizend(f.hoogte) + ' m');
    if (f.km != null) delen.push('km ' + komma(f.km - route.dagen[f.dag - 1].punten[0][3]));
    return delen.join(' · ');
  }
  function tekenFotos() {
    fotoLagen.forEach(function (l) { kaart.removeLayer(l); }); fotoLagen = [];
    if (!fotos.length) { tekenDagboek(); return; }
    // kaart: kleine ronde fotootjes, zodat de route zichtbaar blijft
    fotos.forEach(function (f, i) {
      if (f.lat == null) return;
      var m = L.marker([f.lat, f.lng], {
        icon: L.divIcon({ className: '', html: '<img class="kaartfoto" src="' + f.klein + '" alt="">', iconSize: [34, 34], iconAnchor: [17, 17] }),
        title: f.tekst, zIndexOffset: 500
      }).on('click', function () { openFoto(i); }).addTo(kaart);
      fotoLagen.push(m);
    });
    tekenDagboek();
  }
  // dagboek per dag: verslag (bij een reis) en de foto's van die dag
  var verslagen = {};
  if (reis && window.VJVerslag) VJVerslag.laad().then(function (v) { verslagen = v; if (route) tekenDagboek(); });
  function tekenDagboek() {
    var boek = el('dagboek'); boek.innerHTML = '';
    if (!route) return;
    var eigen = reis && window.VJBewerk && VJBewerk.actief();
    route.dagen.forEach(function (d, di) {
      if (gekozen >= 0 && di !== gekozen) return;
      var vandaag = fotos.map(function (f, i) { return { f: f, i: i }; }).filter(function (x) { return x.f.dag === di + 1; });
      var sleutel = reis ? (d.datum || reis + '#' + (di + 1)) : null;
      var verslag = sleutel && verslagen[sleutel];
      if (!vandaag.length && !verslag && !eigen) return;
      var kop = document.createElement('h3'); kop.className = 'dagboek__dag';
      var wanneer = d.datum ? new Date(d.datum + 'T12:00:00') : vandaag.length ? new Date(vandaag[0].f.tijd) : null;
      var datum = wanneer ? dagFmt.format(wanneer) : d.titel || '';
      var eenFoto = vandaag.length === 1;                // één foto: tijd achter de datum, anders bij elke foto
      kop.innerHTML = (route.dagen.length > 1 ? 'Dag ' + (di + 1) + ' <span>' : '<span>') + datum.charAt(0).toUpperCase() + datum.slice(1) +
        (eenFoto ? '<span class="dagboek__tijd"> · ' + uurFmt.format(new Date(vandaag[0].f.tijd)) + '</span>' : '') + '</span>';
      boek.appendChild(kop);
      if (verslag) boek.appendChild(VJVerslag.blok(verslag, d.titel && wanneer ? d.titel : '',
        { url: 'https://volgjohnny.nl/route.html?reis=' + encodeURIComponent(reis) + '#' + VJVerslag.anker(sleutel), titel: (route.titel || 'Reis') + ', dag ' + (di + 1) }, sleutel));
      if (eigen) VJVerslag.knop(boek, { sleutel: sleutel, verslag: verslag, pagina: 'route.html?reis=' + encodeURIComponent(reis) + '#' + VJVerslag.anker(sleutel),
        titel: (route.titel || 'Reis') + ' · dag ' + (di + 1) }, function (nieuw) { if (nieuw) verslagen[sleutel] = nieuw; else delete verslagen[sleutel]; tekenDagboek(); });
      if (!vandaag.length) return;
      var lijst = document.createElement('ol'); lijst.className = 'dagboek';
      vandaag.forEach(function (x) {
        var li = document.createElement('li'); li.className = 'moment';
        li.innerHTML =
          '<figure class="moment__figuur"><button type="button" class="moment__foto" aria-label="Foto groot bekijken"><img src="' + x.f.bestand + '" alt="" loading="lazy" width="' + x.f.b + '" height="' + x.f.h + '"></button>' +
          '<figcaption class="moment__onder">' + plekRegel(x.f) + '</figcaption></figure>' +
          '<div class="moment__tekst">' + (eenFoto ? '' : '<p class="moment__meta">' + uurFmt.format(new Date(x.f.tijd)) + '</p>') +
          (x.f.tekst ? '<p>' + x.f.tekst.replace(/</g, '&lt;') + '</p>' : '') +
          (x.f.lat != null ? '<button type="button" class="moment__kaart">Toon op de kaart</button>' : '') + '</div>';
        li.querySelector('.moment__foto').addEventListener('click', function () { openFoto(x.i); });
        if (x.f.lat != null) li.querySelector('.moment__kaart').addEventListener('click', function () { toonFotoOpKaart(x.i); });
        lijst.appendChild(li);
      });
      boek.appendChild(lijst);
    });
    el('onderweg').hidden = !boek.children.length;
    if (window.VJVerslag) VJVerslag.naarAnker();
    el('onderweg').setAttribute('aria-label', reis ? 'Dagboek' : "Foto's onderweg");
  }
  function toonFotoOpKaart(i) {
    var f = fotos[i];
    kaart.setView([f.lat, f.lng], 13);
    var idx = -1, best = Infinity;
    pz.pts.forEach(function (p, n) { var d = Math.abs(p[3] - f.km); if (d < best) { best = d; idx = n; } });
    if (idx >= 0 && best < 1) toonPunt(idx);
    el('kaart').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* ---------- grote weergave (lichtbak) ---------- */
  var lb = el('lichtbak'), lbIndex = 0;
  function openFoto(i) {
    lbIndex = (i + fotos.length) % fotos.length;
    var f = fotos[lbIndex];
    el('lb-foto').src = f.bestand;
    el('lb-foto').alt = f.tekst;
    el('lb-meta').textContent = fotoMeta(f, route.dagen.length > 1);
    if (window.VJFotoboek) VJFotoboek.weer(f).then(function (w) {      // weer van dat uur op die plek
      if (w && fotos[lbIndex] === f) el('lb-meta').textContent = fotoMeta(f, route.dagen.length > 1) + ' · ' + w;
    });
    el('lb-tekst').textContent = f.tekst;
    if (window.VJBewerk) VJBewerk.zetIn(el('lb-tekst').parentNode, f, function () {
      el('lb-tekst').textContent = f.tekst; el('lb-foto').alt = f.tekst; tekenFotos();
    }, function () {                                   // weggehaald: meteen uit de pagina
      fotos = fotos.filter(function (x) { return x !== f; });
      lb.close(); tekenFotos();
    });
    el('lb-vorige').hidden = el('lb-volgende').hidden = fotos.length < 2;
    if (!lb.open) lb.showModal();
  }
  el('lb-sluit').addEventListener('click', function () { lb.close(); });
  el('lb-vorige').addEventListener('click', function () { openFoto(lbIndex - 1); });
  el('lb-volgende').addEventListener('click', function () { openFoto(lbIndex + 1); });
  lb.addEventListener('click', function (e) { if (e.target === lb) lb.close(); });
  lb.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowLeft') openFoto(lbIndex - 1);
    if (e.key === 'ArrowRight') openFoto(lbIndex + 1);
  });
  var veegStart = null;
  lb.addEventListener('pointerdown', function (e) { veegStart = e.clientX; });
  lb.addEventListener('pointerup', function (e) {
    if (veegStart == null) return;
    var dx = e.clientX - veegStart; veegStart = null;
    if (Math.abs(dx) > 50) openFoto(lbIndex + (dx < 0 ? 1 : -1));
  });

  function laadFotos() {
    fetch('fotos/' + encodeURIComponent(naam) + '.json', { cache: 'no-store' })
      .then(function (a) { return a.ok ? a.json() : { fotos: [] }; })
      .then(function (j) {
        fotos = (j.fotos || []).sort(function (a, b) { return a.tijd < b.tijd ? -1 : 1; });
        tekenFotos(); tekenProfiel(pz);
      })
      .catch(function () {});
  }

  /* ---------- samenstellen ---------- */
  function toon() {
    huidig = selectie();
    if (gekozen >= 0) huidig.basis = huidig.km0;
    pz = huidig; el('uitzoomen').hidden = true;
    var s = huidig;
    var km = s.km1 - s.km0;
    el('r-km').textContent = km >= 1000 ? duizend(km) : komma(km);   // 1.702 past, 1702,4 niet
    el('r-op').textContent = duizend(s.dagen.reduce(function (t, d) { return t + d.op; }, 0));
    el('r-hoog').textContent = duizend(Math.max.apply(null, s.dagen.map(function (d) { return d.hoogste; })));
    el('r-klim').textContent = s.klimmen.length;
    var af = s.dagen.reduce(function (t, d) { return t + d.af; }, 0);
    var dagTitel = gekozen < 0 && route.dagen.length > 1 ? '' : s.dagen[0].titel;
    el('r-voet').textContent = 'Dalen: ' + duizend(af) + ' m.' + (dagTitel && dagTitel !== route.titel ? ' ' + dagTitel + '.' : '');
    // datum en dagen bovenin het blok (bij een dag: die dag)
    var n = route.dagen.length, datum = '';
    if (gekozen >= 0 && n > 1) {
      if (route.start) {
        var dd = new Date(route.start + 'T12:00:00'); dd.setDate(dd.getDate() + gekozen);
        datum = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' }).format(dd);
      }
      el('r-datum-label').textContent = 'Dag ' + (gekozen + 1) + ' van ' + n;
      el('r-datum').textContent = datum || s.dagen[0].titel;
    } else {
      el('r-datum-label').textContent = route.ondertitel ? 'Datum' + (n > 1 ? ' · ' + n + ' dagen' : '') : 'Dagen';
      el('r-datum').textContent = route.ondertitel || (n > 1 ? n + ' dagen' : '');
    }
    el('r-datum-veld').hidden = !el('r-datum').textContent;
    [].forEach.call(el('dagkeuze').querySelectorAll('[data-dag]'), function (b) { b.setAttribute('aria-selected', String(+b.getAttribute('data-dag') === gekozen)); });
    var open = el('dagkeuze').querySelector('.dagkeuze__open');
    if (open) {
      open.textContent = gekozen >= 0 ? 'Dag ' + (gekozen + 1) : 'Kies een dag';
      open.setAttribute('aria-selected', String(gekozen >= 0));
    }
    tekenKaart(s); tekenProfiel(pz); tekenKlimmen(s);
    if (fotos.length) tekenFotos();
    el('profiel-info').innerHTML = '<span class="hint">Beweeg over het profiel of de route om te zien waar je bent.</span>';
  }

  fetch((reis ? 'reizen/' : 'routes/') + encodeURIComponent(naam) + '.json', { cache: 'no-store' })
    .then(function (a) { if (!a.ok) throw new Error(a.status); return a.json(); })
    .then(function (r) {
      route = r;
      el('kop-tekst').textContent = r.titel;
      document.title = r.titel + ' — Volg Johnny';
      el('ondertitel').textContent = r.voorbeeld ? 'Dit is een voorbeeldroute.' : r.reis ? (r.bezig ? 'Zo heeft Johnny het tot nu toe gereden. Elke avond komt er een dag bij.' : 'Zo heeft Johnny het gereden.') : '';
      if (r.gereden && r.gereden_op) {                    // gezet door het archief-script
        var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(r.gereden_op);
        var op = m ? new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long' }).format(new Date(+m[1], m[2] - 1, +m[3])) : '';
        var link = document.createElement('a');
        link.href = 'rit.html?id=' + encodeURIComponent(r.gereden_op);
        link.textContent = 'Gereden' + (op ? ' op ' + op : '') + (r.gereden_pct ? ' (' + r.gereden_pct + '%)' : '');
        link.className = 'gereden-label';
        el('ondertitel').appendChild(document.createTextNode(' '));
        el('ondertitel').appendChild(link);
      } else if (r.vast) {
        el('ondertitel').appendChild(document.createTextNode(' Vaste route' + (r.weekdagen && r.weekdagen.length ?
          ' op ' + r.weekdagen.map(function (d) { return ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'][d]; }).join(' en ') : '') + '.'));
      }
      var keuze = el('dagkeuze');
      var opties = r.dagen.length > 1 ? [reis ? 'Hele reis' : 'Hele trip'].concat(r.dagen.map(function (_, i) { return 'Dag ' + (i + 1); })) : [];
      var inklap = r.dagen.length > 4;                    // veel dagen: dagen achter een uitklapknop
      var lijst = keuze, open = null;
      opties.forEach(function (t, i) {
        var b = document.createElement('button');
        b.type = 'button'; b.setAttribute('role', 'tab'); b.textContent = t;
        b.setAttribute('data-dag', i - 1);
        if (i > 0 && r.dagen[i - 1].titel) b.title = r.dagen[i - 1].titel;
        b.addEventListener('click', function () {
          gekozen = i - 1;
          if (open) { lijst.hidden = true; open.setAttribute('aria-expanded', 'false'); }
          toon();
        });
        lijst.appendChild(b);
        if (i === 0 && inklap) {
          open = document.createElement('button');
          open.type = 'button'; open.className = 'dagkeuze__open';
          open.setAttribute('aria-expanded', 'false'); open.setAttribute('aria-controls', 'dagkeuze-lijst');
          keuze.appendChild(open);
          lijst = document.createElement('div');
          lijst.className = 'dagkeuze__lijst'; lijst.id = 'dagkeuze-lijst'; lijst.hidden = true;
          keuze.appendChild(lijst);
          open.addEventListener('click', function () {
            lijst.hidden = !lijst.hidden;
            open.setAttribute('aria-expanded', String(!lijst.hidden));
          });
        }
      });
      if (r.voorbeeld) {
        // Voorbeeld van live volgen: Johnny halverwege de Galibier
        var d = r.dagen[0], kl = d.klimmen.reduce(function (a, b) { return b.topHoogte > a.topHoogte ? b : a; }, d.klimmen[0]);
        if (kl) {
          var p = d.punten[Math.round(kl.van + (kl.tot - kl.van) * .62)];
          hier = { km: p[3], h: p[2] };
          L.marker([p[0], p[1]], { icon: L.divIcon({ className: '', html: '<div class="positie"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }), title: 'Johnny (voorbeeld)' })
            .bindTooltip('Johnny (voorbeeld)', { permanent: true, direction: 'right', offset: [12, 0], className: 'hier-tip' }).addTo(kaart);
        }
      }
      toon();
      vulNamen();
      laadFotos();
      var wacht;
      window.addEventListener('resize', function () { clearTimeout(wacht); wacht = setTimeout(function () { tekenProfiel(pz); }, 150); });
    })
    .catch(function () {
      el('kop-tekst').textContent = reis ? 'Deze reis bestaat (nog) niet.' : 'Deze route bestaat (nog) niet.';
      el('ondertitel').textContent = 'Een nieuwe route staat er binnen een paar minuten nadat hij is toegevoegd.';
    });
})();
