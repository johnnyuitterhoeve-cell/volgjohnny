/* Volg Johnny — onderweg: welke geplande route rijdt Johnny, en hoe staat de wind?
 *
 * live.js roept VJOnderweg.bij(punten, nu, ritId) aan bij elke update en VJOnderweg.wis() als er geen rit is.
 *
 * Route herkennen (zie de notities in Projecten/Volg-Johnny):
 *  - Kandidaten: routes van de laatste 30 dagen, reizen (meerdere dagen) tot ze gereden zijn, en vaste
 *    routes (map Vast) op hun dag. Gereden routes en voorbeelden doen niet mee.
 *  - Elk stukje rit (±80 m) wordt vergeleken met elke kandidaat: binnen 300 m van de route, en vooruit
 *    langs de route, telt als 'op de route'.
 *  - Een route verschijnt pas als je er minstens 3 km op hebt gereden. Passen er meer even goed (zelfde
 *    wegen), dan voorlopig de nieuwste; wisselen zodra je bij een splitsing een andere kant op gaat.
 *  - Afwijken (koffie, omleiding) laat de route staan; pas na meer dan 10 km naast de route valt hij af.
 *  - routes/actief.json (knoppen op /stuur/ of tekstjes: "rijd clubrondje", "dag 3", "geen route") geldt
 *    alleen op de dag zelf. Een vastgezette route is een voorkeur: hij verschijnt meteen zodra je erop
 *    rijdt (zonder 3 km), maar rijd je iets anders, dan kiest de site gewoon uit je andere routes.
 */
(function () {
  var BINNEN = 300;          // m: zo dicht bij de route telt als 'op de route'
  var STAP = 80;             // m: ritpunten zo ver uit elkaar vergelijken
  var MIN_OP = 3000;         // m op de route voordat hij verschijnt
  var GELIJK = 500;          // m verschil in 'op de route' = even goed
  var KWIJT = 10000;         // m naast de route voordat hij afvalt
  var DAGEN = 30;            // losse routes doen zo lang mee
  var GEPLAND = '#1F66B8';

  var kaart = window.VJKaart;
  var el = function (id) { return document.getElementById(id); };
  var vandaag = function () { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(new Date()); };
  var weekdag = function () { return ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'].indexOf(new Intl.DateTimeFormat('nl-NL', { weekday: 'short', timeZone: 'Europe/Amsterdam' }).format(new Date()).slice(0, 2)); };
  var komma = function (x, n) { return x.toFixed(n == null ? 1 : n).replace('.', ','); };
  var duizend = function (x) { return Math.round(x).toLocaleString('nl-NL'); };
  var uurFmt = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', hourCycle: 'h23', minute: '2-digit', timeZone: 'Europe/Amsterdam' });

  kaart.createPane('gepland');
  kaart.getPane('gepland').style.zIndex = 390;           // onder het oranje gereden spoor
  var blauwRand = L.polyline([], { pane: 'gepland', color: '#fff', weight: 9, opacity: .8, interactive: false });
  var blauw = L.polyline([], { pane: 'gepland', color: GEPLAND, weight: 5, opacity: .75, interactive: false });
  // "Wanneer komt hij hier langs?": een brede onzichtbare lijn over de route om op te tikken (ook op een telefoon)
  var tikLijn = L.polyline([], { pane: 'gepland', color: '#000', weight: 30, opacity: 0, interactive: true, bubblingMouseEvents: false });
  var etaPopup = L.popup({ className: 'eta', closeButton: true, autoPan: true, offset: [0, -4] });
  var etaPlek = null;                                    // laatst aangetikte plek: het open wolkje rekent mee
  tikLijn.on('click', function (e) { etaPlek = e.latlng; toonEta(etaPlek); });
  etaPopup.on && etaPopup.on('remove', function () { etaPlek = null; });
  document.addEventListener('vjclub', function (e) { blauw.setStyle({ color: e.detail ? '#8C9BB0' : GEPLAND }); });   // met TCA is live al blauw: route grijs

  /* ---------------------------------------------------------------- kandidaten laden */
  var kandidaten = [], geladenOm = 0, actief = null, laden = null;
  var routeCache = {};

  function haal(url) {
    return fetch(url, { cache: 'no-cache' }).then(function (a) { if (!a.ok) throw new Error(a.status); return a.json(); });
  }

  function dagenGeleden(datum) {
    return (Date.parse(vandaag()) - Date.parse(datum)) / 864e5;
  }

  function maakKandidaat(r, route, i) {
    var d = route.dagen[i], p = d.punten;
    var km0 = p[0][3];
    var la = [], ln = [], km = [], el = [], stijg = [0];
    var b = [90, 180, -90, -180], basis = p[0][2], op = 0;
    for (var k = 0; k < p.length; k++) {
      la.push(p[k][0]); ln.push(p[k][1]); km.push((p[k][3] - km0) * 1000); el.push(p[k][2]);
      b[0] = Math.min(b[0], p[k][0]); b[1] = Math.min(b[1], p[k][1]); b[2] = Math.max(b[2], p[k][0]); b[3] = Math.max(b[3], p[k][1]);
      if (k) {                                   // hoogtemeters met 3 m drempel tegen ruis
        if (p[k][2] > basis + 3) { op += p[k][2] - basis; basis = p[k][2]; }
        else if (p[k][2] < basis - 3) basis = p[k][2];
        stijg.push(op);
      }
    }
    var cos = Math.cos(la[0] * Math.PI / 180), m = BINNEN / 111320;
    return {
      sleutel: r.naam + '#' + i, naam: r.naam, titel: r.titel, dag: i, dagen: route.dagen.length,
      datum: r.datum || '0000', vast: !!r.vast, dagTitel: d.titel || '',
      la: la, ln: ln, km: km, el: el, stijg: stijg, lengte: km[km.length - 1], km0: km0,
      klimmen: d.klimmen || [], cos: cos,
      kader: [b[0] - m, b[1] - m / cos, b[2] + m, b[3] + m / cos]
    };
  }

  function laadKandidaten() {
    if (laden) return laden;
    laden = Promise.all([
      haal('routes/routes.json').catch(function () { return []; }),
      haal('routes/actief.json').catch(function () { return null; })
    ]).then(function (res) {
      var lijst = res[0], a = res[1];
      actief = a && a.datum === vandaag() && a.modus !== 'auto' ? a : null;
      var wd = weekdag();
      var keuze = lijst.filter(function (r) {
        if (r.voorbeeld) return false;
        if (actief && actief.modus === 'route' && r.naam === actief.route) return true;   // vastgezet: ook als hij gereden is
        if (actief && actief.modus === 'uit') return false;
        if (r.gereden) return false;
        if (r.vast) return !r.weekdagen || r.weekdagen.indexOf(wd) >= 0;
        if (r.dagen > 1) return true;                        // reis: tot hij gereden is
        return r.datum && dagenGeleden(r.datum) <= DAGEN;
      });
      return Promise.all(keuze.map(function (r) {
        var sleutel = r.naam + '@' + r.km + '@' + r.op;
        var p = routeCache[sleutel] ? Promise.resolve(routeCache[sleutel]) : haal('routes/' + r.naam + '.json');
        return p.then(function (route) {
          routeCache[sleutel] = route;
          var uit = [];
          route.dagen.forEach(function (d, i) {
            var vast = actief && actief.modus === 'route' && r.naam === actief.route;
            if (vast && actief.dag && i !== actief.dag - 1) return;
            var k = maakKandidaat(r, route, i);
            k.voorkeur = !!vast;
            uit.push(k);
          });
          return uit;
        }).catch(function () { return []; });
      }));
    }).then(function (groepen) {
      var oud = {};
      kandidaten.forEach(function (k) { oud[k.sleutel] = k.stand; });
      kandidaten = [].concat.apply([], groepen);
      kandidaten.forEach(function (k) { k.stand = oud[k.sleutel] || null; });
      geladenOm = Date.now();
      laden = null;
    }).catch(function () { laden = null; });
    return laden;
  }

  /* ---------------------------------------------------------------- vergelijken */
  var ritId = null, monsters = [], verwerkt = 0, ritAfstand = 0, gekozen = null;
  var vastLos = false;       // vastgezette route deze rit losgelaten (Johnny reed een andere route van vandaag)

  function afstand(a, b, c, d) {
    var x = (d - b) * 111320 * Math.cos((a + c) * Math.PI / 360), y = (c - a) * 111320;
    return Math.sqrt(x * x + y * y);
  }

  function bemonster(punten) {
    for (; verwerkt < punten.length; verwerkt++) {
      var p = punten[verwerkt], v = monsters[monsters.length - 1];
      if (!v) { monsters.push({ la: p[0], ln: p[1], d: 0 }); continue; }
      var s = afstand(v.la, v.ln, p[0], p[1]);
      if (s >= STAP) { ritAfstand = v.d + s; monsters.push({ la: p[0], ln: p[1], d: ritAfstand }); }
    }
  }

  function vergelijk(k) {
    var st = k.stand || (k.stand = { n: 0, km: null, op: 0, laatst: null, idx: 0 });
    var gr2 = BINNEN * BINNEN, f = 111320 * k.cos;
    for (; st.n < monsters.length; st.n++) {
      var m = monsters[st.n], best = -1;
      if (m.la >= k.kader[0] && m.la <= k.kader[2] && m.ln >= k.kader[1] && m.ln <= k.kader[3]) {
        // Eerste keer: het vroegste stuk van de route binnen 300 m (de start), daarin het dichtstbijzijnde punt.
        // Daarna: het punt met de laagste 'afstand tot de route + verschil met wat Johnny sinds de vorige keer
        // reed', en nooit meer dan 150 m terug. Zo gaat het goed bij een stuk dat twee keer in de route zit,
        // bij rondjes én bij heen-en-terug over dezelfde weg (ook vlak bij het keerpunt).
        if (st.km == null) {
          for (var i = 0; i < k.la.length; i++) {
            var y = (k.la[i] - m.la) * 111320, x = (k.ln[i] - m.ln) * f;
            if (x * x + y * y < gr2) { best = i; break; }
          }
          if (best >= 0) {
            var dmin = Infinity, b0 = best;
            for (var q = b0; q < k.la.length && k.km[q] - k.km[b0] < BINNEN * 2; q++) {
              var yy = (k.la[q] - m.la) * 111320, xx = (k.ln[q] - m.ln) * f, dd = xx * xx + yy * yy;
              if (dd < dmin) { dmin = dd; best = q; }
            }
          }
        } else {
          var verwacht = st.km + Math.max(0, m.d - (st.laatst == null ? m.d : st.laatst));
          var ondergrens = st.km - 150, bestScore = Infinity;
          for (var i2 = 0; i2 < k.la.length; i2++) {
            if (k.km[i2] < ondergrens) continue;
            var y2 = (k.la[i2] - m.la) * 111320, x2 = (k.ln[i2] - m.ln) * f, d2 = x2 * x2 + y2 * y2;
            if (d2 >= gr2) continue;
            var score = Math.sqrt(d2) + Math.abs(k.km[i2] - verwacht);
            if (score < bestScore) { bestScore = score; best = i2; }
          }
        }
      }
      if (best >= 0) {
        var j = best;                                      // al het dichtstbijzijnde punt van het gekozen stuk
        if (st.laatst != null && m.d - st.laatst <= STAP * 3) st.op += m.d - (monsters[st.n - 1] ? monsters[st.n - 1].d : m.d);
        st.km = k.km[j]; st.idx = j; st.laatst = m.d; st.naast = 0;
      } else if (st.laatst != null) {
        st.naast = m.d - st.laatst;
      }
    }
    return st;
  }

  function kies() {
    var geldig = kandidaten.filter(function (k) {
      var st = vergelijk(k);
      return st.laatst != null && st.naast <= KWIJT && (st.op >= MIN_OP || k.voorkeur);
    });
    if (!geldig.length) return null;
    // Vastgezette route ("Route vandaag") gaat voor zolang je erop zit. Zit je er meer dan 1,5 km naast terwijl je
    // wél op een andere route van vandaag rijdt (bijv. TGV kort snijdt een stuk van TGV lang af), dan laat de site
    // de vastgezette route voor de rest van deze rit los en kiest hij zelf (meeste meters op de route).
    var voorkeur = geldig.filter(function (k) { return k.voorkeur; });
    if (voorkeur.length && !vastLos) {
      var v = voorkeur.indexOf(gekozen) >= 0 ? gekozen : voorkeur[0];
      var ander = geldig.filter(function (k) { return !k.voorkeur && k.stand.naast < BINNEN && k.stand.op >= MIN_OP; });
      if (!(v.stand.naast > 1500 && ander.length)) return v;
      vastLos = true;
    }
    geldig.sort(function (a, b) { return b.stand.op - a.stand.op; });
    var top = geldig[0].stand.op;
    var gelijk = geldig.filter(function (k) { return k.stand.op >= top - GELIJK; });
    if (gekozen && gelijk.indexOf(gekozen) >= 0) return gekozen;    // niet heen en weer springen
    gelijk.sort(function (a, b) { return a.datum < b.datum ? 1 : a.datum > b.datum ? -1 : a.dag - b.dag; });
    return gelijk[0];
  }

  /* ---------------------------------------------------------------- weergave */
  function toonRoute(k, nu) {
    var vak = el('oproute');
    if (k) el('hud').setAttribute('data-route', ''); else el('hud').removeAttribute('data-route');
    if (!k) {
      vak.hidden = true;
      if (kaart.hasLayer(blauw)) { kaart.removeLayer(blauw); kaart.removeLayer(blauwRand); kaart.removeLayer(tikLijn); kaart.closePopup(etaPopup); }
      return;
    }
    if (gekozen !== k || !kaart.hasLayer(blauw)) {
      var ll = k.la.map(function (x, i) { return [x, k.ln[i]]; });
      blauwRand.setLatLngs(ll).addTo(kaart); blauw.setLatLngs(ll).addTo(kaart); tikLijn.setLatLngs(ll).addTo(kaart);
    }
    laatsteNuR = nu;
    if (etaPlek && kaart.hasLayer(etaPopup)) toonEta(etaPlek);    // open wolkje bijwerken (stilstaan = later)
    tekenProfiel(k);                                     // venster schuift mee met Johnny
    var st = k.stand, nogM = Math.max(0, k.lengte - (st.km || 0));
    var a = el('oproute-titel');
    a.textContent = k.titel + (k.dagen > 1 ? ' · dag ' + (k.dag + 1) : '');
    a.href = 'route.html?r=' + encodeURIComponent(k.naam);
    el('oproute-nog').textContent = nogM >= 100000 ? duizend(nogM / 1000) : komma(nogM / 1000);
    el('oproute-klim').textContent = duizend(Math.max(0, k.stijg[k.stijg.length - 1] - k.stijg[st.idx || 0]));
    var gem = nu && nu.ridetime > 600 ? (nu.distance / 1000) / (nu.ridetime / 3600) : 22;
    gem = Math.min(Math.max(gem, 12), 40);
    el('oproute-aankomst').textContent = nogM < 200 ? 'nu' : uurFmt.format(new Date(Date.now() + nogM / 1000 / gem * 3600e3));
    var deel = Math.min(1, Math.max(0, ((st.km || 0) - k.va) / Math.max(1, k.vb - k.va)));
    el('oproute-gereden').style.clipPath = 'inset(0 ' + (100 - deel * 100).toFixed(2) + '% 0 0)';
    var stip = el('oproute-stip');
    stip.style.left = (deel * 100) + '%';
    var h = k.el[st.idx || 0];
    stip.style.bottom = (8 + (h - k.min) / Math.max(1, k.max - k.min) * 76) + '%';
    var regel = '';
    if (st.naast > BINNEN * 2) regel = 'Johnny is even van de route af (' + komma(st.naast / 1000) + ' km). De route blijft staan tot hij terug is.';
    else {
      var kmNu = (st.km || 0) / 1000 + k.km0, klim = null, bezig = false;
      for (var i = 0; i < k.klimmen.length; i++) {
        var c = k.klimmen[i];
        if (c.topKm > kmNu) { klim = c; bezig = c.startKm <= kmNu; break; }
      }
      if (klim) {
        var naam = klim.top && klim.top.naam ? klim.top.naam : 'een klim';
        regel = bezig
          ? 'Nu aan het klimmen: ' + naam + ', nog ' + komma(klim.topKm - kmNu) + ' km tot de top (gemiddeld ' + komma(klim.gem) + '%).'
          : 'Volgende klim: ' + naam + ' over ' + komma(klim.startKm - kmNu) + ' km (' + komma(klim.lengte) + ' km aan ' + komma(klim.gem) + '%).';
      }
    }
    el('oproute-regel').textContent = regel;
    el('oproute-regel').hidden = !regel;
    vak.hidden = false;
  }

  // Profiel in de balk: ingezoomd op wat er komt (5 km terug, 30 km vooruit), op een klim alleen die klim
  // (gekleurd naar helling); tik = hele etappe. Etappes tot 35 km altijd heel.
  var heleEtappe = false, laatsteNuR = null;
  var KLEUR = ['#9DBF7E', '#F2B84B', '#F0561D', '#A8320E'];   // < 3, 3-6, 6-9, >= 9 %
  function bepaalVenster(k) {
    var cur = k.stand && k.stand.km || 0, L = k.lengte;
    if (heleEtappe || L <= 35000) return { a: 0, b: L, soort: 'heel' };
    var kmNu = cur / 1000 + k.km0;
    for (var i = 0; i < k.klimmen.length; i++) {
      var c = k.klimmen[i];
      if (c.startKm <= kmNu && kmNu < c.topKm) {
        return { a: Math.max(0, (c.startKm - k.km0) * 1000 - 300), b: Math.min(L, (c.topKm - k.km0) * 1000 + 300), soort: 'klim', klim: c };
      }
    }
    var a = Math.max(0, cur - 5000), b = Math.min(L, a + 35000);
    return { a: Math.max(0, b - 35000), b: b, soort: 'vooruit' };
  }
  function tekenProfiel(k) {
    var v = bepaalVenster(k), a = v.a, b = Math.max(v.b, v.a + 1);
    var idx = [];
    for (var i = 0; i < k.el.length; i++) {
      if (k.km[i] >= a && k.km[i] <= b) { if (!idx.length && i > 0) idx.push(i - 1); idx.push(i); }
      else if (k.km[i] > b) { idx.push(i); break; }
    }
    if (idx.length < 2) idx = [0, k.el.length - 1];
    var min = Infinity, max = -Infinity;
    idx.forEach(function (i) { if (k.el[i] < min) min = k.el[i]; if (k.el[i] > max) max = k.el[i]; });
    var span = v.soort === 'klim' ? 30 : 40;
    if (max - min < span) { var mid = (max + min) / 2; min = mid - span / 2; max = mid + span / 2; }
    k.min = min; k.max = max; k.va = a; k.vb = b;
    var W = 1000, H = 100;
    var X = function (m) { return Math.min(W, Math.max(0, (m - a) / (b - a) * W)); };
    var Y = function (h) { return H - 8 - (h - min) / (max - min) * 76; };
    var stap = Math.max(1, Math.floor(idx.length / 400)), d = 'M' + X(k.km[idx[0]]).toFixed(1) + ',' + H;
    for (var j = 0; j < idx.length; j += stap) d += ' L' + X(k.km[idx[j]]).toFixed(1) + ',' + Y(k.el[idx[j]]).toFixed(1);
    var laatste = idx[idx.length - 1];
    d += ' L' + X(k.km[laatste]).toFixed(1) + ',' + Y(k.el[laatste]).toFixed(1) + ' L' + X(k.km[laatste]).toFixed(1) + ',' + H + ' Z';
    el('oproute-vlak').setAttribute('d', d);
    el('oproute-vlak-gereden').setAttribute('d', d);
    // op een klim: vlakjes van ±250 m in de kleur van de helling
    var g = '';
    if (v.soort === 'klim') {
      var begin = idx[0];
      for (var q = 1; q < idx.length; q++) {
        var i0 = begin, i1 = idx[q];
        if (k.km[i1] - k.km[i0] < 250 && q < idx.length - 1) continue;
        var pct = (k.el[i1] - k.el[i0]) / Math.max(1, k.km[i1] - k.km[i0]) * 100;
        var kl = KLEUR[pct < 3 ? 0 : pct < 6 ? 1 : pct < 9 ? 2 : 3];
        g += '<path d="M' + X(k.km[i0]).toFixed(1) + ',' + H + ' L' + X(k.km[i0]).toFixed(1) + ',' + Y(k.el[i0]).toFixed(1) +
          ' L' + X(k.km[i1]).toFixed(1) + ',' + Y(k.el[i1]).toFixed(1) + ' L' + X(k.km[i1]).toFixed(1) + ',' + H + ' Z" fill="' + kl + '"/>';
        begin = i1;
      }
    }
    el('oproute-hellingen').innerHTML = g;
    el('oproute').querySelector('.miniprofiel').dataset.soort = v.soort;
    var label = v.soort === 'heel' ? (k.lengte > 35000 ? 'Hele etappe · tik om in te zoomen' : 'Hele etappe')
      : v.soort === 'klim' ? (v.klim.top && v.klim.top.naam ? v.klim.top.naam : 'Klim') + ' · nog ' +
        komma(Math.max(0, v.klim.topKm - ((k.stand.km || 0) / 1000 + k.km0))) + ' km · gem. ' + komma(v.klim.gem) + '%'
      : 'Komende ' + Math.round((b - Math.max(a, k.stand.km || 0)) / 1000) + ' km · tik voor de hele etappe';
    el('oproute-venster').textContent = label;
    el('oproute-hoog').textContent = duizend(max) + ' m';
    el('oproute-laag').textContent = duizend(min) + ' m';
    el('oproute-lengte').textContent = komma(k.lengte / 1000, k.lengte >= 100000 ? 0 : 1) + ' km';
  }

  el('oproute').querySelector('.miniprofiel').addEventListener('click', function () {
    heleEtappe = !heleEtappe;
    if (gekozen) toonRoute(gekozen, laatsteNuR);
  });

  /* ---------------------------------------------------------------- wind */
  var wind = null, windOm = 0, windPlek = null, windBezig = false;
  var RICHTING = ['noorden', 'noordoosten', 'oosten', 'zuidoosten', 'zuiden', 'zuidwesten', 'westen', 'noordwesten'];
  var BFT = [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118];
  function beaufort(kmu) { var b = 0; while (b < BFT.length && kmu >= BFT[b]) b++; return b; }

  function haalWind(la, ln) {
    if (windBezig) return;
    windBezig = true;
    fetch('https://api.open-meteo.com/v1/forecast?latitude=' + la.toFixed(3) + '&longitude=' + ln.toFixed(3) +
      '&current=temperature_2m,weather_code,is_day,wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=kmh&timezone=Europe%2FAmsterdam')
      .then(function (a) { return a.json(); })
      .then(function (j) { if (j && j.current) { wind = j.current; windOm = Date.now(); windPlek = [la, ln]; } })
      .catch(function () {})
      .then(function () { windBezig = false; toonWind(); });
  }

  var koers = null, snelheid = 0;
  // Weericoontjes (WMO-weercode van Open-Meteo)
  var ZON = '<circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/>';
  var MAAN = '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>';
  var WOLK = '<path d="M7 18h10.5a4 4 0 0 0 .4-8 6 6 0 0 0-11.6 1.6A3.3 3.3 0 0 0 7 18z"/>';
  var WOLKJE = '<circle cx="8" cy="8" r="3.2"/><path d="M8 2.5v1.2M2.5 8h1.2M4.1 4.1l.9.9M11.9 4.1l-.9.9"/><path d="M9 20h9a3.5 3.5 0 0 0 .3-7 5 5 0 0 0-9.6 1.2A2.9 2.9 0 0 0 9 20z"/>';
  var REGEN = '<path d="M7 14h10.5a4 4 0 0 0 .4-8 6 6 0 0 0-11.6 1.6A3.3 3.3 0 0 0 7 14z"/><path d="M8 17l-1 3M12 17l-1 3M16 17l-1 3"/>';
  var SNEEUW = '<path d="M7 14h10.5a4 4 0 0 0 .4-8 6 6 0 0 0-11.6 1.6A3.3 3.3 0 0 0 7 14z"/><path d="M8 18.5h.01M12 20h.01M16 18.5h.01M10 21.5h.01M14 21.5h.01"/>';
  var ONWEER = '<path d="M7 14h10.5a4 4 0 0 0 .4-8 6 6 0 0 0-11.6 1.6A3.3 3.3 0 0 0 7 14z"/><path d="M13 14l-2.5 4h3L11 22"/>';
  var MIST = '<path d="M4 9h16M3 13h18M5 17h14"/>';
  function weer(code, dag) {
    if (code <= 1) return [dag ? ZON : MAAN, code === 0 ? 'Zonnig' : 'Licht bewolkt'];
    if (code === 2) return [WOLKJE, 'Half bewolkt'];
    if (code === 3) return [WOLK, 'Bewolkt'];
    if (code === 45 || code === 48) return [MIST, 'Mist'];
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return [SNEEUW, 'Sneeuw'];
    if (code >= 95) return [ONWEER, 'Onweer'];
    if (code >= 51) return [REGEN, code <= 57 ? 'Motregen' : 'Regen'];
    return [WOLK, 'Bewolkt'];
  }

  function toonWind() {
    var vak = el('wind');
    if (!wind || !ritId) { vak.hidden = true; return; }
    var w = weer(wind.weather_code == null ? 3 : wind.weather_code, wind.is_day !== 0);
    el('weer-icoon').innerHTML = w[0];
    el('weer-icoon').setAttribute('aria-label', w[1]);
    el('weer-temp').textContent = Math.round(wind.temperature_2m) + '°';
    var van = wind.wind_direction_10m, bft = beaufort(wind.wind_speed_10m);
    var rijdt = koers != null && snelheid > 5;
    var soort = '', pijl = '';
    if (bft > 0 && rijdt) {
      var verschil = Math.abs(((van - koers) % 360 + 540) % 360 - 180);   // 0 = wind recht van voren
      soort = verschil < 50 ? 'tegen' : verschil > 130 ? 'mee' : 'zij';
      pijl = soort === 'tegen' ? '←' : soort === 'mee' ? '→' : '↕';
    }
    el('wind-tekst').textContent = bft === 0 ? 'Windstil' : 'Wind' + (soort ? ' ' + soort : '');
    el('wind-pijl').textContent = pijl;
    el('wind-pijl').hidden = !pijl;
    el('wind-soort').textContent = bft || '';
    el('wind-soort').hidden = !bft || !pijl;          // stil: geen richting, dan ook geen los getal (dat zegt niets)
    el('wind-rij').dataset.soort = soort;
    vak.title = w[1] + ', windkracht ' + bft + ' uit het ' + RICHTING[Math.round(van / 45) % 8];
    vak.hidden = false;
  }

  function bepaalKoers(punten) {
    var n = punten.length;
    if (n < 2) { koers = null; return; }
    var b = punten[n - 1], a = null, weg = 0;
    for (var i = n - 2; i >= 0; i--) {                   // ±300 m terug kijken
      weg = afstand(punten[i][0], punten[i][1], b[0], b[1]);
      if (weg > 300) { a = punten[i]; break; }
    }
    if (!a) { koers = null; return; }
    var y = Math.sin((b[1] - a[1]) * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180);
    var x = Math.cos(a[0] * Math.PI / 180) * Math.sin(b[0] * Math.PI / 180) -
            Math.sin(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.cos((b[1] - a[1]) * Math.PI / 180);
    koers = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  /* ---------------------------------------------------------------- wanneer komt hij hier langs? */
  // Rekent met Johnny's gemiddelde snelheid tot nu toe (12–40 km/u) plus een uur per 1000 hoogtemeters die nog
  // komen; pauzes tellen niet mee. Alleen binnen de route van vandaag (bij een reis: de etappe van vandaag).
  function toonEta(ll) {
    var k = gekozen, nu = laatsteNuR;
    if (!k || !k.stand || k.stand.km == null) return;
    var f = 111320 * k.cos, beste = -1, bd = Infinity;
    for (var i = 0; i < k.la.length; i++) {
      var dx = (k.ln[i] - ll.lng) * f, dy = (k.la[i] - ll.lat) * 111320, d = dx * dx + dy * dy;
      if (d < bd) { bd = d; beste = i; }
    }
    if (beste < 0) return;
    var plek = [k.la[beste], k.ln[beste]], st = k.stand, tekst;
    var nog = k.km[beste] - st.km;
    if (nog < -150) tekst = '<strong>Hier is Johnny al langs geweest.</strong>';
    else if (nog < 300) tekst = '<strong>Johnny is hier nu ongeveer.</strong>';
    else {
      var gem = nu && nu.ridetime > 600 ? (nu.distance / 1000) / (nu.ridetime / 3600) : 22;
      gem = Math.min(Math.max(gem, 12), 40);
      var klim = Math.max(0, k.stijg[beste] - k.stijg[st.idx || 0]);
      var uren = nog / 1000 / gem + klim / 1000;
      var om = new Date(Date.now() + uren * 3600e3);
      var morgen = om.toDateString() !== new Date().toDateString();
      tekst = '<strong>Rond ' + uurFmt.format(om) + (morgen ? ' (morgen)' : '') + '</strong><br>' +
        'Nog ' + komma(nog / 1000) + ' km' + (klim >= 20 ? ' en ' + duizend(klim) + ' m klimmen' : '') + ', met ' +
        komma(gem) + ' km/u.<br><small>Ongeveer: zonder pauzes, en het weer en de wind tellen niet mee.</small>';
    }
    etaPopup.setContent(tekst);
    if (!kaart.hasLayer(etaPopup)) etaPopup.setLatLng(plek).openOn(kaart); else etaPopup.setLatLng(plek);
  }

  /* ---------------------------------------------------------------- koppeling met live.js */
  var bezigMet = false;
  window.VJOnderweg = {
    keuze: function () {                       // voor 'Dag 3 zit erop'
      return gekozen ? { titel: gekozen.titel, dag: gekozen.dag + 1, dagen: gekozen.dagen, naam: gekozen.naam } : null;
    },
    bij: function (punten, nu, id) {
      if (!id || !punten || !punten.length) return;
      if (id !== ritId || punten.length < verwerkt) {          // nieuwe rit: opnieuw beginnen
        ritId = id; monsters = []; verwerkt = 0; ritAfstand = 0; gekozen = null; vastLos = false;
        kandidaten.forEach(function (k) { k.stand = null; });
      }
      bemonster(punten);
      snelheid = nu && nu.speed > 0 && nu.speed < 150 ? nu.speed : 0;   // 6553,5 = Bryton 'geen meting'
      bepaalKoers(punten);
      var p = punten[punten.length - 1];
      if (!windPlek || Date.now() - windOm > 10 * 60e3 || afstand(windPlek[0], windPlek[1], p[0], p[1]) > 5000) haalWind(p[0], p[1]);
      else toonWind();
      if (bezigMet) return;
      bezigMet = true;
      var klaar = Date.now() - geladenOm > 5 * 60e3 ? laadKandidaten() : Promise.resolve();
      klaar.then(function () {
        var k = kies();
        toonRoute(k, nu);
        gekozen = k;
      }).catch(function () {}).then(function () { bezigMet = false; });
    },
    wis: function () {
      ritId = null; monsters = []; verwerkt = 0; gekozen = null; vastLos = false;
      kandidaten.forEach(function (k) { k.stand = null; });
      toonRoute(null); el('wind').hidden = true;
    }
  };
})();
