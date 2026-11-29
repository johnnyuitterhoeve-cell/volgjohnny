// Ritten archiveren — draait elke 10 minuten via GitHub Actions (.github/workflows/archief.yml).
//
// 1. Vraag het Apps Script welke Bryton-rit er loopt (of net gelopen heeft).
// 2. Haal de hele route bij Bryton op.
// 3. Sla hem op in archief/ritten/<rit>.json en werk archief/ritten.json bij.
//
// Pauze of afgerond? Bryton geeft daar geen verschil in door. Regel:
// - Een nieuwe Live Track-sessie die begint bij 0 km = nieuwe rit (de vorige is klaar).
// - Een sessie die begint met afstand/rijtijd > 0 = je hebt een rit hervat;
//   die wordt aan de laatste rit vastgeplakt.
// - Dezelfde sessie die doorloopt (ook na een pauze) werkt gewoon dezelfde rit bij.

import { readFile, writeFile, mkdir } from 'node:fs/promises';

const SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbzcBnyV376SO_-_Hg8-GMpIrOOg2_t5mL4VVxR1YcaxaGQETP3gK6xpf7CbVyvtMF0M/exec?format=json';
const INDEX = 'archief/ritten.json';
const RIT_MAP = 'archief/ritten';

async function haalJson(url) {
  const a = await fetch(url, { redirect: 'follow', headers: { 'cache-control': 'no-cache' } });
  if (!a.ok) throw new Error(`${a.status} bij ${url}`);
  return a.json();
}
async function leesJson(pad, standaard) {
  try { return JSON.parse(await readFile(pad, 'utf8')); } catch { return standaard; }
}
async function schrijfJson(pad, data) {
  const tekst = JSON.stringify(data, null, 1) + '\n';
  const oud = await readFile(pad, 'utf8').catch(() => null);
  if (oud === tekst) return false;
  await writeFile(pad, tekst);
  return true;
}

function ritNaam(ms) {
  // bijv. 2026-11-28-1242 (Nederlandse tijd)
  const d = new Intl.DateTimeFormat('nl-NL', {
    timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(new Date(ms)).reduce((o, p) => (o[p.type] = p.value, o), {});
  return `${d.year}-${d.month}-${d.day}-${d.hour}${d.minute}`;
}

// Privacyzone rond huis (privacy.json, gemaakt door de Pi): punten daarbinnen worden null,
// zodat de lijn daar onderbroken is. Begin en eind binnen de zone vallen helemaal weg.
const PRIVACY = await leesJson('privacy.json', null);
function binnenZone(p) {
  if (!PRIVACY || !p) return false;
  const x = (p[1] - PRIVACY.lng) * 111320 * Math.cos((p[0] + PRIVACY.lat) * Math.PI / 360);
  const y = (p[0] - PRIVACY.lat) * 111320;
  return Math.hypot(x, y) < PRIVACY.straal;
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
// [[p, p, null, p, p]] → [[p, p], [p, p]]
function stukken(segmenten) {
  const uit = [];
  for (const seg of segmenten) {
    let stuk = [];
    for (const p of seg) { if (p) stuk.push(p); else { if (stuk.length > 1) uit.push(stuk); stuk = []; } }
    if (stuk.length > 1) uit.push(stuk);
  }
  return uit;
}

// Kleine SVG-vorm van de route (0..100), voor het overzicht
function vormPad(segmenten) {
  segmenten = stukken(segmenten);
  const alle = segmenten.flat();
  if (alle.length < 2) return '';
  const lat0 = alle.reduce((s, p) => s + p[0], 0) / alle.length;
  const k = Math.cos(lat0 * Math.PI / 180);
  const xy = segmenten.map(seg => seg.map(([la, ln]) => [ln * k, -la]));
  const xs = xy.flat().map(p => p[0]), ys = xy.flat().map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const schaal = 90 / Math.max(maxX - minX, maxY - minY, 1e-9);
  const dx = (100 - (maxX - minX) * schaal) / 2, dy = (100 - (maxY - minY) * schaal) / 2;
  const doel = 80; // punten per rit
  const stap = Math.max(1, Math.floor(alle.length / doel));
  return xy.map(seg => {
    const dun = seg.filter((_, i) => i % stap === 0 || i === seg.length - 1);
    return dun.map((p, i) => `${i ? 'L' : 'M'}${((p[0] - minX) * schaal + dx).toFixed(1)} ${((p[1] - minY) * schaal + dy).toFixed(1)}`).join('');
  }).join('');
}

// Bestaande ritten opnieuw door de privacyzone halen (doet niets als ze al schoon zijn)
async function privacyOverAlles() {
  if (!PRIVACY) return;
  const index = await leesJson(INDEX, []);
  let veranderd = false;
  for (const rit of index) {
    const bestand = `${RIT_MAP}/${rit.id}.json`;
    const detail = await leesJson(bestand, null);
    if (!detail) continue;
    for (const s of Object.keys(detail.segmenten)) detail.segmenten[s] = prive(detail.segmenten[s]);
    if (await schrijfJson(bestand, detail)) {
      rit.vorm = vormPad(rit.sessies.map(s => detail.segmenten[s]).filter(Boolean));
      veranderd = true;
      console.log(`Privacyzone toegepast op ${rit.id}`);
    }
  }
  if (veranderd) await schrijfJson(INDEX, index);
}

async function main() {
  await privacyOverAlles();
  const r = await haalJson(SCRIPT_URL);
  if (!r.actief) { console.log('Geen (recente) rit.'); return; }
  const sessie = r.id || (/[?&]id=([\w-]+)/.exec(r.link || '') || [])[1];
  if (!sessie) { console.log('Geen rit-code.'); return; }

  const api = `https://gr${sessie.split('-')[0]}.brytonsport.com/api/v1/report/${sessie}`;
  const hist = [];
  for (let skip = 0; skip < 50000; skip += 100) {
    const d = await haalJson(`${api}/history?skip=${skip}&limit=100`);
    const data = d?.result?.data || [];
    hist.push(...data);
    if (data.length < 100) break;
  }
  if (!hist.length) { console.log('Nog geen punten.'); return; }
  const huidig = await haalJson(`${api}/current`).catch(() => ({}));
  const nu = Object.values(huidig)[0];
  const laatste = nu && nu.timestamp >= hist[hist.length - 1].timestamp ? nu : hist[hist.length - 1];

  await mkdir(RIT_MAP, { recursive: true });
  const index = await leesJson(INDEX, []);

  let rit = index.find(x => x.sessies.includes(sessie));
  if (!rit) {
    const eerste = hist[0];
    const hervat = index.length && ((eerste.ridetime || 0) > 60 || (eerste.distance || 0) > 100);
    if (hervat) {
      rit = index[0];
      rit.sessies.push(sessie);
      console.log(`Hervatte rit: sessie ${sessie} toegevoegd aan ${rit.id}`);
    } else {
      rit = { id: ritNaam(eerste.timestamp), start: eerste.timestamp, sessies: [sessie] };
      index.unshift(rit);
      console.log(`Nieuwe rit ${rit.id}`);
    }
  }

  const bestand = `${RIT_MAP}/${rit.id}.json`;
  const detail = await leesJson(bestand, { id: rit.id, segmenten: {} });
  detail.segmenten[sessie] = prive(hist.map(p => [+p.location.lat.toFixed(5), +p.location.lng.toFixed(5)]));
  const maxNu = Math.max(...hist.map(p => p.speed || 0));
  const segmenten = rit.sessies.map(s => detail.segmenten[s]).filter(Boolean);

  // Bryton telt afstand en rijtijd door over een hervatte rit, dus de laatste waarde is het totaal
  Object.assign(rit, {
    eind: laatste.timestamp,
    afstand: laatste.distance || 0,          // meter
    rijtijd: laatste.ridetime || 0,          // seconden in beweging
    duur: laatste.triptime || 0,             // seconden totaal
    max: Math.round(Math.max(rit.max || 0, maxNu) * 10) / 10,
    vorm: vormPad(segmenten)
  });
  Object.assign(detail, {
    id: rit.id, start: rit.start, eind: rit.eind, afstand: rit.afstand, rijtijd: rit.rijtijd,
    duur: rit.duur, max: rit.max, sessies: rit.sessies
  });

  index.sort((a, b) => b.start - a.start);
  const a = await schrijfJson(bestand, detail);
  const b = await schrijfJson(INDEX, index);
  console.log(a || b ? `Opgeslagen: ${rit.id} (${(rit.afstand / 1000).toFixed(1)} km)` : 'Geen wijzigingen.');
}

main().catch(e => { console.error(e); process.exit(1); });
