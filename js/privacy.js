/* Volg Johnny — privacyzone rond huis.
 * privacy.json (gemaakt door de Pi) is een cirkel van 800 m waarvan het middelpunt een willekeurig stukje
 * naast het huis ligt. Alles binnen die cirkel tonen we niet: geen spoor, geen stip, geen 'laatst gezien'.
 * Zolang privacy.json nog niet geladen is, verbergen we voor de zekerheid alles.
 */
window.VJPrivacy = (function () {
  var cirkel = null, geladen = false;
  var klaar = fetch('privacy.json', { cache: 'no-cache' })
    .then(function (a) { return a.ok ? a.json() : null; })
    .catch(function () { return null; })
    .then(function (j) { cirkel = j && j.straal ? j : null; geladen = true; });

  function binnen(p) {
    if (!p) return true;
    if (!geladen) return true;
    if (!cirkel) return false;
    var la = p.lat != null ? p.lat : p[0], ln = p.lng != null ? p.lng : p[1];
    var x = (ln - cirkel.lng) * 111320 * Math.cos((la + cirkel.lat) * Math.PI / 360);
    var y = (la - cirkel.lat) * 111320;
    return Math.sqrt(x * x + y * y) < cirkel.straal;
  }

  // [p, p, null, p, p] of punten in de zone → [[p, p], [p, p]] (alleen wat getoond mag worden)
  function stukken(pts) {
    var uit = [], stuk = [];
    (pts || []).forEach(function (p) {
      if (p && !binnen(p)) stuk.push(p);
      else { if (stuk.length) uit.push(stuk); stuk = []; }
    });
    if (stuk.length) uit.push(stuk);
    return uit;
  }

  function laatsteZichtbaar(pts) {
    for (var i = (pts || []).length - 1; i >= 0; i--) if (pts[i] && !binnen(pts[i])) return pts[i];
    return null;
  }

  // Vlak bij de zone (tot 400 m buiten de rand): voor oude ritten zonder 'eindThuis' in het archief
  function vlakbij(p) {
    if (!p || !cirkel) return false;
    var la = p.lat != null ? p.lat : p[0], ln = p.lng != null ? p.lng : p[1];
    var x = (ln - cirkel.lng) * 111320 * Math.cos((la + cirkel.lat) * Math.PI / 360), y = (la - cirkel.lat) * 111320;
    return Math.sqrt(x * x + y * y) < cirkel.straal + 1500;
  }

  return { klaar: klaar, binnen: binnen, stukken: stukken, laatsteZichtbaar: laatsteZichtbaar, vlakbij: vlakbij };
})();
