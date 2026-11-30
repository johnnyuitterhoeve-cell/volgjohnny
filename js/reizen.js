/* Volg Johnny — overzicht van reizen (uit reizen/reizen.json) */
(function () {
  var lijst = document.getElementById('reizenlijst');
  if (!lijst) return;
  function tekst(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
  function duizend(x) { return Math.round(x).toLocaleString('nl-NL'); }
  fetch('reizen/reizen.json', { cache: 'no-store' })
    .then(function (a) { if (!a.ok) throw new Error(a.status); return a.json(); })
    .then(function (reizen) {
      if (!reizen.length) { lijst.innerHTML = '<li class="rittenlijst__leeg">Nog geen reizen.</li>'; return; }
      lijst.innerHTML = reizen.map(function (r) {
        return '<li><a class="rit" href="route.html?reis=' + encodeURIComponent(r.naam) + '">' +
          '<svg class="rit__vorm" viewBox="0 0 100 100" aria-hidden="true"><path d="' + tekst(r.vorm || '') + '"/></svg>' +
          '<span><span class="rit__datum">' + tekst(r.titel) + '</span>' +
          '<span class="rit__meer">' + tekst((r.ondertitel ? r.ondertitel + ', ' : '') + r.dagen + ' dagen, ' + duizend(r.op) + ' hoogtemeters') + '</span></span>' +
          '<span class="rit__km">' + duizend(r.km) + '<small>km</small></span>' +
          '</a></li>';
      }).join('');
    })
    .catch(function () { lijst.innerHTML = '<li class="rittenlijst__leeg">Reizen konden niet geladen worden.</li>'; });
})();
