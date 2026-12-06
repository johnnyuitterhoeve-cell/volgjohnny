// Strava-activiteiten (loopjes en fietsritten, ook niet-live) in het archief zetten.
//
// Gebruik:  node scripts/strava.mjs <bestand.json>
// Het bestand is een lijst [{ id, type: 'Run'|'Ride'|…, naam, punten: [[lat, lng, hoogte, ms], …] }] (of compact met d, zie
// scripts/strava-browser.js),
// gemaakt uit de GPX-export van Johnny's eigen Strava-activiteiten.
//
// - Ritten die al via de Bryton (live) in het archief staan, worden overgeslagen (zelfde tijd).
// - Punten binnen de privacyzone gaan eruit, net als bij de live ritten.
// - Strava-namen als "Ochtendrit" of "Avondloop" worden geen titel (dan geeft de herkende route de titel).

import { readFile, writeFile, mkdir } from 'node:fs/promises';

const INDEX = 'archief/ritten.json';
const RIT_MAP = 'archief/ritten';

const leesJson = async (pad, std) => { try { return JSON.parse(await readFile(pad, 'utf8')); } catch { return std; } };
async function schrijfJson(pad, data) {
  const tekst = JSON.stringify(data, null, 1) + '\n';
  const oud = await readFile(pad, 'utf8').catch(() => null);
  if (oud === tekst) return false;
  await writeFile(pad, tekst);
  return true;
}
function ritNaam(ms) {
  const d = new Intl.DateTimeFormat('nl-NL', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(ms)).reduce((o, p) => (o[p.type] = p.value, o), {});
  return `${d.year}-${d.month}-${d.day}-${d.hour}${d.minute}`;
}

const PRIVACY = await leesJson('privacy.json', null);
function binnenZone(p) {
  if (!PRIVACY || !p) return false;
  const x = (p[1] - PRIVACY.lng) * 111320 * Math.cos((p[0] + PRIVACY.lat) * Math.PI / 360);
  const y = (p[0] - PRIVACY.lat) * 111320;
  return Math.hypot(x, y) < PRIVACY.straal;
}
// gestopt binnen ±1,5 km van huis = thuis: de site toont dan nooit "rust uit in <plaats>"
function vlakbijHuis(p) {
  if (!PRIVACY || !p) return false;
  const x = (p[1] - PRIVACY.lng) * 111320 * Math.cos((p[0] + PRIVACY.lat) * Math.PI / 360), y = (p[0] - PRIVACY.lat) * 111320;
  return Math.hypot(x, y) < PRIVACY.straal + 1500;
}
function meter(a, b) {
  const x = (b[1] - a[1]) * 111320 * Math.cos((a[0] + b[0]) * Math.PI / 360), y = (b[0] - a[0]) * 111320;
  return Math.hypot(x, y);
}
function prive(pts) {
  const uit = [];
  for (const p of pts) {
    const q = binnenZone(p) ? null : p;
    if (q === null && (uit.length === 0 || uit[uit.length - 1] === null)) continue;
    uit.push(q);
  }
  while (uit.length && uit[uit.length - 1] === null) uit.pop();
  return uit;
}
function stukken(seg) {
  const uit = []; let stuk = [];
  for (const p of seg) { if (p) stuk.push(p); else { if (stuk.length > 1) uit.push(stuk); stuk = []; } }
  if (stuk.length > 1) uit.push(stuk);
  return uit;
}
function vormPad(segmenten) {
  segmenten = segmenten.flatMap(stukken);
  const alle = segmenten.flat();
  if (alle.length < 2) return '';
  const lat0 = alle.reduce((s, p) => s + p[0], 0) / alle.length;
  const k = Math.cos(lat0 * Math.PI / 180);
  const xy = segmenten.map(seg => seg.map(([la, ln]) => [ln * k, -la]));
  const xs = xy.flat().map(p => p[0]), ys = xy.flat().map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const schaal = 90 / Math.max(maxX - minX, maxY - minY, 1e-9);
  const dx = (100 - (maxX - minX) * schaal) / 2, dy = (100 - (maxY - minY) * schaal) / 2;
  const stap = Math.max(1, Math.floor(alle.length / 80));
  return xy.map(seg => seg.filter((_, i) => i % stap === 0 || i === seg.length - 1)
    .map((p, i) => `${i ? 'L' : 'M'}${((p[0] - minX) * schaal + dx).toFixed(1)} ${((p[1] - minY) * schaal + dy).toFixed(1)}`).join('')).join('');
}

const STANDAARD = /^(ochtend|middag|namiddag|avond|nacht)(rit|loop|wandeling)$/i;
const soortVan = t => /run/i.test(t) ? 'lopen' : /walk|hike/i.test(t) ? 'wandelen' : 'fietsen';

function verwerk(a) {
  const pts = a.punten.filter(p => p[3] != null);
  if (pts.length < 10) return null;
  const soort = soortVan(a.type);
  const start = pts[0][3], eind = pts[pts.length - 1][3];
  // afstand, bewegingstijd (stilstaan telt niet), hoogste snelheid (gemiddeld over ±20 s)
  const minSnel = soort === 'fietsen' ? 1.0 : 0.8;          // m/s
  let afstand = 0, rijtijd = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = meter(pts[i - 1], pts[i]), dt = (pts[i][3] - pts[i - 1][3]) / 1000;
    afstand += d;
    if (dt > 0 && dt < 120 && d / dt >= minSnel) rijtijd += dt;
  }
  let max = 0;
  for (let i = 0, j = 0; i < pts.length; i++) {
    while (j < pts.length - 1 && pts[j][3] - pts[i][3] < 20000) j++;
    const dt = (pts[j][3] - pts[i][3]) / 1000;
    if (dt >= 15) {
      let d = 0; for (let k = i + 1; k <= j; k++) d += meter(pts[k - 1], pts[k]);
      max = Math.max(max, d / dt * 3.6);
    }
  }
  const seg = prive(pts.map(p => [+p[0].toFixed(5), +p[1].toFixed(5)]));
  // hoogteprofiel uit de GPX (elke ±100 m, alleen buiten de zone)
  const prof = []; let km = 0, gat = true;
  for (let i = 0; i < pts.length; i++) {
    if (i) km += meter(pts[i - 1], pts[i]) / 1000;
    if (binnenZone(pts[i])) { gat = true; continue; }
    if (gat || km - prof[prof.length - 1][2] >= 0.1) prof.push([+pts[i][0].toFixed(5), +pts[i][1].toFixed(5), +km.toFixed(3), Math.round(pts[i][2]), gat ? 1 : 0]);
    gat = false;
  }
  let op = 0, basis = prof.length ? prof[0][3] : 0;
  for (const p of prof) { if (p[4]) { basis = p[3]; continue; } if (p[3] > basis + 3) { op += p[3] - basis; basis = p[3]; } else if (p[3] < basis - 3) basis = p[3]; }
  const h = prof.map(p => p[3]);
  const sessie = 'strava-' + a.id;
  const naam = String(a.naam || '').trim();
  return {
    soort, sessie, start, eind, afstand: Math.round(afstand / 100) * 100, rijtijd: Math.round(rijtijd), duur: Math.round((eind - start) / 1000),
    max: +max.toFixed(1), titel: naam && !STANDAARD.test(naam) ? naam : null, seg,
    eindThuis: vlakbijHuis(pts[pts.length - 1]), beginThuis: vlakbijHuis(pts[0]),
    profiel: prof.length > 1 ? { op: Math.round(op), hoogste: Math.max(...h), laagste: Math.min(...h), punten: prof } : null
  };
}

async function main() {
  const bron = process.argv[2];
  if (!bron) { console.error('Gebruik: node scripts/strava.mjs <bestand.json>'); process.exit(1); }
  const lijst = JSON.parse(await readFile(bron, 'utf8'));
  for (const a of lijst) if (a.d && !a.punten) {               // compact formaat van scripts/strava-browser.js
    let q = [0, 0, 0, 0]; a.punten = a.d.map(v => { q = q.map((x, i) => x + v[i]); return [q[0] / 1e5, q[1] / 1e5, q[2] / 10, q[3] * 1000]; });
  }
  await mkdir(RIT_MAP, { recursive: true });
  const index = await leesJson(INDEX, []);
  let nieuw = 0, overgeslagen = 0;
  for (const a of lijst) {
    if (index.some(x => x.strava === String(a.id))) { overgeslagen++; continue; }      // al eerder ingelezen
    const r = verwerk(a);
    if (!r) { console.log(`${a.id}: te weinig punten`); continue; }
    // al live via de Bryton? (overlappende tijd)
    const dubbel = index.find(x => x.start < r.eind - 5 * 60000 && x.eind > r.start + 5 * 60000);
    if (dubbel) { console.log(`${a.id} (${a.naam}) staat al live in het archief als ${dubbel.id}`); overgeslagen++; continue; }
    let id = ritNaam(r.start);
    while (index.some(x => x.id === id)) id += 'b';
    const detail = { id, soort: r.soort, bron: 'strava', segmenten: { [r.sessie]: r.seg }, pauzes: [], start: r.start, eind: r.eind,
      afstand: r.afstand, rijtijd: r.rijtijd, duur: r.duur, max: r.max, sessies: [r.sessie], eindThuis: r.eindThuis };
    if (r.titel) detail.titel = r.titel;
    if (r.profiel) detail.profiel = r.profiel;
    await schrijfJson(`${RIT_MAP}/${id}.json`, detail);
    const regel = { id, soort: r.soort, bron: 'strava', strava: String(a.id), start: r.start, sessies: [r.sessie],
      sessieStart: { [r.sessie]: r.start }, eind: r.eind, afstand: r.afstand, rijtijd: r.rijtijd, duur: r.duur, pauzes: 0, max: r.max,
      vorm: vormPad([r.seg]), op: r.profiel ? r.profiel.op : 0,
      profielVoor: r.eind, geleerdVoor: r.eind };                 // geen hoogte ophalen en niet leren als rondje
    if (r.soort !== 'fietsen') regel.routesVoor = r.eind;       // loopjes niet vergelijken met fietsroutes
    if (r.titel) regel.titel = r.titel;
    index.push(regel);
    nieuw++;
    console.log(`${id}: ${r.soort} ${(r.afstand / 1000).toFixed(1)} km${r.titel ? ' – ' + r.titel : ''}`);
  }
  index.sort((a, b) => b.start - a.start);
  await schrijfJson(INDEX, index);
  console.log(`Klaar: ${nieuw} nieuw, ${overgeslagen} overgeslagen.`);
}

main().catch(e => { console.error(e); process.exit(1); });
