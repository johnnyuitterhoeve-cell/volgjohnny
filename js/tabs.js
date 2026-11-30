/* Volg Johnny — tabbladen bovenin: alleen het gekozen onderdeel staat in beeld (standaard Live) */
(function () {
  var namen = ['live', 'ritten', 'reizen', 'telefoon'];
  var links = document.querySelectorAll('#tabs a[data-tab]');
  function kies(naam, scroll) {
    if (namen.indexOf(naam) < 0) naam = 'live';
    document.body.setAttribute('data-tab', naam);
    Array.prototype.forEach.call(links, function (a) {
      if (a.getAttribute('data-tab') === naam) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    if (scroll) window.scrollTo(0, 0);
    if (naam === 'live' && window.VJKaart) setTimeout(function () { VJKaart.invalidateSize(); }, 0);
  }
  function uitHash() { return (location.hash || '#live').slice(1); }
  window.addEventListener('hashchange', function () { kies(uitHash(), true); });
  kies(uitHash(), false);
  window.scrollTo(0, 0);
})();
