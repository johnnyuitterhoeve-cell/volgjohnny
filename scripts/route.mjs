// Route voorbereiden — draait via GitHub Actions (.github/workflows/route.yml).
//
// Per map in routes/<naam>/:
//   - route.json met { "titel": "...", "dagen": [ { "titel": "...", "gpx": "dag1.gpx" } of { "titel": "...", "via": [[lat,lng], ...] } ] }
//     (zonder route.json: alle .gpx-bestanden op naamvolgorde, één per dag)
//   - GPX-bestanden (met hoogte), of tussenpunten die via BRouter (fietsrouteplanner) worden uitgerekend.
// Uitvoer: routes/<naam>.json met de dagen, alle punten (lat, lng, hoogte, km), de klimmen en hun namen
// uit OpenStreetMap (bergtop, pas of plaats bij de top).

import { readFile, writeFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAP = 'routes';
const STAP_M = 60;                 // punten uitdunnen tot ±60 m
const KLIM_MIN_HOOGTE = 80;        // m, kleinere bultjes tellen niet
const KLIM_MIN_GEM = 3;            // %, gemiddelde helling
const KLIM_AFDALING_STOP = 30;     // m dalen = einde klim (kleine dipjes horen erbij)

const AFZENDER = 'volgjohnny.nl route-script (https://github.com/johnnyuitterhoeve-cell/volgjohnny)';
const wacht = ms => new Promise(r => setTimeout(r, ms));

export function afstand(a, b) {
  const R = 6371000, t = Math.PI / 180;
  const dLat = (b[0] - a[0]) * t, dLng = (b[1] - a[1]) * t;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * t) * Math.cos(b[0] * t) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

// Leest een GPX: sporen (trk) en routes (rte). Garmin BaseCamp-routes bewaren de echte weg tussen de
// tussenpunten in <gpxx:rpt>-punten; die nemen we mee. Geeft een lijst van stukken terug (elk spoor/route apart),
// elk stuk een lijst [lat, lon, hoogte|null].
function leesGpxStukken(tekst) {
  const stukken = [];
  const punt = (attr, binnen) => {
    const lat = /lat=["']([-\d.]+)["']/.exec(attr), lon = /lon=["']([-\d.]+)["']/.exec(attr);
    if (!lat || !lon) return null;
    const ele = /<ele>([-\d.]+)<\/ele>/.exec(binnen || '');
    return [+lat[1], +lon[1], ele ? +ele[1] : null];
  };
  // alle punten van één soort (trkpt/rtept/gpxx:rpt) in een stuk tekst, ook de korte vorm <trkpt ... />
  const punten = (stuk, tag) => {
    const uit = [];
    const re = new RegExp(`<${tag}\\b([^>]*?)(/?)>`, 'g');
    let m;
    while ((m = re.exec(stuk))) {
      let binnen = '';
      if (!m[2]) {
        const sluit = stuk.indexOf(`</${tag}>`, re.lastIndex);
        if (sluit >= 0) { binnen = stuk.slice(re.lastIndex, sluit); re.lastIndex = sluit + tag.length + 3; }
      }
      const p = punt(m[1], binnen);
      if (p) uit.push({ p, binnen });
    }
    return uit;
  };
  for (const trk of tekst.match(/<trk\b[\s\S]*?<\/trk>/g) || []) {
    const pts = punten(trk, 'trkpt').map(x => x.p);
    if (pts.length > 1) stukken.push(pts);
  }
  for (const rte of tekst.match(/<rte\b[\s\S]*?<\/rte>/g) || []) {
    const pts = [];
    for (const { p, binnen } of punten(rte, 'rtept')) {
      pts.push(p);
      for (const sub of punten(binnen, 'gpxx:rpt')) pts.push(sub.p);   // de berekende weg naar het volgende tussenpunt
    }
    if (pts.length > 1) stukken.push(pts);
  }
  return stukken;
}
function leesGpx(tekst) { return leesGpxStukken(tekst).flat(); }

async function brouter(via) {
  const lonlats = via.map(([la, ln]) => `${ln},${la}`).join('|');
  const url = `https://brouter.de/brouter?lonlats=${lonlats}&profile=fastbike&alternativeidx=0&format=geojson`;
  const a = await fetch(url, { headers: { 'user-agent': AFZENDER } });
  if (!a.ok) throw new Error(`BRouter ${a.status}`);
  const j = await a.json();
  return j.features[0].geometry.coordinates.map(([ln, la, el]) => [la, ln, el ?? null]);
}

// Ontbrekende hoogtes aanvullen via Open-Meteo (gratis, max 100 punten per verzoek)
export async function vulHoogte(pts) {
  const leeg = pts.filter(p => p[2] == null).length;
  if (leeg > pts.length * 0.3) pts.forEach(p => { p[2] = null; });   // één bron voor het hele profiel: geen rare hobbels
  const missend = pts.map((p, i) => (p[2] == null ? i : -1)).filter(i => i >= 0);
  for (let i = 0; i < missend.length; i += 100) {
    const blok = missend.slice(i, i + 100);
    const q = `latitude=${blok.map(k => pts[k][0].toFixed(5)).join(',')}&longitude=${blok.map(k => pts[k][1].toFixed(5)).join(',')}`;
    let j = null;
    for (let poging = 0; poging < 6 && !Array.isArray(j?.elevation); poging++) {
      if (poging) { console.log(`  Open-Meteo weigert (${j?.reason || j?.status || '?'}), over ${10 * poging} s opnieuw`); await wacht(10000 * poging); }
      try {
        const a = await fetch(`https://api.open-meteo.com/v1/elevation?${q}`, { headers: { 'user-agent': AFZENDER } });
        j = a.ok ? await a.json() : { status: a.status, reason: (await a.text()).slice(0, 120) };
      } catch (e) { j = { reason: e.message }; }
    }
    if (!Array.isArray(j?.elevation)) throw new Error('hoogtes ophalen bij Open-Meteo lukt niet');
    blok.forEach((k, n) => { pts[k][2] = j.elevation[n]; });
    await wacht(300);
  }
}

export function lengteVan(pts) {
  let lengte = 0;
  for (let i = 1; i < pts.length; i++) lengte += afstand(pts[i - 1], pts[i]);
  return lengte;
}
export function dunUit(pts, tripLengte) {
  // lange trips grover: hooguit ±12.000 punten voor de hele trip, zodat het op een telefoon soepel blijft
  // Elk overgebleven punt krijgt de afstand over de volledige route mee (4e waarde, in meters),
  // zodat haarspeldbochten niet worden afgesneden in de kilometers.
  const stap = Math.max(STAP_M, tripLengte / 12000);
  const uit = [[...pts[0].slice(0, 3), 0]];
  let acc = 0, totaal = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = afstand(pts[i - 1], pts[i]);
    acc += d; totaal += d;
    if (acc >= stap || i === pts.length - 1) { uit.push([...pts[i].slice(0, 3), totaal]); acc = 0; }
  }
  return uit;
}

// Hoogte glad strijken (GPS/hoogtekaart ruis), over ±300 m
export function glad(hoogtes, km) {
  return hoogtes.map((_, i) => {
    let s = 0, n = 0;
    for (let j = i; j >= 0 && km[i] - km[j] <= 0.15; j--) { s += hoogtes[j]; n++; }
    for (let j = i + 1; j < hoogtes.length && km[j] - km[i] <= 0.15; j++) { s += hoogtes[j]; n++; }
    return s / n;
  });
}

export function vindKlimmen(punten) {
  const km = punten.map(p => p[3]);
  const h = glad(punten.map(p => p[2]), km);
  const klimmen = [];
  let start = 0, top = 0;
  const sluit = () => {
    // vlak aanloopstuk eraf: de klim begint pas waar het echt gaat stijgen
    let s = start;
    for (let i = start; i <= top; i++) if (h[i] <= h[start] + 8) s = i;
    const start0 = start; start = s;
    const stijging = h[top] - h[start], lengte = km[top] - km[start];
    if (stijging >= KLIM_MIN_HOOGTE && lengte > 0 && stijging / (lengte * 10) >= KLIM_MIN_GEM) {
      // steilste stuk over ±500 m
      let max = 0;
      for (let i = start, j = start; i <= top; i++) {
        while (j < top && km[j] - km[i] < 0.5) j++;
        if (km[j] - km[i] >= 0.4) max = Math.max(max, (h[j] - h[i]) / ((km[j] - km[i]) * 10));
      }
      klimmen.push({ van: start, tot: top, startKm: +km[start].toFixed(2), topKm: +km[top].toFixed(2),
        lengte: +lengte.toFixed(1), stijging: Math.round(stijging), gem: +(stijging / (lengte * 10)).toFixed(1),
        max: +max.toFixed(1), topHoogte: Math.round(punten[top][2]) });
    }
    start = start0;
  };
  for (let i = 1; i < h.length; i++) {
    if (h[i] > h[top]) top = i;
    if (h[i] < h[start] && top === start) { start = i; top = i; }
    else if (h[top] - h[i] >= KLIM_AFDALING_STOP) { sluit(); start = i; top = i; }
  }
  sluit();
  return klimmen;
}

async function overpass(query) {
  for (const host of ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter']) {
    try {
      const a = await fetch(host, { signal: AbortSignal.timeout(60000), method: 'POST', body: 'data=' + encodeURIComponent(query), headers: {
        'content-type': 'application/x-www-form-urlencoded', 'accept': 'application/json', 'user-agent': AFZENDER } });
      if (a.ok) return (await a.json()).elements || [];
      console.log(`  OpenStreetMap (${host}) gaf ${a.status}: ${(await a.text()).slice(0, 150)}`);
    } catch (e) { console.log(`  OpenStreetMap (${host}) niet bereikbaar: ${e.message}`); }
    await wacht(2000);
  }
  return [];
}

// Namen bij de toppen, in groepjes van 10 per vraag aan OpenStreetMap:
// eerst een pas of bergtop vlakbij, anders het dorp/de plaats waar de klim eindigt.
let osmStuk = 0; // na herhaalde mislukkingen niet blijven proberen (de website vult dan zelf aan)
export async function noemToppen(toppen) {
  const uit = toppen.map(() => null);
  for (let i = 0; i < toppen.length; i += 10) {
    if (osmStuk >= 2) break;
    const blok = toppen.slice(i, i + 10);
    const delen = blok.map(([la, ln]) =>
      `node(around:700,${la},${ln})["mountain_pass"="yes"]["name"];node(around:700,${la},${ln})["natural"~"^(peak|saddle)$"]["name"];node(around:2000,${la},${ln})["place"~"^(town|village|hamlet|locality)$"]["name"];`).join('');
    const els = await overpass(`[out:json][timeout:60];(${delen});out body;`);
    if (!els.length) { osmStuk++; continue; }
    blok.forEach(([la, ln], n) => {
      let beste = null;
      for (const e of els) {
        const t = e.tags || {};
        let d = afstand([la, ln], [e.lat, e.lon]), soort;
        if (t.mountain_pass === 'yes' || t.natural === 'saddle') { if (d > 700) continue; soort = 'pas'; }
        else if (t.natural === 'peak') { if (d > 700) continue; soort = 'top'; d += 200; }
        else if (t.place) { if (d > 2000) continue; soort = 'plaats'; d += ({ town: 2000, village: 3000, hamlet: 5000, locality: 6000 })[t.place] || 6000; }
        else continue;
        if (!beste || d < beste.d) beste = { d, naam: t['name:nl'] || t.name, soort, hoogte: t.ele ? Math.round(parseFloat(t.ele)) : null };
      }
      if (beste) uit[i + n] = { naam: beste.naam, soort: beste.soort, hoogte: beste.hoogte };
    });
    await wacht(1500);
  }
  return uit;
}

async function maakRoute(naam) {
  const dir = path.join(MAP, naam);
  // eerder gevonden namen bewaren (OpenStreetMap is niet altijd bereikbaar)
  let oud = null;
  try { oud = JSON.parse(await readFile(path.join(MAP, `${naam}.json`), 'utf8')); } catch {}
  const oudeNaam = (dag, km) => {
    const k = oud && oud.dagen[dag] && oud.dagen[dag].klimmen.find(x => Math.abs(x.topKm - km) < 0.5);
    return k && k.top ? k.top : null;
  };
  let opzet = null;
  try { opzet = JSON.parse(await readFile(path.join(dir, 'route.json'), 'utf8')); } catch {}
  if (!opzet || !opzet.dagen || !opzet.dagen.length) {
    const titel = opzet && opzet.titel;
    // zonder route.json: elk spoor of elke route in de GPX-bestanden (op naamvolgorde) wordt een dag
    const gpx = (await readdir(dir)).filter(f => f.toLowerCase().endsWith('.gpx')).sort();
    opzet = { ...(opzet || {}), titel: titel || naam, dagen: [] };
    for (const g of gpx) {
      const tekst = await readFile(path.join(dir, g), 'utf8');
      const namen = (tekst.match(/<(?:trk|rte)\b[\s\S]*?<name>([^<]*)<\/name>/g) || []).map(x => x.replace(/[\s\S]*<name>/, '').replace('</name>', ''));
      leesGpxStukken(tekst).forEach((_, n) => opzet.dagen.push({ titel: namen[n] || `Dag ${opzet.dagen.length + 1}`, gpx: g, stuk: n }));
    }
  }

  const ruw = [];
  for (const [i, d] of opzet.dagen.entries()) {
    const pts = d.gpx
      ? (d.stuk != null ? leesGpxStukken(await readFile(path.join(dir, d.gpx), 'utf8'))[d.stuk] : leesGpx(await readFile(path.join(dir, d.gpx), 'utf8')))
      : await brouter(d.via);
    if (!pts.length) throw new Error(`Geen punten in dag ${i + 1}`);
    ruw.push(pts);
  }
  const tripLengte = ruw.reduce((s, p) => s + lengteVan(p), 0);

  const dagen = [];
  let totaalKm = 0;
  for (const [i, d] of opzet.dagen.entries()) {
    let pts = dunUit(ruw[i], tripLengte);
    await vulHoogte(pts);
    const km = pts[pts.length - 1][3] / 1000;
    const punten = pts.map(p => [+p[0].toFixed(5), +p[1].toFixed(5), Math.round(p[2]), +(totaalKm + p[3] / 1000).toFixed(3)]);
    const hoog = punten.map(p => p[2]);
    let op = 0, af = 0;
    const g = glad(hoog, punten.map(p => p[3]));
    for (let k = 1; k < g.length; k++) { const v = g[k] - g[k - 1]; if (v > 0) op += v; else af -= v; }
    const klimmen = vindKlimmen(punten);
    const gevonden = await noemToppen(klimmen.map(k => [punten[k.tot][0], punten[k.tot][1]]));
    for (const [n, k] of klimmen.entries()) {
      const zelf = (d.namen || [])[n];              // zelf ingevulde naam in route.json
      k.top = zelf ? { naam: zelf, soort: 'zelf', hoogte: null } : gevonden[n] || oudeNaam(i, k.topKm);
      console.log(`  dag ${i + 1}: klim ${k.lengte} km aan ${k.gem}% → ${k.top ? k.top.naam : '(geen naam)'}`);
    }
    dagen.push({ titel: d.titel || `Dag ${i + 1}`, km: +km.toFixed(1), op: Math.round(op), af: Math.round(af),
      hoogste: Math.max(...hoog), laagste: Math.min(...hoog), punten, klimmen });
    totaalKm += km;
  }
  const uit = { naam, titel: opzet.titel, ondertitel: opzet.ondertitel || '', voorbeeld: !!opzet.voorbeeld, gereden: !!opzet.gereden, vast: !!opzet.vast, weekdagen: opzet.weekdagen || null,
    ...gereden(opzet, opzet.dagen.length), gemaakt: new Date().toISOString(),
    km: +totaalKm.toFixed(1), op: dagen.reduce((s, d) => s + d.op, 0), dagen };
  await writeFile(path.join(MAP, `${naam}.json`), JSON.stringify(uit) + '\n');
  console.log(`${naam}: ${uit.km} km, ${uit.op} hm, ${dagen.reduce((s, d) => s + d.klimmen.length, 0)} klimmen`);
}

// Gereden-gegevens (gezet door het archief-script in route.json)
function gereden(opzet, aantal) {
  const d = opzet.gereden_dagen || {};
  const w = Object.entries(d);
  if (!opzet.gereden || !w.length) return {};
  return {
    gereden_pct: Math.round(w.reduce((s, [, x]) => s + x.pct, 0) / Math.max(aantal, 1)),
    gereden_op: w.map(([, x]) => x.rit).sort().pop()
  };
}

// node route.mjs            → alle routes opnieuw
// node route.mjs a b        → alleen routes a en b
// node route.mjs --push a   → alleen a (bij een push; zonder namen alleen het overzicht bijwerken)
// (alleen als dit script zelf gestart wordt; archiveer.mjs gebruikt alleen de functies hierboven)
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2);
  const opPush = args[0] === '--push';
  const namen = opPush ? args.slice(1) : args;
  const alle = [];
  for (const f of await readdir(MAP)) if ((await stat(path.join(MAP, f))).isDirectory()) alle.push(f);
  for (const n of (namen.length || opPush ? namen.filter(n => alle.includes(n)) : alle)) {
    console.log(`Route ${n}…`);
    try { await maakRoute(n); }
    catch (e) { console.error(`::error::${n}: ${e.message}`); process.exitCode = 1; }   // andere routes en het overzicht gaan door
  }

  // Overzicht van alle routes
  const lijst = [];
  for (const n of alle) {
    try {
      const r = JSON.parse(await readFile(path.join(MAP, `${n}.json`), 'utf8'));
      lijst.push({ naam: n, titel: r.titel, km: r.km, op: r.op, dagen: r.dagen.length, voorbeeld: r.voorbeeld, gereden: !!r.gereden,
        vast: !!r.vast, weekdagen: r.weekdagen || null, gereden_pct: r.gereden_pct || null, gereden_op: r.gereden_op || null, datum: (/^\d{4}-\d{2}-\d{2}/.exec(n) || [null])[0] });
    } catch {}
  }
  await writeFile(path.join(MAP, 'routes.json'), JSON.stringify(lijst, null, 1) + '\n');
}
