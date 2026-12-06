// Draait IN de ingebouwde browser, op https://www.strava.com/athlete/training (Johnny is daar ingelogd).
// Plak de hele inhoud in de JavaScript-tool en zet daarna in dezelfde aanroep:
//     await vjStrava(['2123…', …])      → lijst van compacte activiteiten (JSON-tekst)
//     vjStravaLijst()                    → de activiteiten op deze pagina: [{ id, sport, naam, datum }]
// Compact: per activiteit { id, type, naam, d: [[lat×1e5, lng×1e5, hoogte×10, sec], …] } met verschillen
// (eerste punt absoluut, daarna het verschil met het vorige punt); punten ≥ 5 m uit elkaar.
// Zo past een week aan activiteiten in een paar tientallen kB. scripts/strava.mjs leest dit in.
//
// Doorsturen (zonder bestanden): vjStravaDoor(await vjStrava([...])) zet de gegevens in window.name; navigeer daarna
// in hetzelfde tabblad naar https://volgjohnny.nl/ MET location.href = ... in de JavaScript-tool (niet met de navigatie-
// knop van de browser-tool: dan kan window.name leeg raken) en voer daar uit: await VJBewerk.stravaDoor()
// → de site stuurt ze met Johnny's sleutel naar zijn inbox; de Pi zet ze in het archief (scripts/strava.mjs).

function vjStravaLijst() {
  return [...document.querySelectorAll('table tbody tr')].map(tr => {
    const a = tr.querySelector('a[href^="https://www.strava.com/activities/"]');
    if (!a) return null;
    const td = [...tr.querySelectorAll('td')].map(x => x.innerText.trim());
    return { id: a.href.split('/').pop(), sport: td[0], datum: td[1], naam: a.textContent.trim() };
  }).filter(Boolean);
}

async function vjStrava(ids, info) {
  const uit = [];
  const lijst = vjStravaLijst();
  for (const id of ids) {
    const t = await fetch('/activities/' + id + '/export_gpx', { credentials: 'include' }).then(r => r.ok ? r.text() : '');
    if (!t) continue;
    const doc = new DOMParser().parseFromString(t, 'application/xml');
    const ruw = [...doc.getElementsByTagName('trkpt')].map(p => [
      +p.getAttribute('lat'), +p.getAttribute('lon'),
      +((p.getElementsByTagName('ele')[0] || {}).textContent || 0),
      Date.parse((p.getElementsByTagName('time')[0] || {}).textContent) || 0]).filter(p => p[3]);
    const pts = [];
    for (const p of ruw) {
      const v = pts[pts.length - 1];
      if (v) {
        const dx = (p[1] - v[1]) * 111320 * Math.cos(p[0] * Math.PI / 180), dy = (p[0] - v[0]) * 111320;
        if (Math.hypot(dx, dy) < 5 && p !== ruw[ruw.length - 1]) continue;
      }
      pts.push(p);
    }
    const d = []; let vor = [0, 0, 0, 0];
    for (const p of pts) {
      const q = [Math.round(p[0] * 1e5), Math.round(p[1] * 1e5), Math.round(p[2] * 10), Math.round(p[3] / 1000)];
      d.push([q[0] - vor[0], q[1] - vor[1], q[2] - vor[2], q[3] - vor[3]]); vor = q;
    }
    const regel = lijst.find(x => x.id === id) || {};
    uit.push({ id, type: (info && info[id] && info[id].type) || regel.sport || '', naam: (info && info[id] && info[id].naam) || regel.naam || '', d });
    await new Promise(r => setTimeout(r, 400));
  }
  return JSON.stringify(uit);
}

function vjStravaDoor(json) { window.name = 'vjstrava:' + json; return json.length; }
