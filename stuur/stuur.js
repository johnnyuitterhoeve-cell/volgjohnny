// Foto naar Volg Johnny — zet gedeelde foto's (of een GPX) in de privé inbox op GitHub.
// De Pi haalt ze daar op, zet ze online en schrijft een antwoord terug (uitslag/<id>.json).
(function () {
  'use strict';
  var REPO = 'johnnyuitterhoeve-cell/volgjohnny-inbox';
  var API = 'https://api.github.com/repos/' + REPO;
  var SLEUTEL = 'vj-inbox-sleutel';
  var BAK = 'vj-gedeeld';

  var $ = function (id) { return document.getElementById(id); };
  var items = [];          // {bestand, naam, type, tekstveld, status, el}
  var bezig = false;

  // ---------------------------------------------------------------- opslag (alleen op deze telefoon)
  function leesSleutel() { try { return localStorage.getItem(SLEUTEL) || ''; } catch (e) { return ''; } }
  function bewaarSleutel(s) { try { localStorage.setItem(SLEUTEL, s); return true; } catch (e) { return false; } }

  // ---------------------------------------------------------------- GitHub
  function api(pad, opties) {
    opties = opties || {};
    var kop = {
      'Authorization': 'Bearer ' + (opties.sleutel || leesSleutel()),
      'Accept': opties.ruw ? 'application/vnd.github.raw' : 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (opties.body) kop['Content-Type'] = 'application/json';
    return fetch(API + pad, {
      method: opties.methode || 'GET', headers: kop, cache: 'no-store',
      body: opties.body ? JSON.stringify(opties.body) : undefined
    });
  }

  function alsBase64(blob) {
    return new Promise(function (ok, fout) {
      var r = new FileReader();
      r.onload = function () { ok(String(r.result).split(',')[1] || ''); };
      r.onerror = function () { fout(r.error); };
      r.readAsDataURL(blob);
    });
  }

  function tekstBase64(s) {
    return btoa(unescape(encodeURIComponent(s)));
  }

  function zet(pad, inhoud, bericht) {
    return api('/contents/' + pad, { methode: 'PUT', body: { message: bericht, content: inhoud } }).then(function (r) {
      if (r.ok) return;
      if (r.status === 401 || r.status === 403) throw new Error('De sleutel werkt niet (meer). Tik onderaan op "Sleutel wijzigen".');
      if (r.status === 404) throw new Error('De inbox is niet gevonden. Klopt de sleutel?');
      if (r.status === 413 || r.status === 422) throw new Error('Dit bestand is te groot om te versturen.');
      throw new Error('Versturen lukte niet (fout ' + r.status + ').');
    });
  }

  // ---------------------------------------------------------------- sleutel
  function toonSleutel(aan) {
    $('sleutel-vak').hidden = !aan;
    $('stuur-vak').hidden = aan;
    $('sleutel-annuleer').hidden = !leesSleutel();
    $('sleutel-fout').hidden = true;
    if (aan) { $('sleutel').value = ''; $('sleutel').focus(); }
  }

  function fout(el, tekst) { el.textContent = tekst; el.hidden = !tekst; }

  $('sleutel-bewaar').addEventListener('click', function () {
    var s = $('sleutel').value.trim();
    var knop = this;
    if (!s) { fout($('sleutel-fout'), 'Plak eerst de sleutel.'); return; }
    knop.disabled = true; knop.textContent = 'Even controleren…';
    api('', { sleutel: s }).then(function (r) {
      if (r.ok) {
        if (!bewaarSleutel(s)) { fout($('sleutel-fout'), 'Deze browser kan niets bewaren (privévenster?). Open de app gewoon.'); return; }
        toonSleutel(false);
        laadZonder();
      } else if (r.status === 404) {
        fout($('sleutel-fout'), 'De sleutel kan niet bij de inbox. Heb je bij "Repository access" de inbox gekozen?');
      } else {
        fout($('sleutel-fout'), 'Deze sleutel werkt niet. Kijk of je hem helemaal hebt gekopieerd.');
      }
    }).catch(function () {
      fout($('sleutel-fout'), 'Geen verbinding. Probeer het zo nog eens.');
    }).then(function () { knop.disabled = false; knop.textContent = 'Bewaren'; });
  });
  $('sleutel-annuleer').addEventListener('click', function () { toonSleutel(false); });
  $('sleutel-wijzig').addEventListener('click', function () { toonSleutel(true); });

  // ---------------------------------------------------------------- lijst met foto's
  function isGpx(naam) { return /\.gpx$/i.test(naam || ''); }

  function voegToe(bestand, naam, type, tekst) {
    naam = naam || bestand.name || 'foto.jpg';
    type = type || bestand.type || '';
    var el = document.createElement('div');
    el.className = 'item';
    var beeld;
    if (/^image\//.test(type)) {
      beeld = document.createElement('img');
      beeld.src = URL.createObjectURL(bestand);
      beeld.alt = '';
    } else {
      beeld = document.createElement('div');
      beeld.textContent = isGpx(naam) ? 'GPX' : 'BESTAND';
    }
    beeld.className = 'item__beeld';
    var rechts = document.createElement('div');
    var naamEl = document.createElement('p');
    naamEl.className = 'item__naam';
    naamEl.textContent = naam + ' · ' + grootte(bestand.size);
    var veld = document.createElement('textarea');
    veld.className = 'veld';
    veld.placeholder = isGpx(naam) ? 'Geen tekst nodig' : 'Tekstje bij de foto (mag leeg)';
    veld.value = tekst || '';
    if (isGpx(naam)) veld.hidden = true;
    var weg = document.createElement('button');
    weg.type = 'button'; weg.className = 'item__weg'; weg.textContent = 'Niet versturen';
    var status = document.createElement('p');
    status.className = 'item__status'; status.hidden = true;
    rechts.appendChild(naamEl); rechts.appendChild(veld); rechts.appendChild(weg); rechts.appendChild(status);
    el.appendChild(beeld); el.appendChild(rechts);
    $('lijst').appendChild(el);
    var item = { bestand: bestand, naam: naam, type: type, veld: veld, statusEl: status, weg: weg, el: el, klaar: false };
    weg.addEventListener('click', function () {
      items = items.filter(function (x) { return x !== item; });
      el.remove();
      werkBij();
    });
    items.push(item);
    werkBij();
  }

  function grootte(n) {
    if (!n && n !== 0) return '';
    return n > 1e6 ? (n / 1e6).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' kB';
  }

  function werkBij() {
    var open = items.filter(function (x) { return !x.klaar; }).length;
    var v = $('verstuur');
    v.hidden = !open;
    v.disabled = bezig;
    v.textContent = bezig ? 'Bezig met versturen…' : (open === 1 ? 'Versturen' : open + ' versturen');
    $('kies-tip').hidden = items.length > 0;
    document.querySelector('label[for="kies"]').textContent = items.length ? 'Nog meer kiezen' : "Foto's kiezen";
  }

  function zetStatus(item, soort, tekst) {
    item.statusEl.hidden = false;
    item.statusEl.className = 'item__status item__status--' + soort;
    item.statusEl.textContent = tekst;
  }

  $('kies').addEventListener('change', function () {
    Array.prototype.forEach.call(this.files || [], function (f) { voegToe(f); });
    this.value = '';
  });

  // ---------------------------------------------------------------- versturen
  function nieuwId() {
    var d = new Date(), p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) +
      '-' + Math.random().toString(36).slice(2, 8);
  }

  function extensie(naam, type) {
    var m = /\.([a-z0-9]{1,5})$/i.exec(naam || '');
    if (m) return m[1].toLowerCase();
    if (/png/.test(type)) return 'png';
    if (/heic|heif/.test(type)) return 'heic';
    if (/webp/.test(type)) return 'webp';
    return 'jpg';
  }

  function stuurEen(item) {
    var id = nieuwId();
    item.weg.hidden = true;
    item.veld.readOnly = true;
    zetStatus(item, 'bezig', 'Versturen…');
    return alsBase64(item.bestand).then(function (b64) {
      return zet('inbox/' + id + '.' + extensie(item.naam, item.type), b64, 'bestand ' + id);
    }).then(function () {
      var meta = { naam: item.naam, tekst: item.veld.value.trim(), verzonden: Date.now(), type: item.type };
      return zet('inbox/' + id + '.json', tekstBase64(JSON.stringify(meta)), 'bericht ' + id);
    }).then(function () {
      item.klaar = true;
      zetStatus(item, 'bezig', 'Verstuurd. Wachten tot de Pi hem online zet…');
      wachtOpAntwoord(id, function (antwoord) {
        if (antwoord && !/zonder plek/.test(antwoord.tekst)) zetStatus(item, antwoord.ok ? 'goed' : 'fout', antwoord.tekst);
        else if (antwoord) {
          zetStatus(item, 'goed', antwoord.tekst.replace(/ \(zonder plek[^)]*\)/, '') + '\nEr zat geen GPS in. Over een minuut kun je hieronder zelf de plek aantikken.');
          setTimeout(laadZonder, 60000); setTimeout(laadZonder, 150000);
        }
        else zetStatus(item, 'goed', 'Verstuurd. De Pi zet hem online zodra hij hem ophaalt.');
      });
    }).catch(function (e) {
      item.weg.hidden = false;
      item.veld.readOnly = false;
      zetStatus(item, 'fout', e && e.message && !/fetch|network/i.test(e.message) ? e.message : 'Geen verbinding. Probeer het zo nog eens.');
      throw e;
    });
  }

  function wachtOpAntwoord(id, klaar, poging) {
    poging = poging || 0;
    if (poging > 36) { klaar(null); return; }            // ~3 minuten
    setTimeout(function () {
      api('/contents/uitslag/' + id + '.json').then(function (r) {
        if (r.status === 404) return null;
        if (!r.ok) throw new Error('fout ' + r.status);
        return r.json();
      }).then(function (info) {
        if (!info) { wachtOpAntwoord(id, klaar, poging + 1); return; }
        var tekst = '';
        try { tekst = decodeURIComponent(escape(atob(String(info.content || '').replace(/\s/g, '')))); } catch (e) {}
        var antwoord = {};
        try { antwoord = JSON.parse(tekst); } catch (e) {}
        klaar({ tekst: antwoord.tekst || 'Ontvangen.', ok: antwoord.ok !== false });
        api('/contents/uitslag/' + id + '.json', { methode: 'DELETE', body: { message: 'gelezen ' + id, sha: info.sha } }).catch(function () {});
      }).catch(function () { wachtOpAntwoord(id, klaar, poging + 1); });
    }, poging === 0 ? 8000 : 5000);
  }

  $('verstuur').addEventListener('click', function () {
    if (bezig) return;
    var open = items.filter(function (x) { return !x.klaar; });
    if (!open.length) return;
    bezig = true; werkBij(); fout($('stuur-fout'), '');
    open.reduce(function (keten, item) {
      return keten.then(function () { return stuurEen(item); });
    }, Promise.resolve()).catch(function () {
      fout($('stuur-fout'), 'Niet alles is verstuurd. Tik nog eens op Versturen om het opnieuw te proberen.');
    }).then(function () { bezig = false; werkBij(); });
  });

  $('laatste-weg').addEventListener('click', function () {
    if (!confirmeer()) return;
    var id = nieuwId();
    var knop = this;
    knop.disabled = true;
    fout($('stuur-fout'), '');
    zet('inbox/' + id + '.json', tekstBase64(JSON.stringify({ tekst: 'verwijder laatste foto', verzonden: Date.now() })), 'bericht ' + id)
      .then(function () {
        knop.textContent = 'Bezig met weghalen…';
        wachtOpAntwoord(id, function (antwoord) {
          knop.disabled = false;
          knop.textContent = 'Laatste foto weghalen';
          fout($('stuur-fout'), antwoord ? antwoord.tekst : 'Verstuurd. De Pi haalt hem weg zodra hij het bericht ophaalt.');
          $('stuur-fout').style.background = antwoord && antwoord.ok ? '#E5F0E8' : '';
          $('stuur-fout').style.color = antwoord && antwoord.ok ? '#1F5130' : '';
        });
      })
      .catch(function (e) { knop.disabled = false; fout($('stuur-fout'), e.message || 'Geen verbinding.'); });
  });

  function confirmeer() {
    // Een gewone bevestiging; zo haal je niet per ongeluk een foto weg.
    return window.confirm('De laatst geplaatste foto weer van de site halen?');
  }

  // ---------------------------------------------------------------- reisfoto's zonder plek: zelf aantikken
  var gedaan = {};                                   // deze sessie al een plek gegeven
  function laadZonder() {
    fetch('../reizen/reizen.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : []; }).then(function (reizen) {
      return Promise.all((reizen || []).map(function (reis) {
        return fetch('../fotos/' + encodeURIComponent(reis.naam) + '.json', { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.json() : { fotos: [] }; })
          .then(function (d) {
            return (d.fotos || []).filter(function (f) { return f.lat == null && !gedaan[f.bestand]; })
              .map(function (f) { f.reis = reis; return f; });
          }).catch(function () { return []; });
      }));
    }).then(function (lijsten) {
      var fotos = [].concat.apply([], lijsten || []);
      var vak = $('zonder-lijst');
      vak.textContent = '';
      fotos.forEach(function (f) {
        var knop = document.createElement('button');
        knop.type = 'button';
        var img = document.createElement('img');
        img.src = '../' + f.klein; img.alt = '';
        knop.appendChild(img);
        knop.appendChild(document.createTextNode('Dag ' + f.dag + (f.tekst ? ' · ' + f.tekst : '')));
        knop.addEventListener('click', function () { openPlekker(f); });
        vak.appendChild(knop);
      });
      $('zonder-vak').hidden = !fotos.length;
    }).catch(function () {});
  }

  var plek = { kaart: null, lijn: null, stip: null, foto: null, punt: null };
  function openPlekker(f) {
    if (!window.L) { fout($('stuur-fout'), 'De kaart is nog niet geladen. Probeer het zo nog eens.'); return; }
    plek.foto = f; plek.punt = null;
    $('plekker-foto').src = '../' + f.klein;
    $('plekker-titel').textContent = f.reis.titel + ' · dag ' + f.dag;
    $('plekker-tip').textContent = 'Tik op de route waar je de foto maakte.';
    $('plekker-bewaar').disabled = true;
    $('plekker').hidden = false;
    document.body.style.overflow = 'hidden';
    if (!plek.kaart) {
      plek.kaart = L.map('plekker-kaart', { zoomControl: true });
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
      }).addTo(plek.kaart);
      plek.kaart.on('click', function (e) { kiesPunt(e.latlng); });
    }
    plek.kaart.invalidateSize();
    fetch('../reizen/' + encodeURIComponent(f.reis.naam) + '.json', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      var dag = (d.dagen || [])[f.dag - 1];
      if (!dag) return;
      plek.punten = dag.punten;
      if (plek.lijn) plek.lijn.remove();
      if (plek.stip) { plek.stip.remove(); plek.stip = null; }
      plek.lijn = L.polyline(dag.punten.map(function (p) { return [p[0], p[1]]; }), { color: '#F0561D', weight: 5 }).addTo(plek.kaart);
      plek.lijn.on('click', function (e) { kiesPunt(e.latlng); });
      plek.kaart.invalidateSize();
      plek.kaart.fitBounds(plek.lijn.getBounds(), { padding: [24, 24] });
    }).catch(function () { $('plekker-tip').textContent = 'De route kon niet geladen worden.'; });
  }

  function kiesPunt(ll) {
    if (!plek.punten) return;
    var beste = null, besteA = Infinity;
    plek.punten.forEach(function (p) {
      var a = plek.kaart.distance(ll, [p[0], p[1]]);
      if (a < besteA) { besteA = a; beste = p; }
    });
    if (!beste) return;
    if (besteA > 2000) { $('plekker-tip').textContent = 'Tik wat dichter bij de oranje route.'; return; }
    plek.punt = beste;
    if (!plek.stip) plek.stip = L.circleMarker([beste[0], beste[1]], { radius: 10, color: '#123B46', weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(plek.kaart);
    else plek.stip.setLatLng([beste[0], beste[1]]);
    $('plekker-tip').textContent = 'Km ' + Math.round(beste[3]) + (beste[2] != null ? ' · ' + Math.round(beste[2]) + ' m hoog' : '') + '. Klopt het? Tik op Opslaan.';
    $('plekker-bewaar').disabled = false;
  }

  function sluitPlekker() { $('plekker').hidden = true; document.body.style.overflow = ''; }
  $('plekker-terug').addEventListener('click', sluitPlekker);
  $('plekker-bewaar').addEventListener('click', function () {
    var f = plek.foto, p = plek.punt, knop = this;
    if (!f || !p) return;
    var id = nieuwId();
    knop.disabled = true; knop.textContent = 'Opslaan…';
    zet('inbox/' + id + '.json', tekstBase64(JSON.stringify({ actie: 'plek', reis: f.reis.naam, bestand: f.bestand, lat: p[0], lng: p[1], verzonden: Date.now() })), 'plek ' + id)
      .then(function () {
        gedaan[f.bestand] = true;
        sluitPlekker();
        laadZonder();
        fout($('stuur-fout'), 'Plek verstuurd. Even wachten op de Pi…');
        wachtOpAntwoord(id, function (antwoord) {
          var goed = !antwoord || antwoord.ok;
          if (!goed) delete gedaan[f.bestand];
          fout($('stuur-fout'), antwoord ? antwoord.tekst : 'Verstuurd. De Pi zet de plek op de kaart zodra hij het bericht ophaalt.');
          $('stuur-fout').style.background = goed ? '#E5F0E8' : '';
          $('stuur-fout').style.color = goed ? '#1F5130' : '';
          if (!goed) laadZonder();
        });
      })
      .catch(function (e) { $('plekker-tip').textContent = e.message || 'Geen verbinding.'; })
      .then(function () { knop.disabled = false; knop.textContent = 'Opslaan'; });
  });

  // ---------------------------------------------------------------- gedeeld via "Delen → Stuur foto"
  function haalGedeeld() {
    if (!/[?&]gedeeld=1/.test(location.search) || !('caches' in window)) return Promise.resolve();
    history.replaceState(null, '', location.pathname);
    return caches.open(BAK).then(function (bak) {
      return bak.match(new URL('gedeeld/lijst', location.href).href).then(function (r) {
        if (!r) return;
        return r.json().then(function (info) {
          var stap = Promise.resolve();
          (info.lijst || []).forEach(function (x, i) {
            stap = stap.then(function () {
              return bak.match(x.sleutel).then(function (antw) {
                if (!antw) return;
                return antw.blob().then(function (blob) { voegToe(blob, x.naam, x.type, i === 0 ? info.tekst : ''); });
              });
            });
          });
          return stap;
        });
      }).then(function () { return caches.delete(BAK); });
    }).catch(function () {});
  }

  // ---------------------------------------------------------------- start
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('../sw.js').catch(function () {});
  }
  toonSleutel(!leesSleutel());
  if (leesSleutel()) laadZonder();
  haalGedeeld().then(werkBij);
})();
