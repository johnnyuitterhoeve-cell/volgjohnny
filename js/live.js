/* Volg Johnny — live kaart
 *
 * Twee bronnen:
 *  1. Het Google Apps Script (project "VolgJohnny") weet welke rit er loopt
 *     (uit de Bryton-mail) en geeft de hele route. Dat vragen we elke 30 sec.
 *  2. Tussendoor halen we elke 5 sec rechtstreeks bij Bryton de nieuwste
 *     positie en de nieuwe routepunten op. Lukt dat niet (geblokkeerd), dan
 *     vragen we het script elke 10 sec.
 */
(function () {
  var SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbzcBnyV376SO_-_Hg8-GMpIrOOg2_t5mL4VVxR1YcaxaGQETP3gK6xpf7CbVyvtMF0M/exec?format=json';
  var RIT_MS = 30000;      // script: welke rit loopt er + hele route
  var LIVE_MS = 5000;      // Bryton rechtstreeks: nieuwste positie
  var RESERVE_MS = 10000;  // script, als rechtstreeks niet lukt
  var STOP_MINUTEN = 10;   // langer geen nieuwe positie = rit afgelopen (hervat hij, dan gaat het vanzelf verder)
  var ZEELAND = [51.5, 3.85];

  var el = function (id) { return document.getElementById(id); };
  var status = el('status');

  var kaart = L.map('kaart', { zoomControl: false }).setView(ZEELAND, 10);
  L.control.zoom({ position: 'topright' }).addTo(kaart);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(kaart);
  window.VJKaart = kaart;

  // Ontwerp B: de kaart vult het scherm; kop, weer en de balk met cijfers zweven erboven.
  var held = el('live'), hud = el('hud');
  function meetHud() { held.style.setProperty('--hud-h', hud.offsetHeight + 'px'); }
  if (window.ResizeObserver) new ResizeObserver(meetHud).observe(hud);
  meetHud();
  function ruimte() {                      // houd de route vrij van de zwevende panelen
    var smal = window.innerWidth <= 760;
    return { paddingTopLeft: [smal ? 24 : 60, smal ? 150 : 230], paddingBottomRight: [smal ? 24 : 60, hud.offsetHeight + (smal ? 30 : 60)], maxZoom: 15 };
  }
  el('hud-greep').addEventListener('click', function () {
    var open = !hud.hasAttribute('data-open');
    if (open) hud.setAttribute('data-open', ''); else hud.removeAttribute('data-open');
    this.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  // Telefoon: één vinger scrolt de pagina, twee vingers bewegen en zoomen de kaart (zoals Google Maps op websites)
  if (window.matchMedia && matchMedia('(pointer: coarse)').matches) {
    kaart.dragging.disable();                // Leaflet laat dan verticaal scrollen door; knijpen blijft de kaart
    var tip = el('kaart-tip'), tipKlok = null, tipStart = null;
    el('kaart').addEventListener('touchstart', function (e) {
      tipStart = e.touches.length === 1 ? e.touches[0].clientY : null;
    }, { passive: true });
    el('kaart').addEventListener('touchmove', function (e) {
      if (tipStart == null || e.touches.length !== 1 || Math.abs(e.touches[0].clientY - tipStart) < 8) return;
      tipStart = null;
      tip.classList.add('kaart-tip--zichtbaar');
      clearTimeout(tipKlok);
      tipKlok = setTimeout(function () { tip.classList.remove('kaart-tip--zichtbaar'); }, 1600);
    }, { passive: true });
  }
  var veeg = null;                          // omhoog/omlaag vegen op de balk (telefoon)
  hud.addEventListener('touchstart', function (e) { veeg = e.touches[0].clientY; }, { passive: true });
  hud.addEventListener('touchend', function (e) {
    if (veeg == null) return;
    var dy = e.changedTouches[0].clientY - veeg; veeg = null;
    if (dy < -30 && !hud.hasAttribute('data-open')) el('hud-greep').click();
    if (dy > 30 && hud.hasAttribute('data-open')) el('hud-greep').click();
  }, { passive: true });
  var fotoboek = VJFotoboek.maak(kaart, document.getElementById('fotovak'));   // foto's van de Pi                      // voor onderweg.js (geplande route en wind)
  function onderweg(wis) {
    if (!window.VJOnderweg) return;
    if (wis) VJOnderweg.wis(); else VJOnderweg.bij(punten, laatsteNu, rit && rit.id);
  }

  var schaduw = L.polyline([], { color: '#FFFFFF', weight: 9, opacity: .9 }).addTo(kaart);
  var lijn = L.polyline([], { color: '#F0561D', weight: 5, opacity: 1 }).addTo(kaart);
  var stip = L.marker(ZEELAND, {
    icon: L.divIcon({ className: '', html: '<div class="positie"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
    keyboard: false, title: 'Johnny'
  });

  var rit = null;          // { id, api } van de huidige rit
  var punten = [];         // hele route
  var laatsteNu = null;    // nieuwste positie van Bryton
  var rechtstreeks = true; // mag de browser Bryton zelf vragen?
  var eersteKeer = true;
  var bezig = false;
  var modus = '';          // 'live' | 'pauze' | 'klaar'
  var tik = 0;

  el('centreer').addEventListener('click', function () {
    if (laatsteNu && !VJPrivacy.binnen(laatsteNu.location)) kaart.setView([laatsteNu.location.lat, laatsteNu.location.lng], Math.max(kaart.getZoom(), 14));
  });

  /* ---------- weergave ---------- */
  function tijd(sec) {
    var u = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
    return u + ':' + (m < 10 ? '0' : '') + m;
  }
  function geleden(sec) {
    if (sec < 10) return 'zojuist';
    if (sec < 60) return sec + ' sec geleden';
    var min = Math.round(sec / 60);
    if (min < 60) return min + ' min geleden';
    return Math.floor(min / 60) + ' uur geleden';
  }
  function komma(x) { return x.toFixed(1).replace('.', ','); }

  var LAATST_ZOOM = 12;    // inzoomen op de laatste plek: omgeving, geen straatniveau
  var laatstMarker = L.marker(ZEELAND, {
    icon: L.divIcon({ className: '', html: '<div class="positie positie--laatst"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
    keyboard: false, title: 'Laatst gezien'
  });
  var dagFmt = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Amsterdam' });
  var uurFmt = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
  function wanneer(ms) {
    var d = new Date(ms), vandaag = new Date(), gisteren = new Date(Date.now() - 864e5);
    var dag = dagFmt.format(d);
    if (dag === dagFmt.format(vandaag)) dag = 'vandaag';
    else if (dag === dagFmt.format(gisteren)) dag = 'gisteren';
    return dag + ' om ' + uurFmt.format(d);
  }
  function toonLaatstePlek(pos, ms) {
    if (!pos || VJPrivacy.binnen(pos)) {                   // in de privacyzone: geen plek tonen
      if (kaart.hasLayer(laatstMarker)) kaart.removeLayer(laatstMarker);
      zet('rust', 'Johnny rijdt nu niet.', 'Laatst gezien ' + wanneer(ms) + '. Zijn rit staat bij Eerdere ritten.');
      return;
    }
    laatstMarker.setLatLng(pos).addTo(kaart);
    kaart.setView(pos, LAATST_ZOOM);
    zet('rust', 'Johnny rijdt nu niet.', 'Laatst gezien ' + wanneer(ms) + '. Zijn rit staat bij Eerdere ritten.');
  }
  function verbergLaatstePlek() { if (kaart.hasLayer(laatstMarker)) kaart.removeLayer(laatstMarker); }

  // Geen lopende rit: pak de laatste plek uit het archief
  function laatstePlekUitArchief() {
    fetch('archief/ritten.json', { cache: 'no-store' })
      .then(function (a) { return a.ok ? a.json() : []; })
      .then(function (ritten) {
        if (!ritten.length) return null;
        return fetch('archief/ritten/' + ritten[0].id + '.json', { cache: 'no-store' }).then(function (a) { return a.json(); });
      })
      .then(function (r) {
        if (!r || rit) return; // inmiddels toch een rit bezig
        var sessies = r.sessies || Object.keys(r.segmenten);
        var seg = r.segmenten[sessies[sessies.length - 1]] || [];
        if (seg.length) toonLaatstePlek(VJPrivacy.laatsteZichtbaar(seg), r.eind);
      })
      .catch(function () {});
  }

  function zet(staat, kop, regel) {
    status.dataset.staat = staat;
    el('live').dataset.staat = staat;
    el('status-tekst').textContent = regel;
    if (el('kop-tekst').textContent !== kop) el('kop-tekst').textContent = kop;
  }

  function toonGeenRit() {
    rit = null; punten = []; laatsteNu = null; eersteKeer = true; modus = '';
    fotoboek.laad([]);
    zet('rust', 'Johnny rijdt nu niet.', 'Zodra hij vertrekt, zie je hier live waar hij fietst.');
    ['afstand', 'rijtijd', 'snelheid', 'gemiddeld'].forEach(function (id) { el(id).textContent = '–'; });
    lijn.setLatLngs([]); schaduw.setLatLngs([]);
    if (kaart.hasLayer(stip)) kaart.removeLayer(stip);
    el('centreer').hidden = true;
    onderweg(true);
    el('bijgewerkt').textContent = 'De kaart kijkt elke 30 seconden of hij vertrokken is.';
    if (!kaart.hasLayer(laatstMarker)) laatstePlekUitArchief();
  }

  function toonStatus() {
    if (!laatsteNu) return;
    var sec = Math.max(0, Math.round((Date.now() - laatsteNu.timestamp) / 1000));
    if (sec > STOP_MINUTEN * 60) { toonKlaar(); return; }
    if (modus === 'klaar') { modus = ''; verbergLaatstePlek(); toonRoute(); if (!VJPrivacy.binnen(laatsteNu.location)) { stip.addTo(kaart); el('centreer').hidden = false; } } // rit hervat
    if (laatsteNu.state === 8) { modus = 'pauze'; zet('stil', 'Johnny pauzeert even.', 'Hij staat stil, bijgewerkt ' + geleden(sec)); }
    else { modus = 'live'; zet('live', 'Johnny is onderweg.', 'Live, bijgewerkt ' + geleden(sec)); }
  }

  // Al een tijd geen signaal: de rit is klaar en staat in het archief.
  // We blijven wel kijken: hervat hij dezelfde rit, dan gaat het vanzelf verder.
  function toonKlaar() {
    if (modus === 'klaar') return;
    modus = 'klaar';
    ['afstand', 'rijtijd', 'snelheid', 'gemiddeld'].forEach(function (id) { el(id).textContent = '–'; });
    lijn.setLatLngs([]); schaduw.setLatLngs([]);
    if (kaart.hasLayer(stip)) kaart.removeLayer(stip);
    el('centreer').hidden = true;
    onderweg(true);
    el('bijgewerkt').textContent = 'De kaart kijkt elke 30 seconden of hij weer vertrekt.';
    var plek = [laatsteNu.location.lat, laatsteNu.location.lng];
    toonLaatstePlek(VJPrivacy.binnen(plek) ? VJPrivacy.laatsteZichtbaar(punten) : plek, laatsteNu.timestamp);
    eersteKeer = true;
  }

  function toonNu(nu) {
    if (!nu || !nu.location) return;
    if (laatsteNu && nu.timestamp < laatsteNu.timestamp) return; // ouder dan wat we al hebben
    laatsteNu = nu;
    if ((Date.now() - nu.timestamp) > STOP_MINUTEN * 60000) { toonKlaar(); return; }
    if (VJPrivacy.binnen(nu.location)) {                  // in de privacyzone rond huis: geen stip
      if (kaart.hasLayer(stip)) kaart.removeLayer(stip);
      el('centreer').hidden = true;
    } else {
      stip.setLatLng([nu.location.lat, nu.location.lng]).addTo(kaart);
      el('centreer').hidden = false;
    }
    el('afstand').textContent = komma(nu.distance / 1000);
    el('rijtijd').textContent = tijd(nu.ridetime || 0);
    el('snelheid').textContent = Math.round(nu.speed || 0);
    el('gemiddeld').textContent = nu.ridetime > 0 ? komma((nu.distance / 1000) / (nu.ridetime / 3600)) : '–';
    el('bijgewerkt').textContent = 'Laatste positie om ' +
      new Date(nu.timestamp).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) +
      (rechtstreeks ? '. De kaart ververst elke 5 seconden.' : '. De kaart ververst elke 10 seconden.');
    toonStatus();
  }

  function toonRoute() {
    if (modus === 'klaar') return;
    var zichtbaar = VJPrivacy.stukken(punten);           // zonder het stuk rond huis
    lijn.setLatLngs(zichtbaar); schaduw.setLatLngs(zichtbaar);
    if (eersteKeer && laatsteNu) {
      var aantal = zichtbaar.reduce(function (n, s) { return n + s.length; }, 0);
      if (aantal > 1) kaart.fitBounds(lijn.getBounds(), ruimte());
      else if (aantal === 1) kaart.setView(zichtbaar[0][0], 14);
      else kaart.setView(ZEELAND, 10);                        // nog in de zone rond huis
      eersteKeer = !aantal;                                   // pas inzoomen als er iets te zien is
    }
    onderweg();
  }

  /* ---------- gegevens ---------- */
  function haalJson(url) {
    return fetch(url, { cache: 'no-store' }).then(function (a) {
      if (!a.ok) throw new Error('HTTP ' + a.status);
      return a.json();
    });
  }

  function ritUitLink(link) {
    var m = /[?&]id=([\w-]+)/.exec(link || '');
    if (!m) return null;
    return { id: m[1], api: 'https://gr' + m[1].split('-')[0] + '.brytonsport.com/api/v1/report/' + m[1] };
  }

  // 1. Script: welke rit + hele route
  function laadRit() {
    return haalJson(SCRIPT_URL).then(function (r) {
      if (!r || !r.actief || !r.nu) { toonGeenRit(); return; }
      var nieuw = ritUitLink(r.link);
      if (!rit || !nieuw || nieuw.id !== rit.id) { eersteKeer = true; laatsteNu = null; punten = []; }
      rit = nieuw;
      if (rit) fotoboek.laad([rit.id]);
      if ((Date.now() - r.nu.timestamp) <= STOP_MINUTEN * 60000) verbergLaatstePlek();
      if (r.punten && r.punten.length >= punten.length) punten = r.punten.slice();
      toonNu(r.nu);
      toonRoute();
    }).catch(function () {
      el('bijgewerkt').textContent = 'Geen verbinding met de ritgegevens. De kaart probeert het zo opnieuw.';
    });
  }

  // 2. Rechtstreeks bij Bryton: nieuwste positie + nieuwe routepunten
  function laadLive() {
    if (!rit || !rechtstreeks || bezig) return;
    if (modus === 'klaar' && (tik++ % 6)) return; // rit klaar: maar eens per 30 sec kijken
    bezig = true;
    var api = rit.api;
    var huidig = haalJson(api + '/current').then(function (d) {
      for (var k in d) { toonNu(d[k]); break; }
    });
    var extra = haalJson(api + '/history?skip=' + punten.length + '&limit=100').then(function (d) {
      var data = (d && d.result && d.result.data) || [];
      if (data.length && rit && rit.api === api) {
        data.forEach(function (p) { punten.push([p.location.lat, p.location.lng]); });
        toonRoute();
      }
    });
    Promise.all([huidig, extra]).catch(function () {
      rechtstreeks = false; // Bryton staat het niet toe: dan via het script
      herstart();
    }).then(function () { bezig = false; });
  }

  /* ---------- timers ---------- */
  var timers = [];
  function stop() { timers.forEach(clearInterval); timers = []; }
  function herstart() {
    stop();
    if (document.hidden) return;
    if (rechtstreeks) {
      timers.push(setInterval(laadRit, RIT_MS));
      timers.push(setInterval(laadLive, LIVE_MS));
    } else {
      timers.push(setInterval(laadRit, RESERVE_MS));
    }
    timers.push(setInterval(toonStatus, 1000)); // "x sec geleden" bijhouden
  }

  VJPrivacy.klaar.then(function () { return laadRit(); }).then(laadLive);
  herstart();
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { stop(); return; }
    laadRit().then(laadLive);
    herstart();
  });
})();
