/* Volg Johnny — live kaart
 *
 * Bronnen:
 *  1. Het Google Apps Script (project "VolgJohnny") weet welke rit er loopt (uit de Bryton-mail): rit-code en
 *     huidige positie. Dat vragen we elke 30 sec. Het hele spoor geeft het alleen nog als reserve (&punten=1).
 *  2. Het eerdere spoor komt uit het archief (archief/ritten/<id>.json, al zonder privacyzone; histN zegt hoeveel
 *     Bryton-punten dat zijn). Alleen het stuk daarna halen we bij Bryton; zo blijft het ook op dag 15 van een
 *     reis snel.
 *  3. Daarna elke 5 sec rechtstreeks bij Bryton de nieuwste positie en nieuwe punten. Lukt dat niet
 *     (geblokkeerd), dan vragen we het script (met spoor) elke 10 sec.
 * Zuinig: niets als de app op de achtergrond staat; op Johnny's eigen telefoon (stuurpagina-sleutel) elke 15 sec.
 */
(function () {
  var SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbzcBnyV376SO_-_Hg8-GMpIrOOg2_t5mL4VVxR1YcaxaGQETP3gK6xpf7CbVyvtMF0M/exec?format=json';
  var EIGEN = (function () { try { return !!localStorage.getItem('vj-inbox-sleutel'); } catch (e) { return false; } })();
  var RIT_MS = EIGEN ? 60000 : 30000;   // script: welke rit loopt er (Johnny zelf: zuiniger, hij weet waar hij is)
  var LIVE_MS = EIGEN ? 15000 : 5000;   // Bryton rechtstreeks: nieuwste positie
  var RESERVE_MS = 10000;  // script, als rechtstreeks niet lukt
  var STOP_MINUTEN = 5;    // langer geen nieuwe positie = rit afgelopen. De Bryton stuurt ook tijdens een pauze elke 5 sec, en meldt "opslaan" zelf niet (getest 2 dec 2026); hervat hij, dan gaat het vanzelf verder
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
    if (wis) VJOnderweg.wis(); else VJOnderweg.bij(punten.filter(Boolean), laatsteNu, rit && rit.id);
  }

  var schaduw = L.polyline([], { color: '#FFFFFF', weight: 9, opacity: .9 }).addTo(kaart);
  var lijn = L.polyline([], { color: '#F0561D', weight: 5, opacity: 1 }).addTo(kaart);
  document.addEventListener('vjclub', function (e) {                       // TCA-knop aan/uit: kleur en tekst bijwerken
    lijn.setStyle({ color: e.detail ? VJClub.kleur : '#F0561D' });
    if (laatsteZet) zet.apply(null, laatsteZet);
  });
  var stip = L.marker(ZEELAND, {
    icon: L.divIcon({ className: '', html: '<div class="positie"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
    keyboard: false, title: 'Johnny'
  });

  var rit = null;          // { id, api } van de huidige rit
  var punten = [];         // hele route ([lat, lng], null = onderbreking; het stuk uit het archief zonder privacyzone)
  var brytonN = 0;         // zoveel Bryton-punten hebben we al (skip voor de volgende vraag)
  var staartKlaar = false; // archief + stuk daarna binnen: vanaf nu alleen nieuwe punten
  var voorLaden = null;
  var PAUZE_MIN = 5;       // langer stilstaan (rijtijd telt niet door) = pauze; korter = stoplicht, brug
  var bewogen = null;      // laatste moment dat de rijtijd nog opliep
  var rijtijdTot = -1;
  var pauzePlek = null;    // { sinds, tekst } van de huidige pauze
  var kopje = L.marker(ZEELAND, {
    icon: L.divIcon({ className: '', iconSize: [44, 44], iconAnchor: [22, 22],
      html: '<span class="kopje" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9z"/><path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16"/><path d="M8 3.5c0 1 1 1.4 1 2.5M11.5 3.5c0 1 1 1.4 1 2.5"/></svg></span>' }),
    keyboard: false, interactive: false, zIndexOffset: 1000
  });

  function noteerRijtijd(p) {               // houdt bij wanneer Johnny voor het laatst echt reed
    if (!p || p.ridetime == null) return;
    if (p.ridetime + 120 < rijtijdTot) { rijtijdTot = -1; bewogen = null; }   // nieuwe rit op dezelfde Live Track-link
    if (p.ridetime > rijtijdTot) { rijtijdTot = p.ridetime; bewogen = p.timestamp; }
    else if (p.ridetime === rijtijdTot && p.timestamp < bewogen) bewogen = p.timestamp;   // geschiedenis komt later binnen
  }

  // Dorp of stad bij de pauze, en of het op koffie lijkt (café/bakker/restaurant, of lang in een dorp)
  var ETEN = /^(cafe|restaurant|bar|pub|fast_food|ice_cream|biergarten|food_court|bakery|coffee|pastry|deli|confectionery)$/;
  // ---------- 's Avonds of na een lange stop, niet thuis: Johnny slaapt (op reis) ----------
  var maantje = L.marker(ZEELAND, {
    icon: L.divIcon({ className: '', iconSize: [40, 40], iconAnchor: [20, 20],
      html: '<span class="maantje" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg></span>' }),
    keyboard: false, interactive: false, zIndexOffset: 1000
  });
  var uurAms = function (ms) { return +new Intl.DateTimeFormat('nl-NL', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Europe/Amsterdam' }).format(new Date(ms)); };
  var klok = function (ms) { return new Date(ms).toLocaleTimeString('nl-NL', { hour: '2-digit', hourCycle: 'h23', minute: '2-digit', timeZone: 'Europe/Amsterdam' }); };
  var dagVan = function (ms) { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(new Date(ms)); };
  function isSlaap(eind, pos) {             // niet thuis, en 's avonds/'s nachts gestopt of al > 2 uur stil
    if (!pos || VJPrivacy.binnen(pos)) return false;
    var u = uurAms(eind);
    return Date.now() - eind >= 2 * 3600e3 || u >= 18 || u < 5;
  }
  var slaapPlek = { sleutel: null, plaats: null };
  function zoekPlaats(sleutel, lat, lng) {
    if (slaapPlek.sleutel === sleutel) return slaapPlek.plaats;
    slaapPlek.sleutel = sleutel; slaapPlek.plaats = null;
    fetch('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&addressdetails=1&accept-language=nl&lat=' + lat.toFixed(4) + '&lon=' + lng.toFixed(4))
      .then(function (a) { return a.json(); })
      .then(function (j) {
        var ad = j.address || {};
        if (slaapPlek.sleutel === sleutel) { slaapPlek.plaats = ad.village || ad.town || ad.city || ad.hamlet || ad.municipality || null; if (slaapPlek.toon) slaapPlek.toon(); }
      }).catch(function () {});
    return null;
  }
  function slaapTekst(eind, pos, km) {
    var plaats = zoekPlaats(eind, pos[0], pos[1]);
    var nu = Date.now(), ochtend = uurAms(nu) >= 5 && uurAms(nu) < 12 && dagVan(eind) !== dagVan(nu);
    var reis = window.VJOnderweg && VJOnderweg.keuze ? VJOnderweg.keuze() : null;
    if (ochtend) return ['Johnny gaat zo weer op pad.', (plaats ? 'Vannacht in ' + plaats + '. ' : '') + 'Zodra hij vertrekt, zie je hier live waar hij fietst.'];
    var laat = uurAms(nu) >= 21 || uurAms(nu) < 5;
    var kop = 'Johnny ' + (laat ? 'slaapt' : 'rust uit') + (plaats ? ' in ' + plaats : '') + '.';
    var regel = (reis && reis.dagen > 1 ? 'Dag ' + reis.dag + ' zit erop' : 'Klaar voor vandaag') +
      ' · gestopt om ' + klok(eind) + (km ? ' na ' + komma(km) + ' km' : '');
    return [kop, regel];
  }
  function toonSlaap(eind, pos, km) {        // dagcijfers en spoor blijven staan; maantje waar hij stopte
    if (kaart.hasLayer(stip)) kaart.removeLayer(stip);
    if (kaart.hasLayer(kopje)) kaart.removeLayer(kopje);
    maantje.setLatLng(pos).addTo(kaart);
    hud.setAttribute('data-pauze', '');                // telefoon: dit veld tonen i.p.v. 'nog te gaan'
    el('snelheid-label').textContent = 'Gemiddeld'; el('snelheid-eenheid').textContent = 'km/u';
    el('snelheid').textContent = laatsteNu && laatsteNu.ridetime > 0 ? komma((laatsteNu.distance / 1000) / (laatsteNu.ridetime / 3600)) : '–';
    if (laatsteNu) {                         // de cijfers van vandaag blijven staan
      el('afstand').textContent = komma(laatsteNu.distance / 1000);
      el('rijtijd').textContent = tijd(laatsteNu.ridetime || 0);
      el('gemiddeld').textContent = laatsteNu.ridetime > 0 ? komma((laatsteNu.distance / 1000) / (laatsteNu.ridetime / 3600)) : '–';
    }
    el('bijgewerkt').textContent = 'De kaart kijkt elke 30 seconden of hij weer vertrekt.';
    slaapPlek.toon = function () { var t = slaapTekst(eind, pos, km); zet('slaap', t[0], t[1]); };
    slaapPlek.toon();
  }

  function zoekPauzePlek(sinds, lat, lng) {
    if (pauzePlek && pauzePlek.sinds === sinds) return;
    pauzePlek = { sinds: sinds, plaats: null, eten: false, dorp: false };
    fetch('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=nl&lat=' +
      lat.toFixed(5) + '&lon=' + lng.toFixed(5))
      .then(function (a) { return a.json(); })
      .then(function (j) {
        if (!pauzePlek || pauzePlek.sinds !== sinds) return;
        var ad = j.address || {};
        pauzePlek.plaats = ad.village || ad.town || ad.city || ad.hamlet || ad.suburb || ad.municipality || null;
        pauzePlek.dorp = !!(ad.village || ad.town || ad.city);
        pauzePlek.eten = ETEN.test(j.type || '') && /^(amenity|shop)$/.test(j.category || '');
        toonStatus();
      }).catch(function () {});
  }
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
  var uurFmt = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', hourCycle: 'h23', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
  function wanneer(ms) {
    var d = new Date(ms), vandaag = new Date(), gisteren = new Date(Date.now() - 864e5);
    var dag = dagFmt.format(d);
    if (dag === dagFmt.format(vandaag)) dag = 'vandaag';
    else if (dag === dagFmt.format(gisteren)) dag = 'gisteren';
    return dag + ' om ' + uurFmt.format(d);
  }
  // thuis = de rit eindigde in de privacyzone: dan nooit 'rust uit'/'slaapt' (dat zou het dorp verraden)
  function toonLaatstePlek(pos, ms, thuis) {
    if (!pos || VJPrivacy.binnen(pos) || thuis) {          // in de privacyzone of thuis geëindigd: geen plek tonen
      if (kaart.hasLayer(laatstMarker)) kaart.removeLayer(laatstMarker);
      if (thuis) kaart.setView(ZEELAND, 10);                // overzicht, niet inzoomen op het dorp
      zet('rust', 'Johnny rijdt nu niet.', 'Laatst gezien ' + wanneer(ms) + '.');
      return;
    }
    if (!thuis && Date.now() - ms < 18 * 3600e3 && isSlaap(ms, pos)) {   // op reis: gisteravond ergens gestopt
      maantje.setLatLng(pos).addTo(kaart);
      kaart.setView(pos, LAATST_ZOOM);
      slaapPlek.toon = function () { var t = slaapTekst(ms, pos, 0); zet('rust', t[0], t[1]); };
      slaapPlek.toon();
      return;
    }
    laatstMarker.setLatLng(pos).addTo(kaart);
    kaart.setView(pos, LAATST_ZOOM);
    zet('rust', 'Johnny rijdt nu niet.', 'Laatst gezien ' + wanneer(ms) + '.');
  }
  function verbergLaatstePlek() { if (kaart.hasLayer(laatstMarker)) kaart.removeLayer(laatstMarker); if (kaart.hasLayer(maantje)) kaart.removeLayer(maantje); slaapPlek.toon = null; }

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
        if (seg.length) toonLaatstePlek(VJPrivacy.laatsteZichtbaar(seg), r.eind, r.eindThuis || VJPrivacy.vlakbij(VJPrivacy.laatsteZichtbaar(seg)));   // vlak bij huis gestopt = thuis (nooit de plaatsnaam tonen)
      })
      .catch(function () {});
  }

  var laatsteZet = null;
  // Delen op Instagram tijdens de rit (alleen op Johnny's eigen telefoon)
  var deelKnop = el('deel-live');
  if (deelKnop) deelKnop.addEventListener('click', function () {
    if (!rit || !laatsteNu || !window.VJDeel) return;
    var keuze = window.VJOnderweg && VJOnderweg.keuze();
    var r = { id: rit.id, live: true, sessies: [rit.id], segmenten: {}, start: laatsteNu.timestamp - (laatsteNu.triptime || 0) * 1000,
      eind: Date.now(), afstand: laatsteNu.distance || 0, rijtijd: laatsteNu.ridetime || 0,
      club: !!(window.VJClub && VJClub.aan()),
      titel: keuze ? keuze.titel + (keuze.dagen > 1 ? ' (dag ' + keuze.dag + ')' : '') : ((window.VJClub && VJClub.aan()) ? 'TCA is onderweg' : 'Onderweg') };
    r.segmenten[rit.id] = punten;
    VJDeel.open(r);
  });

  var loopBegon = 0, loopLink = '', loopKlaar = 0, LOOP_MS = 4 * 3600e3;
  // Klaar met lopen (tik van Johnny in het camera-menu) staat bij de meldingen-worker
  function kijkLoopKlaar() {
    if (!loopBegon) return;
    fetch('https://volgjohnny-push.johnnyuitterhoeve.workers.dev/loop', { cache: 'no-store' }).then(function (a) { return a.json(); })
      .then(function (j) { var k = +j.klaar || 0; if (k !== loopKlaar) { loopKlaar = k; if (laatsteZet) zet.apply(null, laatsteZet); } }).catch(function () {});
  }
  window.VJLoop = { bezig: function () { return !!loopBegon && loopKlaar !== loopBegon && Date.now() - loopBegon < LOOP_MS; },
    begon: function () { return loopBegon; }, klaar: function () { loopKlaar = loopBegon; if (laatsteZet) zet.apply(null, laatsteZet); } };
  function zet(staat, kop, regel) {
    laatsteZet = [staat, kop, regel];                 // origineel bewaren (zonder hardloop-tekst), voor opnieuw tekenen
    if (staat === 'rust' && loopBegon && loopKlaar !== loopBegon && Date.now() - loopBegon < LOOP_MS) {   // geen fietsrit, wel hardlopen
      staat = 'loop'; kop = 'Johnny is gaan hardlopen.';     // Garmin meldt alleen de start: daarom "is gaan", niet "loopt"
      regel = 'Om ' + uurFmt.format(new Date(loopBegon)) + ' vertrokken 🏃';
    }
    var ll = el('loop-link');
    if (ll) { ll.hidden = !(staat === 'loop' && loopLink); if (loopLink) ll.href = loopLink; }
    if (deelKnop) deelKnop.hidden = !(EIGEN && window.VJDeel && (staat === 'live' || staat === 'stil'));
    if (window.VJClub && (staat === 'live' || staat === 'stil')) kop = VJClub.naam(kop);   // met de club: "TCA is onderweg."
    status.dataset.staat = staat;
    el('live').dataset.staat = staat;
    el('status-tekst').textContent = regel;
    if (el('kop-tekst').textContent !== kop) el('kop-tekst').textContent = kop;
  }

  function toonGeenRit() {
    rit = null; punten = []; laatsteNu = null; eersteKeer = true; modus = '';
    brytonN = 0; staartKlaar = false; voorLaden = null;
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
    if (modus === 'klaar') { modus = ''; verbergLaatstePlek(); if (kaart.hasLayer(maantje)) kaart.removeLayer(maantje); toonRoute(); if (!VJPrivacy.binnen(laatsteNu.location)) { stip.addTo(kaart); el('centreer').hidden = false; } } // rit hervat
    var stilMs = bewogen != null && laatsteNu.ridetime <= rijtijdTot ? Date.now() - bewogen : 0;
    var plek = laatsteNu.location, prive = VJPrivacy.binnen(plek);
    if (stilMs >= 30 * 60000 && isSlaap(bewogen, [plek.lat, plek.lng]) && (stilMs >= 2 * 3600e3 || uurAms(bewogen) >= 18 || uurAms(bewogen) < 5)) {
      modus = 'pauze';                                    // Bryton staat aan, maar het is avond of al heel lang stil
      toonSlaap(bewogen, [plek.lat, plek.lng], laatsteNu.distance / 1000);
      return;
    }
    if (stilMs >= PAUZE_MIN * 60000) {
      modus = 'pauze';
      var min = Math.floor(stilMs / 60000);
      if (!prive) zoekPauzePlek(bewogen, plek.lat, plek.lng);
      var p = !prive && pauzePlek && pauzePlek.sinds === bewogen ? pauzePlek : null;
      var kop = 'Johnny pauzeert even.';
      if (p && p.plaats) kop = (p.eten || (p.dorp && min >= 10)) ? 'Johnny drinkt koffie in ' + p.plaats + '.' : 'Johnny staat even stil bij ' + p.plaats + '.';
      zet('stil', kop, 'Pauze sinds ' + new Date(bewogen).toLocaleTimeString('nl-NL', { hour: '2-digit', hourCycle: 'h23', minute: '2-digit' }) +
        ' · ' + (min === 1 ? '1 minuut' : min + ' minuten'));
      hud.setAttribute('data-pauze', '');
      el('snelheid-label').textContent = 'Pauze';
      el('snelheid').textContent = min;
      el('snelheid-eenheid').textContent = 'min';
      if (!prive) {                                       // kopje in plaats van de stip
        kopje.setLatLng([plek.lat, plek.lng]).addTo(kaart);
        if (kaart.hasLayer(stip)) kaart.removeLayer(stip);
      }
    } else {
      modus = 'live';
      pauzePlek = null;
      if (kaart.hasLayer(maantje)) { kaart.removeLayer(maantje); if (!prive) stip.addTo(kaart); }
      if (kaart.hasLayer(kopje)) { kaart.removeLayer(kopje); if (!prive) stip.addTo(kaart); }
      hud.removeAttribute('data-pauze');
      el('snelheid-label').textContent = 'Snelheid';
      el('snelheid-eenheid').textContent = 'km/u';
      zet('live', 'Johnny is onderweg.', (laatsteNu.state === 8 ? 'Staat even stil, bijgewerkt ' : 'Live, bijgewerkt ') + geleden(sec));
    }
  }

  // Al een tijd geen signaal: de rit is klaar en staat in het archief.
  // We blijven wel kijken: hervat hij dezelfde rit, dan gaat het vanzelf verder.
  function toonKlaar() {
    if (modus === 'klaar') return;
    var eind = bewogen != null ? Math.min(bewogen, laatsteNu.timestamp) : laatsteNu.timestamp;
    var pos = [laatsteNu.location.lat, laatsteNu.location.lng];
    if (isSlaap(eind, pos)) { modus = 'klaar'; toonSlaap(eind, pos, laatsteNu.distance / 1000); return; }
    modus = 'klaar';
    fotoboek.laad([]);                                   // foto's horen nu bij de rit (ritpagina), niet op de live kaart
    ['afstand', 'rijtijd', 'snelheid', 'gemiddeld'].forEach(function (id) { el(id).textContent = '–'; });
    lijn.setLatLngs([]); schaduw.setLatLngs([]);
    if (kaart.hasLayer(stip)) kaart.removeLayer(stip);
    if (kaart.hasLayer(kopje)) kaart.removeLayer(kopje);
    el('snelheid-label').textContent = 'Snelheid'; el('snelheid-eenheid').textContent = 'km/u';
    hud.removeAttribute('data-pauze');
    el('centreer').hidden = true;
    onderweg(true);
    el('bijgewerkt').textContent = 'De kaart kijkt elke 30 seconden of hij weer vertrekt.';
    var plek = [laatsteNu.location.lat, laatsteNu.location.lng];
    var thuis = VJPrivacy.binnen(plek);
    toonLaatstePlek(thuis ? VJPrivacy.laatsteZichtbaar(punten) : plek, laatsteNu.timestamp, thuis);
    eersteKeer = true;
  }

  function toonNu(nu) {
    if (!nu || !nu.location) return;
    if (laatsteNu && nu.timestamp < laatsteNu.timestamp) return; // ouder dan wat we al hebben
    laatsteNu = nu;
    noteerRijtijd(nu);
    if ((Date.now() - nu.timestamp) > STOP_MINUTEN * 60000) { toonKlaar(); return; }
    if (VJPrivacy.binnen(nu.location)) {                  // in de privacyzone rond huis: geen stip
      if (kaart.hasLayer(stip)) kaart.removeLayer(stip);
      el('centreer').hidden = true;
    } else {
      stip.setLatLng([nu.location.lat, nu.location.lng]);
      if (!kaart.hasLayer(kopje) && !kaart.hasLayer(maantje)) stip.addTo(kaart);
      el('centreer').hidden = false;
    }
    el('afstand').textContent = komma(nu.distance / 1000);
    el('rijtijd').textContent = tijd(nu.ridetime || 0);
    // Bij stilstand geeft de Bryton 6553,5 (= 65535/10, 'geen meting'); alles boven 150 km/u telt als 0
    if (modus !== 'pauze') el('snelheid').textContent = Math.round(nu.speed > 0 && nu.speed < 150 ? nu.speed : 0);
    el('gemiddeld').textContent = nu.ridetime > 0 ? komma((nu.distance / 1000) / (nu.ridetime / 3600)) : '–';
    el('bijgewerkt').textContent = 'Laatste positie om ' +
      new Date(nu.timestamp).toLocaleTimeString('nl-NL', { hour: '2-digit', hourCycle: 'h23', minute: '2-digit', second: '2-digit' }) +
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

  // 1. Script: welke rit (en, als reserve, de hele route)
  function laadRit() {
    return haalJson(SCRIPT_URL + (rechtstreeks ? '' : '&punten=1')).then(function (r) {
      loopBegon = r && r.loop && r.loop.begon ? +r.loop.begon : 0;      // hardlopen (Garmin): begintijd + LiveTrack-link
      if (loopBegon) kijkLoopKlaar();
      loopLink = r && r.loop && /^https:\/\/livetrack\.garmin\.com\//.test(r.loop.link || '') ? r.loop.link : '';
      if (!r || !r.actief || !r.nu) { toonGeenRit(); return; }
      var nieuw = ritUitLink(r.link);
      var opnieuw = (r.punten && r.punten.length && punten.length && punten[0] &&                       // zelfde link, nieuwe rit:
        (r.punten[0][0] !== punten[0][0] || r.punten[0][1] !== punten[0][1])) ||                         // de historie begint opnieuw
        (rit && nieuw && nieuw.id === rit.id && laatsteNu && laatsteNu.triptime != null && r.nu.triptime != null &&
         r.nu.triptime + 120 < laatsteNu.triptime);                                                    // (zonder spoor: triptijd terug)
      if (opnieuw) { punten = []; modus = ''; verbergLaatstePlek(); }
      if (opnieuw || !rit || !nieuw || nieuw.id !== rit.id) {
        eersteKeer = true; laatsteNu = null; punten = []; bewogen = null; rijtijdTot = -1; pauzePlek = null;
        brytonN = 0; staartKlaar = false; voorLaden = null;
      }
      rit = nieuw;
      if (rit && (Date.now() - r.nu.timestamp) <= STOP_MINUTEN * 60000) fotoboek.laad([rit.id], r.nu.timestamp - (r.nu.triptime || 0) * 1000);   // alleen zolang hij rijdt, alleen deze rit
      if ((Date.now() - r.nu.timestamp) <= STOP_MINUTEN * 60000) verbergLaatstePlek();
      if (r.punten && r.punten.length) {                    // oud script of reserve: het hele spoor zit erbij
        if (r.punten.length >= brytonN) { punten = r.punten.slice(); brytonN = r.punten.length; }
        staartKlaar = true;
      } else if (rit && rechtstreeks && !voorLaden) {
        voorLaden = laadVoorgeschiedenis(rit);
      }
      toonNu(r.nu);
      toonRoute();
    }).catch(function () {
      el('bijgewerkt').textContent = 'Geen verbinding met de ritgegevens. De kaart probeert het zo opnieuw.';
    });
  }

  // Het spoor tot nu toe: uit het archief (als dat bij deze rit hoort), dan bij Bryton alleen het stuk daarna.
  function laadVoorgeschiedenis(r0) {
    var id = r0.id;
    return Promise.all([
      haalJson('archief/ritten.json').catch(function () { return []; }),
      haalJson(r0.api + '/history?skip=0&limit=1').catch(function () { return null; })
    ]).then(function (x) {
      var eerste = x[1] && x[1].result && x[1].result.data && x[1].result.data[0];
      if (!eerste) return null;
      var bij = (x[0] || []).filter(function (a) {
        var start = (a.sessieStart && a.sessieStart[id]) || a.start;
        return (a.sessies || []).indexOf(id) >= 0 && Math.abs(start - eerste.timestamp) < 10 * 60000;
      })[0];
      return bij ? haalJson('archief/ritten/' + bij.id + '.json').catch(function () { return null; }) : null;
    }).then(function (d) {
      if (!rit || rit.id !== id) return;
      var n = d && d.histN && d.histN[id], seg = d && d.segmenten && d.segmenten[id];
      if (n && seg && n > brytonN) { punten = seg.slice(); brytonN = n; }
      return haalStaart(id);
    }).then(function () {
      if (rit && rit.id === id) { staartKlaar = true; toonRoute(); }
    }).catch(function () { voorLaden = null; });           // volgende keer opnieuw proberen
  }
  function haalStaart(id) {
    if (!rit || rit.id !== id) return Promise.resolve();
    return haalJson(rit.api + '/history?skip=' + brytonN + '&limit=100').then(function (d) {
      var data = (d && d.result && d.result.data) || [];
      if (!rit || rit.id !== id) return;
      data.forEach(function (p) { punten.push([p.location.lat, p.location.lng]); noteerRijtijd(p); });
      brytonN += data.length;
      if (data.length === 100) { toonRoute(); return haalStaart(id); }
    });
  }

  // 2. Rechtstreeks bij Bryton: nieuwste positie + nieuwe routepunten
  // Bij een stilstand: terugbladeren in de geschiedenis tot het punt waar de rijtijd nog opliep,
  // zodat we ook na het openen van de pagina weten sinds wanneer hij stilstaat.
  var pauzeGezocht = -2;
  function zoekPauzeBegin(api) {
    pauzeGezocht = rijtijdTot;
    var skip = Math.max(0, brytonN - 100), rondes = 0;
    (function pagina() {
      haalJson(api + '/history?skip=' + skip + '&limit=100').then(function (d) {
        var data = (d && d.result && d.result.data) || [];
        data.forEach(noteerRijtijd);
        var gevonden = data.some(function (p) { return p.ridetime < rijtijdTot; });
        if (!gevonden && skip > 0 && ++rondes < 6) { skip = Math.max(0, skip - 100); pagina(); }
        else toonStatus();
      }).catch(function () {});
    })();
  }

  function kaartInBeeld() {                    // op een ander tabblad (Ritten, Reizen…) de kaart niet elke 5 sec bijwerken
    var tab = document.body.getAttribute('data-tab');
    return !tab || tab === 'live';
  }
  function laadLive() {
    if (!rit || !rechtstreeks || bezig || !kaartInBeeld()) return;
    if (modus === 'klaar' && (tik++ % 6)) return; // rit klaar: maar eens per 30 sec kijken
    bezig = true;
    var api = rit.api;
    var huidig = haalJson(api + '/current').then(function (d) {
      for (var k in d) { toonNu(d[k]); break; }
    });
    if (laatsteNu && laatsteNu.state === 8 && pauzeGezocht !== rijtijdTot) zoekPauzeBegin(api);
    var extra = !staartKlaar ? Promise.resolve() : haalJson(api + '/history?skip=' + brytonN + '&limit=100').then(function (d) {
      var data = (d && d.result && d.result.data) || [];
      if (data.length && rit && rit.api === api && staartKlaar) {
        data.forEach(function (p) { punten.push([p.location.lat, p.location.lng]); noteerRijtijd(p); });
        brytonN += data.length;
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
  window.addEventListener('hashchange', function () {        // terug naar Live: meteen bijwerken
    if (kaartInBeeld() && !document.hidden) laadRit().then(laadLive);
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { stop(); return; }
    laadRit().then(laadLive);
    herstart();
  });
})();
