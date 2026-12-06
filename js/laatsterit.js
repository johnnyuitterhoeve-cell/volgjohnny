/* Volg Johnny — rijdt Johnny niet, dan toont de balk onderin zijn laatste rit met de foto's */
(function () {
  var vak = document.getElementById('laatste-rit'), held = document.getElementById('live');
  if (!vak || !held || !window.VJKaart || !window.VJFotoboek) return;
  var fotoboek = VJFotoboek.maak(null, document.getElementById('laatste-rit-fotos'));   // rit klaar: geen rondjes op de live kaart (wel op de ritpagina)
  function ritTitel(r) {                       // eigen titel, anders de herkende route (vast rondje, geplande route), anders null
    if (r.titel) return r.titel;
    var g = (r.routes || []).slice().sort(function (a, b) { return (b.pct || 0) - (a.pct || 0); })[0];
    return g && g.titel ? g.titel + (g.dag ? ' (dag ' + g.dag + ')' : '') : null;
  }
  var datumFmt = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Amsterdam' });
  function komma(x) { return x.toFixed(1).replace('.', ','); }
  function tijd(sec) { var u = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60); return u + ':' + (m < 10 ? '0' : '') + m; }
  var geladen = null, aan = false;

  function laad() {
    fetch('archief/ritten.json', { cache: 'no-store' })
      .then(function (a) { return a.ok ? a.json() : []; })
      .then(function (ritten) {
        var r = ritten[0];
        if (!r || !aan) return;
        var datum = datumFmt.format(new Date(r.start));
        datum = datum.charAt(0).toUpperCase() + datum.slice(1);
        document.getElementById('laatste-rit-datum').textContent = ritTitel(r) || datum;
        var lopen = r.soort === 'lopen';
        vak.querySelector('.laatste-rit__label').textContent = lopen ? 'Laatste loop 🏃' : 'Laatste rit';
        var delen = (ritTitel(r) ? [datum] : []).concat([komma(r.afstand / 1000) + ' km', tijd(r.rijtijd) + (lopen ? ' looptijd' : ' rijtijd')]);
        if (r.rijtijd > 0) delen.push(komma((r.afstand / 1000) / (r.rijtijd / 3600)) + ' km/u gem.');
        if (r.club) delen.push('met TCA');
        document.getElementById('laatste-rit-cijfers').textContent = delen.join(' · ');
        document.getElementById('laatste-rit-link').href = 'rit.html?id=' + encodeURIComponent(r.id);
        if (window.VJVerslag) VJVerslag.laad().then(function (alle) {        // met verslag: label erbij, link naar het verslag
          var d = VJVerslag.dagenVan(r.start, r.eind).filter(function (x) { return alle[x]; }).pop();
          var el = document.getElementById('laatste-rit-datum'), oud = el.querySelector('.rit__label--verslag');
          if (oud) oud.remove();
          if (!d) return;
          var l = document.createElement('span'); l.className = 'rit__label rit__label--verslag'; l.textContent = 'Verslag';
          el.appendChild(l);
          document.getElementById('laatste-rit-link').href = 'rit.html?id=' + encodeURIComponent(r.id) + '#' + VJVerslag.anker(d);
        });
        vak.hidden = false;
        if (geladen !== r.id) { geladen = r.id; return fotoboek.laad(r.sessies || [], r.start, r.eind); }
      })
      .catch(function () {});
  }
  function kijk() {
    var rust = held.dataset.staat === 'rust';
    if (rust === aan) return;
    aan = rust;
    if (rust) laad();
    else { vak.hidden = true; geladen = null; fotoboek.laad([]); }   // hij rijdt weer: alleen live
  }
  new MutationObserver(kijk).observe(held, { attributes: true, attributeFilter: ['data-staat'] });
  kijk();
})();
