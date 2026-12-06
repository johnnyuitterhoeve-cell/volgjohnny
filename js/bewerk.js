// Tekst bij een foto aanpassen, vanaf de site zelf. Alleen zichtbaar voor Johnny: op een toestel waar de
// inbox-sleutel van volgjohnny.nl/stuur/ bewaard is. De wijziging gaat via de privé inbox naar de Pi.
(function () {
  'use strict';
  var API = 'https://api.github.com/repos/johnnyuitterhoeve-cell/volgjohnny-inbox/contents/';

  function sleutel() { try { return localStorage.getItem('vj-inbox-sleutel') || ''; } catch (e) { return ''; } }

  function api(pad, methode, body) {
    return fetch(API + pad, {
      method: methode || 'GET', cache: 'no-store',
      headers: { 'Authorization': 'Bearer ' + sleutel(), 'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
  }

  function b64(s) { return btoa(unescape(encodeURIComponent(s))); }

  function id() {
    var d = new Date(), p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) +
      '-' + Math.random().toString(36).slice(2, 8);
  }

  function wachtOpPi(nr, klaar, poging) {
    poging = poging || 0;
    if (poging > 24) { klaar(null); return; }
    setTimeout(function () {
      api('uitslag/' + nr + '.json').then(function (r) { return r.ok ? r.json() : null; }).then(function (info) {
        if (!info) { wachtOpPi(nr, klaar, poging + 1); return; }
        var a = {};
        try { a = JSON.parse(decodeURIComponent(escape(atob(String(info.content || '').replace(/\s/g, ''))))); } catch (e) {}
        klaar(a);
        api('uitslag/' + nr + '.json', 'DELETE', { message: 'gelezen ' + nr, sha: info.sha }).catch(function () {});
      }).catch(function () { wachtOpPi(nr, klaar, poging + 1); });
    }, poging === 0 ? 8000 : 5000);
  }

  // Zet onder `plek` (bijv. het onderschrift in de grote weergave) een knop "Tekst aanpassen" voor foto `f`.
  // `klaar(f)` wordt aangeroepen zodra f.tekst is veranderd, zodat de pagina hem opnieuw kan tonen.
  function zetIn(plek, f, klaar, weg) {
    var oud = plek.querySelector('.bewerk');
    if (oud) oud.remove();
    var dlg = plek.closest('dialog');
    if (dlg) dlg.classList.remove('lichtbak--bewerk');
    if (!sleutel() || !f || !f.bestand) return;
    var vak = document.createElement('div');
    vak.className = 'bewerk';
    var knop = document.createElement('button');
    knop.type = 'button'; knop.className = 'bewerk__knop';
    knop.textContent = f.tekst ? '✎ Tekst aanpassen' : '✎ Tekst toevoegen';
    vak.appendChild(knop);
    var wegKnop = document.createElement('button');
    wegKnop.type = 'button'; wegKnop.className = 'bewerk__knop bewerk__knop--weg';
    wegKnop.textContent = '🗑 Verwijderen';
    vak.appendChild(document.createTextNode(' '));
    vak.appendChild(wegKnop);
    plek.appendChild(vak);
    wegKnop.addEventListener('click', function () {
      if (!window.confirm('Deze foto van de site halen?')) return;
      var nr = id();
      wegKnop.disabled = knop.disabled = true; wegKnop.textContent = 'Weghalen…';
      api('inbox/' + nr + '.json', 'PUT', {
        message: 'weg ' + nr,
        content: b64(JSON.stringify({ actie: 'weg', bestand: f.bestand, verzonden: Date.now() }))
      }).then(function (r) {
        if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'De sleutel werkt niet (meer).' : 'Weghalen lukte niet (fout ' + r.status + ').');
        if (weg) weg(f);
      }).catch(function (e) {
        wegKnop.disabled = knop.disabled = false; wegKnop.textContent = '🗑 Verwijderen';
        var m = document.createElement('p'); m.className = 'bewerk__melding';
        m.textContent = /fetch|network/i.test(e.message) ? 'Geen verbinding.' : e.message;
        vak.appendChild(m);
      });
    });
    knop.addEventListener('click', function () {
      vak.innerHTML = '<textarea class="bewerk__veld" rows="3" maxlength="500" placeholder="Wat gebeurde hier?"></textarea>' +
        '<div class="bewerk__rij"><button type="button" class="bewerk__knop bewerk__knop--vol">Opslaan</button>' +
        '<button type="button" class="bewerk__knop">Annuleren</button></div><p class="bewerk__melding" hidden></p>';
      var veld = vak.querySelector('textarea'), knoppen = vak.querySelectorAll('button'), melding = vak.querySelector('p');
      veld.value = f.tekst || '';
      if (dlg) dlg.classList.add('lichtbak--bewerk');            // foto kleiner, zodat de knoppen in beeld blijven
      // pijltjes en vegen in het tekstvak niet doorgeven aan de fotoviewer
      ['keydown', 'pointerdown', 'pointerup'].forEach(function (t) { veld.addEventListener(t, function (e) { e.stopPropagation(); }); });
      veld.focus();
      knoppen[1].addEventListener('click', function () { zetIn(plek, f, klaar, weg); });
      knoppen[0].addEventListener('click', function () {
        var tekst = veld.value.trim(), nr = id();
        knoppen[0].disabled = true; knoppen[0].textContent = 'Opslaan…';
        api('inbox/' + nr + '.json', 'PUT', {
          message: 'tekst ' + nr,
          content: b64(JSON.stringify({ actie: 'tekst', bestand: f.bestand, tekst: tekst, verzonden: Date.now() }))
        }).then(function (r) {
          if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'De sleutel werkt niet (meer).' : 'Opslaan lukte niet (fout ' + r.status + ').');
          var vorige = f.tekst;
          f.tekst = tekst;
          if (klaar) klaar(f);
          zetIn(plek, f, klaar, weg);
          var nieuw = plek.querySelector('.bewerk');
          var m = document.createElement('p'); m.className = 'bewerk__melding';
          m.textContent = 'Opgeslagen. Over een paar minuten ziet iedereen het.';
          if (nieuw) nieuw.appendChild(m);
          wachtOpPi(nr, function (a) {
            if (a && a.ok === false) {
              f.tekst = vorige; if (klaar) klaar(f);
              m.textContent = a.tekst || 'De Pi kon de tekst niet opslaan.';
            }
          });
        }).catch(function (e) {
          knoppen[0].disabled = false; knoppen[0].textContent = 'Opslaan';
          melding.hidden = false; melding.textContent = /fetch|network/i.test(e.message) ? 'Geen verbinding.' : e.message;
        });
      });
    });
  }

  // Alleen voor Johnny: ronde camera-knop met een klein menu: sturen (stuurpagina) en delen op Instagram
  if (sleutel()) document.documentElement.classList.add('eigen');    // css: rustiger scherm op Johnny's telefoon
  if (document.getElementById('tabs') && sleutel() && !document.querySelector('.stuurknop')) {
    var knop = document.createElement('button');
    knop.type = 'button'; knop.className = 'stuurknop'; knop.setAttribute('aria-label', 'Menu: sturen of delen');
    knop.setAttribute('aria-expanded', 'false'); knop.setAttribute('aria-controls', 'stuurmenu');
    knop.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path fill="currentColor" d="M9 3 7.2 5H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3.2L15 3H9Zm3 5a5 5 0 1 1 0 10 5 5 0 0 1 0-10Zm0 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"/></svg>';
    var menu = document.createElement('div');
    menu.className = 'stuurmenu'; menu.id = 'stuurmenu'; menu.hidden = true;
    menu.innerHTML = '<a href="stuur/">Foto, video of route sturen</a><button type="button" data-verslag>Verslag van vandaag</button><button type="button" data-deel>Delen op Instagram</button><button type="button" data-loopklaar hidden>🏁 Klaar met lopen</button>';
    document.body.appendChild(knop); document.body.appendChild(menu);
    var deel = menu.querySelector('[data-deel]');
    function sluit() { menu.hidden = true; knop.setAttribute('aria-expanded', 'false'); }
    knop.addEventListener('click', function (e) {
      e.stopPropagation();
      var live = document.getElementById('deel-live');
      deel.textContent = live && !live.hidden ? 'Delen op Instagram (nu live)' : 'Laatste rit delen op Instagram';
      menu.querySelector('[data-loopklaar]').hidden = !(window.VJLoop && VJLoop.bezig());
      menu.hidden = !menu.hidden; knop.setAttribute('aria-expanded', String(!menu.hidden));
    });
    deel.addEventListener('click', function () {
      sluit();
      var live = document.getElementById('deel-live');
      if (live && !live.hidden) { live.click(); return; }       // tijdens de rit: plaatje met "Nu live"
      fetch('archief/ritten.json', { cache: 'no-cache' }).then(function (a) { return a.json(); }).then(function (l) {
        if (l && l[0]) location.href = 'rit.html?id=' + encodeURIComponent(l[0].id) + '&deel=1';
      }).catch(function () {});
    });
    menu.querySelector('[data-verslag]').addEventListener('click', function () {   // naar de nieuwste rit, schrijfvak open
      sluit();
      fetch('archief/ritten.json', { cache: 'no-cache' }).then(function (a) { return a.json(); }).then(function (l) {
        if (l && l[0]) location.href = 'rit.html?id=' + encodeURIComponent(l[0].id) + '&verslag=1';
      }).catch(function () {});
    });
    menu.querySelector('[data-loopklaar]').addEventListener('click', function () {   // hardlopen: melding van de site halen
      sluit();
      if (!window.VJLoop) return;
      var begon = VJLoop.begon();
      VJLoop.klaar();                                    // meteen weg op dit toestel
      fetch('https://volgjohnny-push.johnnyuitterhoeve.workers.dev/loop-klaar', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + sleutel() }, body: JSON.stringify({ begon: begon }) })
        .catch(function () {});
    });
    document.addEventListener('click', function (e) { if (!menu.hidden && !menu.contains(e.target)) sluit(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') sluit(); });
  }

  // Titel van een rit aanpassen (rit.html). Knop "✎ Titel aanpassen" in `plek`; klaar(titel) na antwoord van de Pi.
  function titelKnop(plek, rit, klaar) {
    if (!sleutel() || !rit || !rit.id) return;
    var vak = document.createElement('div');
    vak.className = 'bewerk bewerk--licht';
    plek.appendChild(vak);
    function knopje() {
      vak.innerHTML = '<button type="button" class="bewerk__knop">✎ Titel aanpassen</button>';
      vak.firstChild.addEventListener('click', formulier);
    }
    function formulier() {
      vak.innerHTML = '<input class="bewerk__veld" type="text" maxlength="80" placeholder="Bijv. Rondje Veere met wind tegen">' +
        '<div class="bewerk__rij"><button type="button" class="bewerk__knop bewerk__knop--vol">Opslaan</button> ' +
        '<button type="button" class="bewerk__knop">Annuleren</button></div><p class="bewerk__melding" hidden></p>';
      var veld = vak.querySelector('input'), knoppen = vak.querySelectorAll('button'), melding = vak.querySelector('p');
      veld.value = rit.titel || ''; veld.focus();
      knoppen[1].addEventListener('click', knopje);
      function opslaan() {
        var titel = veld.value.trim(), nr = id();
        knoppen[0].disabled = knoppen[1].disabled = veld.disabled = true;
        melding.hidden = false; melding.textContent = 'Versturen…';
        api('inbox/' + nr + '.json', 'PUT', {
          message: 'rittitel ' + nr,
          content: b64(JSON.stringify({ actie: 'rittitel', rit: rit.id, titel: titel, verzonden: Date.now() }))
        }).then(function (r) {
          if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'De sleutel werkt niet (meer).' : 'Opslaan lukte niet (fout ' + r.status + ').');
          melding.textContent = 'Verstuurd. Even wachten op de Pi…';
          wachtOpPi(nr, function (a) {
            if (a && a.ok === false) { melding.textContent = a.tekst || 'Niet gelukt.'; knoppen[0].disabled = knoppen[1].disabled = veld.disabled = false; return; }
            rit.titel = titel; klaar(titel); knopje();
          });
        }).catch(function (e) {
          knoppen[0].disabled = knoppen[1].disabled = veld.disabled = false;
          melding.textContent = /fetch|network/i.test(e.message) ? 'Geen verbinding.' : e.message;
        });
      }
      knoppen[0].addEventListener('click', opslaan);
      veld.addEventListener('keydown', function (e) { if (e.key === 'Enter') opslaan(); });
    }
    knopje();
  }

  // Algemeen: een opdracht via de inbox naar de Pi. → Promise met het antwoord van de Pi ({ok, tekst}) of null (geen antwoord).
  function actie(meta, voortgang) {
    var nr = id();
    return api('inbox/' + nr + '.json', 'PUT', { message: meta.actie + ' ' + nr, content: b64(JSON.stringify(Object.assign({ verzonden: Date.now() }, meta))) })
      .then(function (r) {
        if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'De sleutel werkt niet (meer).' : 'Versturen lukte niet (fout ' + r.status + ').');
        if (voortgang) voortgang();
        return new Promise(function (klaar) { wachtOpPi(nr, klaar); });
      }, function () { throw new Error('Geen verbinding.'); });
  }

  // Strava-activiteiten die de ingebouwde browser via window.name meebracht (zie scripts/strava-browser.js) → Pi
  function stravaDoor() {
    var n = window.name || '';
    if (n.indexOf('vjstrava:') !== 0) return Promise.resolve({ ok: false, tekst: 'Geen Strava-gegevens meegekregen.' });
    window.name = '';
    if (!sleutel()) return Promise.resolve({ ok: false, tekst: 'Geen sleutel op dit toestel: vul hem één keer in op volgjohnny.nl/stuur/.' });
    var lijst; try { lijst = JSON.parse(n.slice(9)); } catch (e) { return Promise.resolve({ ok: false, tekst: 'Strava-gegevens onleesbaar.' }); }
    if (!lijst.length) return Promise.resolve({ ok: true, tekst: 'Strava: niets nieuws.' });
    return actie({ actie: 'strava', activiteiten: lijst }).then(function (a) { return a || { ok: false, tekst: 'De Pi antwoordt niet (nog niet).' }; },
      function (e) { return { ok: false, tekst: e.message }; });
  }

  window.VJBewerk = { zetIn: zetIn, titelKnop: titelKnop, actie: actie, stravaDoor: stravaDoor, actief: function () { return !!sleutel(); } };
})();
