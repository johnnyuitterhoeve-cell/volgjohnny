/* Volg Johnny — rijdt Johnny vandaag met de club (TCA)?
 * club.json komt van de knop "Ik rijd met de club (TCA)" op de stuurpagina (of het berichtje "tca aan").
 * Staat hij vandaag aan: site in clubblauw, "Volg TCA" en "TCA is onderweg". Geldt alleen die dag. */
(function () {
  var TCA = '#2f27d3';
  var aan = false;
  function vandaag() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(new Date());   // 2026-12-02
  }
  function zet(nieuw) {
    if (nieuw === aan) return;
    aan = nieuw;
    document.documentElement.classList.toggle('tca', aan);
    var merk = document.querySelector('.merk span');
    if (merk) merk.textContent = aan ? 'Volg TCA' : 'Volg Johnny';
    var kleur = document.querySelector('meta[name="theme-color"]');
    if (kleur) kleur.content = aan ? TCA : '#123B46';
    document.dispatchEvent(new CustomEvent('vjclub', { detail: aan }));
  }
  function kijk() {
    fetch('club.json?t=' + Date.now(), { cache: 'no-store' })
      .then(function (a) { return a.ok ? a.json() : null; })
      .then(function (c) { zet(!!(c && c.club && c.datum === vandaag())); })
      .catch(function () {});
  }
  window.VJClub = {
    aan: function () { return aan; },
    kleur: TCA,
    naam: function (tekst) { return aan ? tekst.replace(/^Johnny\b/, 'TCA') : tekst; }
  };
  kijk();
  setInterval(kijk, 2 * 60000);
})();
