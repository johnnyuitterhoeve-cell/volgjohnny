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

  function blok(v, label) {
    var a = document.createElement('article');
    a.className = 'verslag';
    var alineas = String(v.tekst || '').split(/\n\s*\n|\n/).map(function (x) { return x.trim(); }).filter(Boolean);
    var wanneer = v.ms ? datumFmt.format(new Date(v.ms)).replace(/ om /, ', ') : '';
    a.innerHTML = (label ? '<p class="verslag__label">' + esc(label) + '</p>' : '') +
      (v.kop ? '<h2 class="verslag__kop">' + esc(v.kop) + '</h2>' : '') +
      alineas.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') +
      (wanneer ? '<p class="verslag__voet">Geschreven op ' + esc(wanneer) + '</p>' : '');
    return a;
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
    function tekstKnop() { k.textContent = o.verslag ? '✎ Verslag aanpassen' : '✎ Verslag schrijven'; }
    tekstKnop();
    k.addEventListener('click', function () {
      schrijf(o, function (nieuw) { o.verslag = nieuw; tekstKnop(); if (klaar) klaar(nieuw); });
    });
    vak.appendChild(k); plek.appendChild(vak);
    return vak;
  }

  return { laad: laad, blok: blok, knop: knop, schrijf: schrijf, dag: dag, dagenVan: dagenVan };
})();
