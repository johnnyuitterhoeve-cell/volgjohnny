/* Volg Johnny — overzicht van eerdere ritten (uit archief/ritten.json) */
(function () {
  var lijst = document.getElementById('rittenlijst');
  if (!lijst) return;

  var datumFmt = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Amsterdam' });
  var jaarFmt = new Intl.DateTimeFormat('nl-NL', { year: 'numeric', timeZone: 'Europe/Amsterdam' });
  var tijdFmt = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', hourCycle: 'h23', minute: '2-digit', timeZone: 'Europe/Amsterdam' });

  function tijd(sec) {
    var u = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
    return u + ':' + (m < 10 ? '0' : '') + m;
  }
  function komma(x) { return x.toFixed(1).replace('.', ','); }
  function tekst(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

  function ritTitel(r) {                       // eigen titel, anders de herkende route (vast rondje, geplande route), anders null
    if (r.titel) return r.titel;
    var g = (r.routes || []).slice().sort(function (a, b) { return (b.pct || 0) - (a.pct || 0); })[0];
    return g && g.titel ? g.titel + (g.dag ? ' (dag ' + g.dag + ')' : '') : null;
  }
  function rij(r) {
    var start = new Date(r.start);
    var datum = datumFmt.format(start);
    datum = datum.charAt(0).toUpperCase() + datum.slice(1);
    if (jaarFmt.format(start) !== jaarFmt.format(new Date())) datum += ' ' + jaarFmt.format(start);
    var gem = r.rijtijd > 0 ? komma((r.afstand / 1000) / (r.rijtijd / 3600)) + ' km/u gem.' : '';
    var nieuw = Date.now() - r.eind < 10 * 60 * 1000;
    var lopen = r.soort === 'lopen';
    var delen = [(ritTitel(r) ? datum + ', vertrek ' : 'Vertrek ') + tijdFmt.format(start), tijd(r.rijtijd) + (lopen ? ' looptijd' : ' rijtijd')];
    if (gem) delen.push(gem);
    if (r.sessies && r.sessies.length > 1) delen.push('in ' + r.sessies.length + ' delen gereden');
    return '<li><a class="rit' + (r.club ? ' rit--tca' : '') + (lopen ? ' rit--loop' : '') + '" href="rit.html?id=' + encodeURIComponent(r.id) + '">' +
      '<svg class="rit__vorm" viewBox="0 0 100 100" aria-hidden="true"><path d="' + tekst(r.vorm || '') + '"/></svg>' +
      '<span><span class="rit__datum">' + (lopen ? '<span class="rit__soort" aria-label="Hardlopen">🏃</span>' : '') + tekst(ritTitel(r) || datum) + (nieuw ? '<span class="rit__label">Nu bezig</span>' : '') +
        (r.club ? '<span class="rit__label rit__label--tca">Met TCA</span>' : '') +
        (heeftVerslag(r) ? '<span class="rit__label rit__label--verslag">Verslag</span>' : '') + '</span>' +
      '<span class="rit__meer">' + tekst(delen.join(', ')) + '</span></span>' +
      '<span class="rit__km">' + komma(r.afstand / 1000) + '<small>km</small></span>' +
      '</a></li>';
  }

  // Groeperen: deze maand open; eerdere maanden dichtgeklapt; eerdere jaren per jaar (met maanden erin)
  var maandFmt = new Intl.DateTimeFormat('nl-NL', { month: 'long', timeZone: 'Europe/Amsterdam' });
  var sleutelFmt = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', timeZone: 'Europe/Amsterdam' });
  function samen(rs) {
    var km = rs.reduce(function (t, r) { return t + (r.afstand || 0); }, 0) / 1000;
    var l = rs.filter(function (r) { return r.soort === 'lopen'; }).length, f = rs.length - l;
    var wat = soort === 'lopen' ? l + (l === 1 ? ' loop' : ' loopjes') : soort === 'fietsen' || !l ? f + (f === 1 ? ' rit' : ' ritten')
      : (f ? f + (f === 1 ? ' rit' : ' ritten') + ', ' : '') + l + (l === 1 ? ' loop' : ' loopjes');
    return wat + ' · ' + Math.round(km).toLocaleString('nl-NL') + ' km';
  }
  function groepeer(ritten, sleutel) {         // behoudt de volgorde (nieuwste eerst)
    var g = [], laatst = null;
    ritten.forEach(function (r) {
      var k = sleutel(r);
      if (!laatst || laatst.k !== k) g.push(laatst = { k: k, ritten: [] });
      laatst.ritten.push(r);
    });
    return g;
  }
  function blok(titel, rs, binnen) {
    return '<li class="rittengroep"><details><summary><span class="rittengroep__naam">' + tekst(titel) + '</span>' +
      '<span class="rittengroep__samen">' + samen(rs) + '</span></summary>' +
      '<ol class="rittenlijst rittenlijst--binnen">' + binnen + '</ol></details></li>';
  }
  function maandNaam(r) { var m = maandFmt.format(new Date(r.start)); return m.charAt(0).toUpperCase() + m.slice(1); }
  function toon(ritten) {
    var nu = new Date(), dezeMaand = sleutelFmt.format(nu), ditJaar = jaarFmt.format(nu);
    return groepeer(ritten, function (r) { return jaarFmt.format(new Date(r.start)); }).map(function (jaar) {
      var maanden = groepeer(jaar.ritten, function (r) { return sleutelFmt.format(new Date(r.start)); });
      var html = maanden.map(function (m) {
        if (m.k === dezeMaand) return m.ritten.map(rij).join('');          // deze maand: gewoon in de lijst
        return blok(maandNaam(m.ritten[0]), m.ritten, m.ritten.map(rij).join(''));
      }).join('');
      return jaar.k === ditJaar ? html : blok(jaar.k, jaar.ritten, html);
    }).join('');
  }

  // keuze Alles / Fietsen / Hardlopen (onthouden op dit toestel)
  var alle = [], soort = '';
  try { soort = localStorage.getItem('vj-archief-soort') || ''; } catch (e) {}
  var knoppen = [].slice.call(document.querySelectorAll('.soortkeuze [data-soort]'));
  function zetKnoppen() { knoppen.forEach(function (k) { k.setAttribute('aria-pressed', String(k.dataset.soort === soort)); }); }
  knoppen.forEach(function (k) { k.addEventListener('click', function () {
    soort = k.dataset.soort; try { localStorage.setItem('vj-archief-soort', soort); } catch (e) {}
    zetKnoppen(); teken();
  }); });
  zetKnoppen();
  function teken() {
    var rs = alle.filter(function (r) { return !soort || (r.soort || 'fietsen') === soort; });
    lijst.innerHTML = rs.length ? toon(rs)
      : '<li class="rittenlijst__leeg">' + (alle.length ? (soort === 'lopen' ? 'Nog geen loopjes.' : 'Nog geen ritten.') : 'Nog niets bewaard.') + '</li>';
  }

  var verslagen = {};
  function heeftVerslag(r) {
    return !!window.VJVerslag && VJVerslag.dagenVan(r.start, r.eind).some(function (d) { return verslagen[d]; });
  }
  Promise.all([
    fetch('archief/ritten.json', { cache: 'no-store' })
      .then(function (a) { if (a.status === 404) return []; if (!a.ok) throw new Error(a.status); return a.json(); }),
    window.VJVerslag ? VJVerslag.laad() : {}
  ])
    .then(function (x) {
      alle = x[0]; verslagen = x[1] || {};
      alle.sort(function (a, b) { return b.start - a.start; });
      teken();
    })
    .catch(function () {
      lijst.innerHTML = '<li class="rittenlijst__leeg">De ritten konden niet geladen worden. Ververs de pagina om het opnieuw te proberen.</li>';
    });
})();
