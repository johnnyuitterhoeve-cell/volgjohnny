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
    var delen = [(ritTitel(r) ? datum + ', vertrek ' : 'Vertrek ') + tijdFmt.format(start), tijd(r.rijtijd) + ' rijtijd'];
    if (gem) delen.push(gem);
    if (r.sessies && r.sessies.length > 1) delen.push('in ' + r.sessies.length + ' delen gereden');
    return '<li><a class="rit' + (r.club ? ' rit--tca' : '') + '" href="rit.html?id=' + encodeURIComponent(r.id) + '">' +
      '<svg class="rit__vorm" viewBox="0 0 100 100" aria-hidden="true"><path d="' + tekst(r.vorm || '') + '"/></svg>' +
      '<span><span class="rit__datum">' + tekst(ritTitel(r) || datum) + (nieuw ? '<span class="rit__label">Nu bezig</span>' : '') +
        (r.club ? '<span class="rit__label rit__label--tca">Met TCA</span>' : '') + '</span>' +
      '<span class="rit__meer">' + tekst(delen.join(', ')) + '</span></span>' +
      '<span class="rit__km">' + komma(r.afstand / 1000) + '<small>km</small></span>' +
      '</a></li>';
  }

  fetch('archief/ritten.json', { cache: 'no-store' })
    .then(function (a) { if (a.status === 404) return []; if (!a.ok) throw new Error(a.status); return a.json(); })
    .then(function (ritten) {
      lijst.innerHTML = ritten.length
        ? ritten.map(rij).join('')
        : '<li class="rittenlijst__leeg">Nog geen ritten bewaard. Na de eerste rit verschijnt hij hier vanzelf.</li>';
    })
    .catch(function () {
      lijst.innerHTML = '<li class="rittenlijst__leeg">De ritten konden niet geladen worden. Ververs de pagina om het opnieuw te proberen.</li>';
    });
})();
