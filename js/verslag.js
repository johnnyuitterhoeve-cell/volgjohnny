/* Volg Johnny — verslagen bij ritten en reisdagen (archief/verslagen.json, gezet door de Pi).
 *
 * Eén verslag per dag. Sleutel = datum "2026-12-05"; bij een reis zonder datums "reisnaam#3" (dag 3).
 * VJVerslag.laad()                        → Promise { sleutel: { kop, tekst, ms } }
 * VJVerslag.blok(v, label)               → <article> met het verslag (label = bijv. "Dag 2", mag leeg)
 * VJVerslag.knop(plek, opties, klaar)    → alleen voor Johnny: "✎ Verslag schrijven / aanpassen"
 *     opties = { sleutel, titel (bovenin het schrijfvak), pagina (link in de melding), verslag (huidig) }
 * VJVerslag.schrijf(opties, klaar)       → opent het schrijfvak meteen
 * Inspreken: de spraakherkenning van de browser (Chrome op Android: ja). Werkt die niet, dan blijft de
 * microfoon van het toetsenbord over.
 */
window.VJVerslag = (function () {
  'use strict';
  var cache = null;
  var datumFmt = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', hourCycle: 'h23', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
  var dagFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' });

  function laad(vers) {
    if (!cache || vers) cache = fetch('archief/verslagen.json', { cache: 'no-cache' })
      .then(function (a) { return a.ok ? a.json() : {}; }).catch(function () { return {}; });
    return cache;
  }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function dag(ms) { return dagFmt.format(new Date(ms)); }   // "2026-12-05" in Nederlandse tijd
  function dagenVan(start, eind) {                            // alle datums die een rit raakt
    var uit = [], t = start;
    while (t <= (eind || start) + 1) { var d = dag(t); if (uit.indexOf(d) < 0) uit.push(d); t += 6 * 3600000; }
    var e = dag(eind || start); if (uit.indexOf(e) < 0) uit.push(e);
    return uit;
  }

  function anker(sleutel) { return 'verslag-' + String(sleutel).replace(/[^\w-]/g, '-'); }

  // deel = { url (volledig adres, met #anker), titel } → knop "Delen" (deelmenu van de telefoon, anders link kopiëren)
  function blok(v, label, deel, sleutel) {
    var a = document.createElement('article');
    a.className = 'verslag';
    if (sleutel) a.id = anker(sleutel);
    var alineas = String(v.tekst || '').split(/\n\s*\n|\n/).map(function (x) { return x.trim(); }).filter(Boolean);
    var wanneer = v.ms ? datumFmt.format(new Date(v.ms)).replace(/ om /, ', ') : '';
    a.innerHTML = (label ? '<p class="verslag__label">' + esc(label) + '</p>' : '') +
      (v.kop ? '<h2 class="verslag__kop">' + esc(v.kop) + '</h2>' : '') +
      alineas.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') +
      '<div class="verslag__onder">' + (wanneer ? '<p class="verslag__voet">Geschreven op ' + esc(wanneer) + '</p>' : '<span></span>') +
      (deel ? '<button type="button" class="verslag__deel"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M18 16.1c-.8 0-1.4.3-2 .8l-7.1-4.2c.1-.2.1-.5.1-.7s0-.5-.1-.7L16 7.2c.5.5 1.2.8 2 .8 1.7 0 3-1.3 3-3s-1.3-3-3-3-3 1.3-3 3c0 .2 0 .5.1.7L8 9.8C7.5 9.3 6.8 9 6 9c-1.7 0-3 1.3-3 3s1.3 3 3 3c.8 0 1.5-.3 2-.8l7.1 4.2c-.1.2-.1.4-.1.6 0 1.6 1.3 2.9 2.9 2.9s2.9-1.3 2.9-2.9-1.2-2.9-2.8-2.9Z"/></svg>Delen</button>' : '') +
      '</div>';
    if (deel) {
      var k = a.querySelector('.verslag__deel');
      k.addEventListener('click', function () {
        var titel = v.kop || deel.titel || 'Verslag van Johnny';
        if (navigator.share) { navigator.share({ title: titel, text: titel + ' – lees het verslag op volgjohnny.nl', url: deel.url }).catch(function () {}); return; }
        var klaar = function () { k.lastChild.textContent = 'Link gekopieerd'; setTimeout(function () { k.lastChild.textContent = 'Delen'; }, 2500); };
        if (navigator.clipboard) navigator.clipboard.writeText(deel.url).then(klaar, function () { prompt('Kopieer de link:', deel.url); });
        else prompt('Kopieer de link:', deel.url);
      });
    }
    return a;
  }
  // na het tekenen: naar het verslag uit het adres (#verslag-…) scrollen, één keer
  var gescrold = false;
  function naarAnker() {
    if (gescrold || !/^#verslag-/.test(location.hash)) return;
    var e = document.getElementById(location.hash.slice(1));
    if (e) { gescrold = true; setTimeout(function () { e.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 300); }
  }

  /* ---------- schrijfvak ---------- */
  var Spraak = window.SpeechRecognition || window.webkitSpeechRecognition;

  function schrijf(o, klaar) {
    var d = document.createElement('dialog');
    d.className = 'schrijf'; d.setAttribute('aria-label', 'Verslag schrijven');
    var v = o.verslag || {};
    d.innerHTML = '<form method="dialog" class="schrijf__vak">' +
      '<h2>Verslag</h2><p class="schrijf__waar">' + esc(o.titel || '') + '</p>' +
      '<input class="schrijf__kop" maxlength="100" placeholder="Kopje (mag leeg)">' +
      '<textarea class="schrijf__tekst" maxlength="8000" placeholder="Vertel maar…"></textarea>' +
      (Spraak ? '<p class="schrijf__tip">Tip: zeg "komma", "vraagteken" of "nieuwe alinea". Bij een pauze komt er vanzelf een punt.</p>' : '') +
      (Spraak ? '<button type="button" class="schrijf__mic"><i aria-hidden="true"></i><span>Inspreken</span></button>'
              : '<p class="schrijf__tip">Inspreken: tik in het tekstvak op de microfoon van je toetsenbord.</p>') +
      '<div class="schrijf__rij"><button type="button" class="knop knop--licht" data-sluit>Annuleren</button>' +
      '<button type="button" class="knop" data-bewaar>Opslaan</button></div>' +
      (v.tekst ? '<button type="button" class="schrijf__weg" data-weg>Verslag weghalen</button>' : '') +
      '<p class="schrijf__melding" hidden></p></form>';
    document.body.appendChild(d);
    var kop = d.querySelector('.schrijf__kop'), tekst = d.querySelector('.schrijf__tekst');
    var melding = d.querySelector('.schrijf__melding'), mic = d.querySelector('.schrijf__mic');
    var CONCEPT = 'vj-verslag-concept:' + o.sleutel;
    var concept = null;
    try { concept = JSON.parse(localStorage.getItem(CONCEPT) || 'null'); } catch (x) {}
    kop.value = (concept && concept.kop) || v.kop || ''; tekst.value = (concept && concept.tekst) || v.tekst || '';
    var gewijzigd = !!concept;
    function bewaarConcept() { try { localStorage.setItem(CONCEPT, JSON.stringify({ kop: kop.value, tekst: tekst.value })); } catch (x) {} }
    function wisConcept() { try { localStorage.removeItem(CONCEPT); } catch (x) {} }
    [kop, tekst].forEach(function (x) { x.addEventListener('input', function () { gewijzigd = true; bewaarConcept(); }); });

    // inspreken: tekst komt achteraan erbij; tussentijds (nog niet zeker) grijs in beeld via het vak zelf
    var herk = null, luistert = false, basis = '';
    function zetMic(aan) {
      luistert = aan;
      if (!mic) return;
      mic.classList.toggle('schrijf__mic--aan', aan);
      mic.querySelector('span').textContent = aan ? 'Luistert… tik om te stoppen' : 'Inspreken';
    }
    function plak(a, b) {
      if (!a || !b) return (a || '') + (b || '');
      if (/\n$/.test(a) || /^[.,!?\n]/.test(b)) return a.replace(/[ \t]+$/, '') + b;
      return a.replace(/\s+$/, '') + ' ' + b;
    }
    // Leestekens: de spraakherkenning geeft er geen. Zeg "punt", "komma", "vraagteken", "uitroepteken" of
    // "nieuwe alinea"; bij een pauze zonder leesteken komt er vanzelf een punt.
    function leestekens(z) {
      z = ' ' + z + ' ';
      z = z.replace(/\s+(nieuwe alinea|nieuwe regel|volgende alinea)\s+/gi, '\n\n')
           .replace(/\s+vraagteken\s+/gi, '? ').replace(/\s+uitroepteken\s+/gi, '! ')
           .replace(/\s+komma\s+/gi, ', ').replace(/\s+punt\s+/gi, '. ')
           .replace(/^\s+|[ \t]+$/g, '').replace(/ +\n/g, '\n').replace(/([^.,!?\n])\n\n/g, '$1.\n\n');
      z = z.replace(/([.!?]\s+|\n)([a-zà-ÿ])/g, function (m, a, b) { return a + b.toUpperCase(); });
      if (z && !/[.,!?\n]$/.test(z)) z += '.';
      return z;
    }
    function start() {
      herk = new Spraak();
      herk.lang = 'nl-NL'; herk.continuous = true; herk.interimResults = true;
      basis = tekst.value;
      herk.onresult = function (e) {
        var zeker = '', bijna = '';
        for (var i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) zeker += e.results[i][0].transcript; else bijna += e.results[i][0].transcript;
        }
        if (zeker.trim()) { basis = plak(basis, hoofdletter(leestekens(zeker.trim()), basis)); gewijzigd = true; tekst.value = basis; bewaarConcept(); }
        tekst.value = plak(basis, bijna.trim());
        tekst.scrollTop = tekst.scrollHeight;
      };
      herk.onerror = function (e) {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { toon('Geef de app toestemming voor de microfoon (instellingen van je telefoon).'); zetMic(false); }
        else if (e.error === 'network') { toon('Inspreken lukt nu niet (geen verbinding).'); zetMic(false); }
      };
      herk.onend = function () {                       // Android stopt na een stilte: gewoon doorluisteren
        tekst.value = basis;
        if (luistert) { try { herk.start(); } catch (x) { zetMic(false); } }
      };
      try { herk.start(); zetMic(true); toon(''); } catch (x) { toon('Inspreken lukt niet op dit toestel.'); }
    }
    function hoofdletter(z, ervoor) {
      return !ervoor.trim() || /[.!?\n]\s*$/.test(ervoor) ? z.charAt(0).toUpperCase() + z.slice(1) : z;
    }
    function stop() { zetMic(false); if (herk) try { herk.stop(); } catch (x) {} }
    if (mic) mic.addEventListener('click', function () { if (luistert) stop(); else start(); });

    function toon(t) { melding.hidden = !t; melding.textContent = t; }
    function bezig(aan) { d.querySelectorAll('button, input, textarea').forEach(function (x) { if (!x.hasAttribute('data-sluit')) x.disabled = aan; }); }
    function verstuur(nieuwKop, nieuwTekst) {
      stop(); bezig(true); toon('Versturen…');
      VJBewerk.actie({ actie: 'verslag', sleutel: o.sleutel, kop: nieuwKop, tekst: nieuwTekst, pagina: o.pagina || '' },
        function () { toon('Verstuurd. Even wachten op de Pi…'); })
        .then(function (a) {
          if (a && a.ok === false) { bezig(false); toon(a.tekst || 'Niet gelukt.'); return; }
          if (!a || !/verslag/i.test(a.tekst || '')) {         // geen (bekend) antwoord: tekst blijft bewaard op deze telefoon
            bezig(false);
            toon(a ? 'De Pi kent verslagen nog niet: draai de installer op de Pi en tik dan opnieuw op Opslaan. Je tekst blijft bewaard.'
                   : 'De Pi antwoordt niet. Je tekst blijft bewaard op deze telefoon; probeer het straks opnieuw.');
            return;
          }
          wisConcept();
          var nieuw = nieuwTekst ? { kop: nieuwKop, tekst: nieuwTekst, ms: Date.now() } : null;
          laad(true).then(function (alle) { if (nieuw) alle[o.sleutel] = nieuw; else delete alle[o.sleutel]; });
          gewijzigd = false; d.close();
          if (klaar) klaar(nieuw);
        }, function (e) { bezig(false); toon(e.message); });
    }
    d.querySelector('[data-bewaar]').addEventListener('click', function () {
      var t = tekst.value.trim();
      if (!t) { toon('Er staat nog niets. Typ of spreek eerst iets in.'); tekst.focus(); return; }
      verstuur(kop.value.trim(), t);
    });
    var weg = d.querySelector('[data-weg]');
    if (weg) weg.addEventListener('click', function () {
      if (weg.dataset.zeker) { verstuur('', ''); return; }
      weg.dataset.zeker = '1'; weg.textContent = 'Zeker weten? Tik nog een keer';
    });
    d.querySelector('[data-sluit]').addEventListener('click', function () {
      if (gewijzigd && tekst.value.trim() && !d.dataset.zeker) { d.dataset.zeker = '1'; toon('Je tekst is nog niet opgeslagen. Tik nog een keer op Annuleren om hem weg te gooien.'); return; }
      wisConcept(); d.close();
    });
    d.addEventListener('cancel', function (e) { if (gewijzigd && tekst.value.trim()) e.preventDefault(); });
    d.addEventListener('close', function () { stop(); d.remove(); });
    d.showModal();
    if (!v.tekst && mic) tekst.focus(); else tekst.focus();
  }

  function knop(plek, o, klaar) {
    if (!window.VJBewerk || !VJBewerk.actief()) return null;
    var vak = document.createElement('div');
    vak.className = 'bewerk bewerk--licht bewerk--verslag';
    var k = document.createElement('button');
    k.type = 'button'; k.className = 'bewerk__knop';
    function tekstKnop() { k.textContent = (o.verslag ? '✎ Verslag aanpassen' : '✎ Verslag schrijven') + (o.knopLabel ? ' (' + o.knopLabel + ')' : ''); }
    tekstKnop();
    k.addEventListener('click', function () {
      schrijf(o, function (nieuw) { o.verslag = nieuw; tekstKnop(); if (klaar) klaar(nieuw); });
    });
    vak.appendChild(k); plek.appendChild(vak);
    return vak;
  }

  /* ---------- live-scherm: tijdens een reis het verslag van gisteren (of vandaag) kort in beeld ---------- */
  function liveKaartje() {
    var hud = document.getElementById('hud');
    if (!hud) return;
    var vandaag = dag(Date.now()), gisteren = dag(Date.now() - 864e5);
    Promise.all([fetch('reizen/reizen.json', { cache: 'no-cache' }).then(function (a) { return a.ok ? a.json() : []; }).catch(function () { return []; }), laad()])
      .then(function (x) {
        var reizen = x[0] || [], alle = x[1] || {};
        // reis die nog loopt: laatste dag gisteren of vandaag
        var reis = reizen.filter(function (r) { return r.einde && r.einde >= gisteren && r.start && r.start <= vandaag; })
          .sort(function (a, b) { return a.einde < b.einde ? 1 : -1; })[0];
        if (!reis) return;
        var d = alle[vandaag] && vandaag >= reis.start ? vandaag : alle[gisteren] && gisteren >= reis.start ? gisteren : null;
        if (!d) return;
        var v = alle[d], weg = 'vj-verslag-weg:' + d + ':' + (v.ms || 0);
        try { if (localStorage.getItem(weg)) return; } catch (e) {}
        var dagNr = Math.round((Date.parse(d + 'T12:00:00Z') - Date.parse(reis.start + 'T12:00:00Z')) / 864e5) + 1;
        var k = document.createElement('div');
        k.className = 'verslagje'; k.setAttribute('role', 'note');
        var eerste = String(v.tekst || '').split(/(?<=[.!?])\s+|\n/)[0] || '';
        k.innerHTML = '<a class="verslagje__link" draggable="false" href="route.html?reis=' + encodeURIComponent(reis.naam) + '#' + anker(d) + '">' +
          '<span class="verslagje__wanneer">' + (d === vandaag ? 'Vandaag' : 'Gisteren') + ' · dag ' + dagNr + '</span>' +
          '<strong>' + esc(v.kop || eerste) + '</strong>' +
          (v.kop && eerste ? '<span class="verslagje__tekst">' + esc(eerste) + '</span>' : '') +
          '<span class="verslagje__meer">Lees verder</span></a>' +
          '<button type="button" class="verslagje__weg" aria-label="Wegvegen">✕</button>';
        function sluit() {
          try { localStorage.setItem(weg, '1'); } catch (e) {}
          k.classList.add('verslagje--weg');
          setTimeout(function () { k.remove(); }, 250);
        }
        k.querySelector('.verslagje__weg').addEventListener('click', function (e) { e.preventDefault(); sluit(); });
        // opzij vegen
        var x0 = null, dx = 0;
        k.addEventListener('pointerdown', function (e) { if (e.target.closest('.verslagje__weg')) return; x0 = e.clientX; dx = 0; k.style.transition = 'none'; });
        k.addEventListener('dragstart', function (e) { e.preventDefault(); });
        k.addEventListener('pointermove', function (e) {
          if (x0 == null) return;
          dx = e.clientX - x0;
          if (Math.abs(dx) > 6) { if (k.setPointerCapture && !k.hasPointerCapture(e.pointerId)) try { k.setPointerCapture(e.pointerId); } catch (x) {} k.style.transform = 'translateX(' + dx + 'px)'; k.style.opacity = String(Math.max(.2, 1 - Math.abs(dx) / 260)); }
        });
        function los() {
          if (x0 == null) return;
          x0 = null; k.style.transition = '';
          if (Math.abs(dx) > 90) { k.style.transform = 'translateX(' + (dx > 0 ? 120 : -120) + '%)'; sluit(); }
          else { k.style.transform = ''; k.style.opacity = ''; }
        }
        k.addEventListener('pointerup', los); k.addEventListener('pointercancel', los);
        k.querySelector('.verslagje__link').addEventListener('click', function (e) { if (Math.abs(dx) > 6) e.preventDefault(); });
        var greep = document.getElementById('hud-greep');
        hud.insertBefore(k, greep ? greep.nextSibling : hud.firstChild);
      });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', liveKaartje); else liveKaartje();

  return { laad: laad, blok: blok, knop: knop, schrijf: schrijf, dag: dag, dagenVan: dagenVan, anker: anker, naarAnker: naarAnker };
})();
