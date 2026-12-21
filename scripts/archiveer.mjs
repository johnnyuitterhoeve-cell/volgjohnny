// Ritten archiveren — draait elke 10 minuten via GitHub Actions (.github/workflows/archief.yml).
//
// 1. Vraag het Apps Script welke Bryton-rit er loopt (of net gelopen heeft).
// 2. Haal de hele route bij Bryton op.
// 3. Sla hem op in archief/ritten/<rit>.json en werk archief/ritten.json bij.
//
// Pauze of afgerond? Bryton geeft daar geen verschil in door. Regel:
// - Een nieuwe Live Track-sessie die begint bij 0 km = nieuwe rit (de vorige is klaar).
// - Een sessie die begint met afstand/rijtijd > 0 = je hebt een rit hervat;
//   maar een andere Live Track-link is altijd een nieuwe rit; hervatten kan alleen binnen dezelfde link.
// - Dezelfde sessie die doorloopt (ook na een pauze) werkt gewoon dezelfde rit bij.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { afstand as afstandM, dunUit, vulHoogte, glad, vindKlimmen, noemToppen } from './route.mjs';

const SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbzcBnyV376SO_-_Hg8-GMpIrOOg2_t5mL4VVxR1YcaxaGQETP3gK6xpf7CbVyvtMF0M/exec?format=json';
const INDEX = 'archief/ritten.json';
const RIT_MAP = 'archief/ritten';

async function haalJson(url) {
  // Google en Bryton geven soms even een foutpagina (HTML) in plaats van JSON: tot 4 keer opnieuw proberen.
  let fout;
  for (let poging = 0; poging < 4; poging++) {
    if (poging) await new Promise(r => setTimeout(r, 4000 * poging));
    try {
      const a = await fetch(url, { redirect: 'follow', headers: { 'cache-control': 'no-cache' } });
      if (!a.ok) throw new Error(`${a.status} bij ${url}`);
      return await a.json();
    } catch (e) { fout = e; }
  }
  throw fout;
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

// ---------- Hoogteprofiel bij een afgelopen rit (Bryton geeft geen hoogte door) ----------
// Elke ±100 m een punt (alleen buiten de privacyzone), hoogte via Open-Meteo. Wordt één keer gemaakt,
// zodra de rit 15 minuten stil ligt, en opnieuw als de rit daarna toch hervat is.
const wacht = ms => new Promise(r => setTimeout(r, ms));
function meter(a, b) {
  const x = (b[1] - a[1]) * 111320 * Math.cos((a[0] + b[0]) * Math.PI / 360), y = (b[0] - a[0]) * 111320;
  return Math.hypot(x, y);
}
async function hoogtes(pts) {
  const uit = [];
  for (let i = 0; i < pts.length; i += 100) {
    const blok = pts.slice(i, i + 100);
    const q = `latitude=${blok.map(p => p[0].toFixed(5)).join(',')}&longitude=${blok.map(p => p[1].toFixed(5)).join(',')}`;
    let j = null;
    for (let poging = 0; poging < 5 && !Array.isArray(j?.elevation); poging++) {
      if (poging) await wacht(10000 * poging);
      try { const a = await fetch(`https://api.open-meteo.com/v1/elevation?${q}`); j = a.ok ? await a.json() : null; } catch { j = null; }
    }
    if (!Array.isArray(j?.elevation)) throw new Error('Open-Meteo geeft geen hoogtes');
    uit.push(...j.elevation);
    await wacht(300);
  }
  return uit;
}
async function maakProfiel(segmenten) {
  const pts = [];                       // [lat, lng, km, nieuwStuk]
  let km = 0, vorige = null;
  for (const seg of segmenten) {
    for (const p of seg) {
      if (!p) { vorige = vorige && { ...vorige, gat: true }; continue; }
      if (vorige) km += meter(vorige.p, p) / 1000;
      if (!vorige || vorige.gat || km - pts[pts.length - 1][2] >= 0.1) pts.push([p[0], p[1], +km.toFixed(3), !vorige || !!vorige.gat ? 1 : 0]);
      vorige = { p };
    }
    vorige = vorige && { ...vorige, gat: true };          // nieuwe sessie = onderbroken lijn
  }
  if (pts.length < 2) return null;
  const dun = pts.length > 1500 ? pts.filter((_, i) => i % Math.ceil(pts.length / 1500) === 0 || pts[i][3]) : pts;
  const h = await hoogtes(dun);
  let op = 0, basis = h[0];
  for (let i = 1; i < h.length; i++) {                     // 3 m drempel tegen ruis
    if (dun[i][3]) { basis = h[i]; continue; }
    if (h[i] > basis + 3) { op += h[i] - basis; basis = h[i]; } else if (h[i] < basis - 3) basis = h[i];
  }
  return {
    op: Math.round(op), hoogste: Math.round(Math.max(...h)), laagste: Math.round(Math.min(...h)),
    punten: dun.map((p, i) => [+p[0].toFixed(5), +p[1].toFixed(5), p[2], Math.round(h[i]), p[3]])
  };
}
async function profielenBijwerken() {
  const index = await leesJson(INDEX, []);
  let veranderd = false;
  for (const rit of index.slice(0, 20)) {
    if (Date.now() - rit.eind < 15 * 60000 || rit.profielVoor === rit.eind) continue;
    const bestand = `${RIT_MAP}/${rit.id}.json`;
    const detail = await leesJson(bestand, null);
    if (!detail) continue;
    try {
      const profiel = await maakProfiel(rit.sessies.map(s => detail.segmenten[s]).filter(Boolean));
      if (profiel) { detail.profiel = profiel; rit.op = profiel.op; }
      rit.profielVoor = rit.eind;
      await schrijfJson(bestand, detail);
      veranderd = true;
      console.log(`Hoogteprofiel ${rit.id}: ${profiel ? profiel.op + ' hm' : 'te kort'}`);
    } catch (e) { console.log(`Hoogteprofiel ${rit.id} lukt nu niet: ${e.message}`); }
  }
  if (veranderd) await schrijfJson(INDEX, index);
}

// ---------- Welke geplande routes zijn met deze rit gereden? ----------
// Na afloop (4 uur stil, zodat een lange pauze de route niet te vroeg afsluit): per route/dag het deel van de route waar de rit binnen 300 m langs kwam.
// ≥ 50% = gereden. Losse route → gereden: true (de Pi verplaatst hem dan naar de map Gereden).
// Reis → per dag bijhouden; pas gereden als de laatste dag ≥ 50% is. Vaste routes worden nooit 'gereden'.
// (Pushes van een Action starten geen andere Actions, dus we werken routes.json en <naam>.json hier zelf bij.)
const BINNEN = 300;
function rooster(pts) {
  const r = new Map();
  for (const p of pts) {
    const k = Math.floor(p[0] / 0.0027) + ',' + Math.floor(p[1] / 0.0043);
    (r.get(k) || r.set(k, []).get(k)).push(p);
  }
  return r;
}
function dichtbij(r, p) {
  const a = Math.floor(p[0] / 0.0027), b = Math.floor(p[1] / 0.0043);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    for (const q of r.get((a + i) + ',' + (b + j)) || []) if (meter(p, q) < BINNEN) return true;
  }
  return false;
}
function dekking(punten, r) {
  let totaal = 0, gedaan = 0;
  for (let i = 1; i < punten.length; i++) {
    const stuk = meter(punten[i - 1], punten[i]);
    if (stuk > 2000) continue;                       // gat (privacyzone uitgeknipt)
    totaal += stuk;
    if (dichtbij(r, punten[i - 1]) && dichtbij(r, punten[i])) gedaan += stuk;
  }
  return totaal ? gedaan / totaal : 0;
}
async function routesBijwerken() {
  const index = await leesJson(INDEX, []);
  const lijst = await leesJson('routes/routes.json', []);
  let indexAnders = false, lijstAnders = false;
  for (const rit of index.slice(0, 10)) {
    if (Date.now() - rit.eind < 4 * 3600e3 || rit.routesVoor === rit.eind) continue;   // na een lange lunch kan hij nog verder
    const detail = await leesJson(`${RIT_MAP}/${rit.id}.json`, null);
    if (!detail) continue;
    const ritPts = rit.sessies.flatMap(s => detail.segmenten[s] || []).filter(Boolean);
    const r = rooster(ritPts);
    const gevonden = [];
    for (const item of lijst) {
      if (item.voorbeeld) continue;
      if (item.datum && item.datum > new Date(rit.eind).toISOString().slice(0, 10)) continue;  // pas later gemaakt
      const route = await leesJson(`routes/${item.naam}.json`, null);
      if (!route) continue;
      for (const [d, dag] of route.dagen.entries()) {
        const pct = dekking(dag.punten, r);
        if (pct >= 0.5) gevonden.push({ item, route, dag: d, pct });
      }
    }
    rit.routes = gevonden.map(g => ({ naam: g.item.naam, titel: g.item.titel, dag: g.route.dagen.length > 1 ? g.dag + 1 : null, pct: Math.round(g.pct * 100) }));
    rit.routesVoor = rit.eind;
    detail.routes = rit.routes;                     // ook op de ritpagina tonen
    await schrijfJson(`${RIT_MAP}/${rit.id}.json`, detail);
    indexAnders = true;
    for (const g of gevonden) {
      console.log(`Rit ${rit.id}: ${g.item.titel}${g.route.dagen.length > 1 ? ' dag ' + (g.dag + 1) : ''} ${Math.round(g.pct * 100)}% gereden`);
      if (g.item.vast || g.item.gereden) continue;
      const opzetPad = `routes/${g.item.naam}/route.json`;
      const opzet = await leesJson(opzetPad, null);
      if (!opzet) continue;
      opzet.gereden_dagen = opzet.gereden_dagen || {};
      opzet.gereden_dagen[g.dag + 1] = { pct: Math.round(g.pct * 100), rit: rit.id };
      const klaar = g.dag === g.route.dagen.length - 1;      // losse route, of de laatste dag van een reis
      if (klaar) {
        opzet.gereden = true;
        const pcts = Object.values(opzet.gereden_dagen).map(x => x.pct);
        g.route.gereden = g.item.gereden = true;
        g.route.gereden_pct = g.item.gereden_pct = Math.round(pcts.reduce((a, b) => a + b, 0) / g.route.dagen.length);
        g.route.gereden_op = g.item.gereden_op = rit.id;
        await writeFile(`routes/${g.item.naam}.json`, JSON.stringify(g.route) + '\n');
        lijstAnders = true;
      }
      await schrijfJson(opzetPad, opzet);
    }
  }
  if (indexAnders) await schrijfJson(INDEX, index);
  if (lijstAnders) await schrijfJson('routes/routes.json', lijst);
}

// ---------- Reizen uit doorlopende ritten ----------
// Opeenvolgende dagen (uit detail.dagen van de ritten) die niet thuis eindigen en de volgende dag niet thuis
// beginnen, vormen samen een reis (rustdag ertussen mag). Vanaf 2 dagen komt hij op het tabblad Reizen, in
// hetzelfde formaat als een geplande route (reizen/<naam>.json), met plaatsnamen, hoogtemeters en klimmen.
// Alleen afgelopen dagen (3 uur stil, of er is al een volgende dag) komen erin; elke dag wordt één keer
// uitgerekend en daarna bewaard. Een zelf gegeven naam (titelZelf, via de stuurpagina) blijft staan.
const NACHT_MS = 4 * 3600e3;
const RUW = '.ruw';                        // cache van de Bryton-historie (actions/cache, niet in git)
const MAANDEN = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
function dagVan(ms) { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(new Date(ms)); }
function dagenTussen(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400e3); }
function datumTekst(a, b) {
  const [ja, ma, da] = a.split('-').map(Number), [jb, mb, db] = b.split('-').map(Number);
  if (a === b) return `${da} ${MAANDEN[ma - 1]} ${ja}`;
  if (ja === jb && ma === mb) return `${da} – ${db} ${MAANDEN[mb - 1]} ${jb}`;
  if (ja === jb) return `${da} ${MAANDEN[ma - 1]} – ${db} ${MAANDEN[mb - 1]} ${jb}`;
  return `${da} ${MAANDEN[ma - 1]} ${ja} – ${db} ${MAANDEN[mb - 1]} ${jb}`;
}
async function plaatsVan(p) {
  try {
    await wacht(1100);                                               // Nominatim: max. 1 vraag per seconde
    const a = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&accept-language=nl&lat=${p[0]}&lon=${p[1]}`,
      { headers: { 'user-agent': 'volgjohnny.nl archief (github.com/johnnyuitterhoeve-cell/volgjohnny)' } });
    const ad = (await a.json()).address || {};
    return ad.village || ad.town || ad.city || ad.hamlet || ad.municipality || ad.suburb || null;
  } catch { return null; }
}
async function reizenBijwerken() {
  const index = await leesJson(INDEX, []);
  const lijst = await leesJson('reizen/reizen.json', []);
  // alle dagstukken, oud → nieuw; stukken op dezelfde kalenderdag horen bij elkaar
  const stukken = [];
  for (const rit of [...index].reverse()) {
    if (!rit.dagen) continue;                     // ritten van vóór deze functie
    const d = await leesJson(`${RIT_MAP}/${rit.id}.json`, null);
    for (const st of (d && d.dagen) || []) stukken.push({ ...st, rit: rit.id, routes: rit.routes || [], pts: (d.segmenten[st.sessie] || []).slice(st.van, st.tot + 1) });
  }
  const dagen = [];
  for (const st of stukken) {
    const dag = dagVan(st.start), vorige = dagen[dagen.length - 1];
    if (vorige && vorige.dag === dag) { vorige.stukken.push(st); continue; }
    dagen.push({ dag, stukken: [st] });
  }
  // ketens: vorige dag niet thuis geëindigd, deze dag niet thuis begonnen, hooguit 1 rustdag ertussen
  const ketens = [];
  let keten = [];
  for (const d of dagen) {
    const v = keten[keten.length - 1];
    const sluitAan = v && !v.stukken[v.stukken.length - 1].thuisEind && !d.stukken[0].thuisBegin && dagenTussen(v.dag, d.dag) <= 2;
    if (!sluitAan) { if (keten.length >= 2) ketens.push(keten); keten = []; }
    keten.push(d);
  }
  if (keten.length >= 2) ketens.push(keten);
  const automatisch = new Set(lijst.filter(r => r.automatisch).map(r => r.naam));
  const nu = Date.now();
  let anders = false;
  for (const k of ketens) {
    const naam = 'reis-' + k[0].dag;
    const klaar = k.filter((d, i) => i < k.length - 1 || nu - d.stukken[d.stukken.length - 1].eind > 3 * 3600e3);
    if (!klaar.length) continue;
    const oud = await leesJson(`reizen/${naam}.json`, null);
    if (oud && !oud.automatisch) continue;        // zelfde naam als een handgemaakte reis: niet aankomen
    automatisch.delete(naam);
    const sleutel = d => d.stukken.map(s => `${s.sessie}:${s.start}:${s.eind}`).join('|');
    const bewaard = new Map(((oud && oud.dagen) || []).map(d => [d.sleutel, d]));
    const eindDag = k[k.length - 1].dag, bezig = klaar.length < k.length;
    if (oud && oud.dagen.length === klaar.length && klaar.every((d, i) => oud.dagen[i].sleutel === sleutel(d)) &&
        oud.bezig === bezig && oud.ondertitel === datumTekst(k[0].dag, eindDag)) continue;   // niets nieuws
    console.log(`Reis ${naam}: ${klaar.length} dag(en)`);
    const uitDagen = [];
    let totaalKm = 0;
    for (const d of klaar) {
      const sl = sleutel(d);
      let dag = bewaard.get(sl);
      if (dag) {                                    // al uitgerekend: alleen de km-teller over de hele reis bijwerken
        const verschuif = totaalKm - dag.punten[0][3];
        dag.punten = dag.punten.map(p => [p[0], p[1], p[2], +(p[3] + verschuif).toFixed(3)]);
      } else {
        const ruw = d.stukken.flatMap(s => s.pts).filter(Boolean);
        if (ruw.length < 2) continue;
        let lengte = 0; for (let i = 1; i < ruw.length; i++) lengte += afstandM(ruw[i - 1], ruw[i]);
        const pts = dunUit(ruw.map(p => [p[0], p[1], null]), lengte);
        await vulHoogte(pts);
        const punten = pts.map(p => [p[0], p[1], Math.round(p[2]), +(totaalKm + p[3] / 1000).toFixed(3)]);
        const g = glad(punten.map(p => p[2]), punten.map(p => p[3]));
        let op = 0, af = 0;
        for (let i = 1; i < g.length; i++) { const v = g[i] - g[i - 1]; if (v > 0) op += v; else af -= v; }
        const klimmen = vindKlimmen(punten);
        const namen = await noemToppen(klimmen.map(c => [punten[c.tot][0], punten[c.tot][1]]));
        klimmen.forEach((c, i) => { c.top = namen[i] || null; });
        const eerste = d.stukken[0], laatste = d.stukken[d.stukken.length - 1];
        const van = eerste.thuisBegin ? 'Thuis' : await plaatsVan(ruw[0]);
        const naar = laatste.thuisEind ? 'Thuis' : await plaatsVan(ruw[ruw.length - 1]);
        const hoog = punten.map(p => p[2]);
        dag = { sleutel: sl, datum: d.dag, titel: van && naar && van !== naar ? `${van} – ${naar}` : (naar || van || `Dag ${uitDagen.length + 1}`),
          km: +(lengte / 1000).toFixed(1), op: Math.round(op), af: Math.round(af), hoogste: Math.max(...hoog), laagste: Math.min(...hoog),
          punten, klimmen, ritten: [...new Set(d.stukken.map(s => s.rit))] };
        console.log(`  dag ${uitDagen.length + 1} (${d.dag}): ${dag.titel}, ${dag.km} km, ${dag.op} hm`);
      }
      totaalKm += dag.km;
      uitDagen.push(dag);
    }
    if (uitDagen.length < 1) continue;
    // naam: zelf gegeven > geplande reis die het archief herkende > datum
    // rit.routes = [{ naam, titel, dag (alleen bij meerdaagse routes), pct }] uit routesBijwerken
    const gepland = [...new Set(k.flatMap(d => d.stukken.flatMap(s => s.routes)).filter(r => r && r.dag != null).map(r => r.titel))];
    const titel = oud && oud.titelZelf ? oud.titel : gepland[0] || `Reis ${datumTekst(k[0].dag, eindDag).replace(/ \d{4}$/, '')}`;
    const reis = { naam, titel, ...(oud && oud.titelZelf ? { titelZelf: true } : {}), ondertitel: datumTekst(k[0].dag, eindDag),
      gemaakt: new Date().toISOString(), automatisch: true, reis: true, slaapplekken_verborgen: false, start: k[0].dag,
      bezig, ritten: [...new Set(k.flatMap(d => d.stukken.map(s => s.rit)))],
      km: +totaalKm.toFixed(1), op: uitDagen.reduce((x, d) => x + d.op, 0), dagen: uitDagen };
    await mkdir('reizen', { recursive: true });
    await writeFile(`reizen/${naam}.json`, JSON.stringify(reis) + '\n');
    const regel = { naam, titel: reis.titel, ondertitel: reis.ondertitel, km: reis.km, op: reis.op, dagen: uitDagen.length,
      vorm: vormPad(uitDagen.map(d => d.punten.map(p => [p[0], p[1]]))), start: reis.start, einde: uitDagen[uitDagen.length - 1].datum, automatisch: true };
    const i = lijst.findIndex(r => r.naam === naam);
    if (i >= 0) lijst[i] = regel; else lijst.push(regel);
    for (const id of reis.ritten) {
      const r = index.find(x => x.id === id); if (r) r.reis = naam;
      const det = await leesJson(`${RIT_MAP}/${id}.json`, null);
      if (det && det.reis !== naam) { det.reis = naam; det.reisTitel = reis.titel; await schrijfJson(`${RIT_MAP}/${id}.json`, det); }
      else if (det && det.reisTitel !== reis.titel) { det.reisTitel = reis.titel; await schrijfJson(`${RIT_MAP}/${id}.json`, det); }
    }
    anders = true;
  }
  // automatische reizen die niet meer bestaan (bijv. rit verwijderd): uit het overzicht
  for (const weg of automatisch) { const i = lijst.findIndex(r => r.naam === weg); if (i >= 0) { lijst.splice(i, 1); anders = true; } }
  if (anders) {
    lijst.sort((a, b) => String(b.start).localeCompare(String(a.start)));
    await schrijfJson('reizen/reizen.json', lijst);
    await schrijfJson(INDEX, index);
  }
}

// ---------- Geleerde rondjes ----------
// Ritten die je vaker rijdt (≥ 3 keer grotendeels dezelfde wegen: elk ≥ 80% binnen 300 m van de ander, afstand
// hooguit 25% anders) worden een voorstel in geleerd/kandidaten.json, met een GPX van de meest gereden variant.
// De Pi meldt het via ntfy; met "bewaar rondje 1 <naam>" wordt het een vaste route (map Vast) op de dagen
// waarop je het reed. Ritten die al bij een geplande/vaste route horen tellen niet mee.
const LEER_MIN = 3, LEER_GELIJK = 0.8;
const DAGKORT = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];
function amsterdam(ms) { return new Date(new Date(ms).toLocaleString('en-US', { timeZone: 'Europe/Amsterdam' })); }
function gpxVan(naam, pts) {
  const esc = t => String(t).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  return '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="volgjohnny.nl" xmlns="http://www.topografix.com/GPX/1/1">\n' +
    `<trk><name>${esc(naam)}</name><trkseg>\n` + pts.map(p => `<trkpt lat="${p[0]}" lon="${p[1]}"/>`).join('\n') + '\n</trkseg></trk>\n</gpx>\n';
}
async function rondjesLeren() {
  const index = await leesJson(INDEX, []);
  const pad = 'geleerd/kandidaten.json';
  const kand = await leesJson(pad, []);
  const klaar = index.filter(r => Date.now() - r.eind > 4 * 3600e3 && Date.now() - r.start < 180 * 86400e3 && r.afstand > 3000).slice(0, 80);
  const nieuw = klaar.filter(r => r.geleerdVoor !== r.eind).reverse();     // oudste eerst
  if (!nieuw.length) return;
  const cache = new Map();
  async function spoor(r) {
    if (!cache.has(r.id)) {
      const d = await leesJson(`${RIT_MAP}/${r.id}.json`, null);
      const pts = d ? r.sessies.flatMap(s => d.segmenten[s] || []).filter(Boolean) : [];
      cache.set(r.id, { pts, r: rooster(pts) });
    }
    return cache.get(r.id);
  }
  async function gelijk(a, b) {
    if (a.id === b.id) return 1;
    if (Math.abs(a.afstand - b.afstand) > 0.25 * Math.max(a.afstand, b.afstand)) return 0;
    const x = await spoor(a), y = await spoor(b);
    if (x.pts.length < 10 || y.pts.length < 10) return 0;
    return Math.min(dekking(x.pts, y.r), dekking(y.pts, x.r));
  }
  const perId = new Map(index.map(r => [r.id, r]));
  const ingedeeld = new Set(kand.flatMap(k => k.ritten));
  async function vernieuw(k) {                      // dagen, tijd, km en de meest gereden variant
    const ritten = k.ritten.map(id => perId.get(id)).filter(Boolean);
    let best = ritten[0], bestScore = -1;
    for (const a of ritten.slice(-10)) {
      let som = 0; for (const b of ritten.slice(-10)) som += await gelijk(a, b);
      if (som > bestScore) { bestScore = som; best = a; }
    }
    const tijden = ritten.map(r => amsterdam(r.start)).map(d => d.getHours() * 60 + d.getMinutes()).sort((a, b) => a - b);
    const mid = tijden[Math.floor(tijden.length / 2)];
    Object.assign(k, {
      voorbeeld: best.id,
      km: Math.round(best.afstand / 100) / 10,
      dagen: [...new Set(ritten.map(r => amsterdam(r.start).getDay()))].sort(),
      tijd: String(Math.floor(mid / 60)).padStart(2, '0') + ':' + String(mid % 60).padStart(2, '0'),
      keer: ritten.length
    });
    await mkdir('geleerd', { recursive: true });
    await writeFile(`geleerd/${k.id}.gpx`, gpxVan(`Rondje ${k.nr}`, (await spoor(best)).pts));
  }
  let anders = false;
  for (const rit of nieuw) {
    rit.geleerdVoor = rit.eind; anders = true;
    if (ingedeeld.has(rit.id) || (rit.routes && rit.routes.length)) continue;
    let bij = null;
    for (const k of kand) { const v = perId.get(k.voorbeeld); if (v && await gelijk(rit, v) >= LEER_GELIJK) { bij = k; break; } }
    if (bij) {
      bij.ritten.push(rit.id); ingedeeld.add(rit.id);
      if (bij.status !== 'weg') { await vernieuw(bij); console.log(`Rit ${rit.id} hoort bij geleerd rondje ${bij.nr} (${bij.keer}×)`); }
      continue;
    }
    const maatjes = [];
    for (const ander of klaar) {
      if (ander.id === rit.id || ingedeeld.has(ander.id) || (ander.routes && ander.routes.length)) continue;
      if (await gelijk(rit, ander) >= LEER_GELIJK) maatjes.push(ander.id);
    }
    if (maatjes.length + 1 >= LEER_MIN) {
      const nr = Math.max(0, ...kand.map(k => k.nr)) + 1;
      const k = { id: `rondje-${nr}`, nr, ritten: [...maatjes, rit.id], status: 'nieuw', gevonden: new Date().toISOString() };
      k.ritten.forEach(id => ingedeeld.add(id));
      await vernieuw(k);
      kand.push(k);
      console.log(`Nieuw geleerd rondje ${nr}: ${k.keer}× gereden, ${k.km} km, ${k.dagen.map(d => DAGKORT[d]).join('/')} rond ${k.tijd}`);
    }
  }
  if (kand.length) { await mkdir('geleerd', { recursive: true }); await schrijfJson(pad, kand); }
  if (anders) await schrijfJson(INDEX, index);
}

// ---------- Pauzes (≥ 5 min stil: de rijtijd loopt niet op; de Bryton pauzeert vanzelf) ----------
const PAUZE_MS = 5 * 60000;
const ETEN = /^(cafe|restaurant|bar|pub|fast_food|ice_cream|biergarten|food_court|bakery|coffee|pastry|deli|confectionery)$/;
function pauzesUit(hist, sessie) {
  const uit = [];
  let top = -1, sinds = null, plek = null, km = 0;
  const sluit = (tot, bezig) => {
    if (sinds != null && tot - sinds >= PAUZE_MS) uit.push({ sessie, van: sinds, tot, min: Math.round((tot - sinds) / 60000), lat: plek[0], lng: plek[1], ...(bezig ? { bezig: true } : {}), _m: km });
  };
  for (const p of hist) {
    if (p.ridetime == null) continue;
    if (p.ridetime > top) { sluit(p.timestamp, false); top = p.ridetime; sinds = p.timestamp; plek = [p.location.lat, p.location.lng]; km = p.distance || 0; }
  }
  if (hist.length) sluit(hist[hist.length - 1].timestamp, true);
  // Stilstand in de laatste kilometer is thuiskomen (nog even napraten, wachten), geen pauze.
  // (Rijdt hij daarna toch nog verder, dan groeit de afstand en telt de pauze alsnog.)
  const eindM = hist.length ? (hist[hist.length - 1].distance || 0) : 0;
  return uit.filter(p => eindM - p._m >= 1000).map(p => { delete p._m; return p; });
}
async function benoemPauze(p) {
  if (binnenZone([p.lat, p.lng])) { p.lat = p.lng = null; return; }   // thuis: geen plek
  p.lat = +p.lat.toFixed(5); p.lng = +p.lng.toFixed(5);
  try {
    await wacht(1100);                                               // Nominatim: max. 1 vraag per seconde
    const a = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=nl&lat=${p.lat}&lon=${p.lng}`,
      { headers: { 'user-agent': 'volgjohnny.nl archief (github.com/johnnyuitterhoeve-cell/volgjohnny)' } });
    const j = await a.json();
    const ad = j.address || {};
    p.plaats = ad.village || ad.town || ad.city || ad.hamlet || ad.suburb || ad.municipality || null;
    p.koffie = (ETEN.test(j.type || '') && /^(amenity|shop)$/.test(j.category || '')) || (!!(ad.village || ad.town || ad.city) && p.min >= 10);
  } catch { /* zonder naam is ook goed */ }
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
    for (const s of Object.keys(detail.segmenten)) {
      const dagen = (detail.dagen || []).filter(d => d.sessie === s);
      if (!dagen.length) { detail.segmenten[s] = prive(detail.segmenten[s]); continue; }
      // per dag, zodat de dagscheiding (van/tot) blijft kloppen als de zone groter wordt
      const oud = detail.segmenten[s], seg = [];
      for (const d of dagen) {
        const pts = prive(oud.slice(d.van, d.tot + 1));
        if (seg.length && pts.length) seg.push(null);
        d.van = seg.length; for (const q of pts) seg.push(q); d.tot = seg.length - 1;
      }
      detail.segmenten[s] = seg;
    }
    if (detail.profiel) detail.profiel.punten = detail.profiel.punten.filter(p => !binnenZone(p));
    for (const p of detail.pauzes || []) if (p.lat != null && binnenZone([p.lat, p.lng])) { p.lat = p.lng = null; p.plaats = null; }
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
  // SESSIE=<code> (handmatig starten) archiveert die Bryton-sessie, ook als het script hem niet meer geeft
  const r = process.env.SESSIE ? { actief: true, id: process.env.SESSIE } : await haalJson(SCRIPT_URL);
  if (!r.actief) { console.log('Geen (recente) rit.'); return; }
  const sessie = r.id || (/[?&]id=([\w-]+)/.exec(r.link || '') || [])[1];
  if (!sessie) { console.log('Geen rit-code.'); return; }

  const api = `https://gr${sessie.split('-')[0]}.brytonsport.com/api/v1/report/${sessie}`;
  // Bryton-historie: wat we vorige keer al hadden staat in .ruw/ (GitHub Actions-cache, niet in git, niet op
  // de site); alleen het stuk daarna ophalen. Zo blijft een reis van weken licht. Punten in de privacyzone staan
  // daar op het (openbare) middelpunt van de zone, nooit op de echte plek.
  const hist = [];
  const ruwPad = `${RUW}/${sessie}.json`;
  const bewaard = await leesJson(ruwPad, null);
  if (Array.isArray(bewaard) && bewaard.length > 1) {
    const eerste = (await haalJson(`${api}/history?skip=0&limit=1`))?.result?.data?.[0];
    const laatsteB = (await haalJson(`${api}/history?skip=${bewaard.length - 1}&limit=1`))?.result?.data?.[0];
    if (eerste && laatsteB && eerste.timestamp === bewaard[0].timestamp && laatsteB.timestamp === bewaard[bewaard.length - 1].timestamp) {
      for (const p of bewaard) hist.push(p);
      console.log(`Historie: ${bewaard.length} punten uit de cache`);
    } else console.log('Historie in de cache klopt niet meer (nieuwe rit op dezelfde link?): alles opnieuw');
  }
  for (let skip = hist.length; skip < 2_000_000; skip += 100) {
    const d = await haalJson(`${api}/history?skip=${skip}&limit=100`);
    const data = d?.result?.data || [];
    for (const p of data) hist.push(p);
    if (data.length < 100) break;
  }
  if (!hist.length) { console.log('Nog geen punten.'); return; }
  await mkdir(RUW, { recursive: true });
  await writeFile(ruwPad, JSON.stringify(hist.map(p => {
    const loc = binnenZone([p.location.lat, p.location.lng]) && PRIVACY ? { lat: PRIVACY.lat, lng: PRIVACY.lng } : p.location;
    return { timestamp: p.timestamp, location: { lat: loc.lat, lng: loc.lng }, speed: p.speed, ridetime: p.ridetime,
             triptime: p.triptime, distance: p.distance, state: p.state };
  })));
  const huidig = await haalJson(`${api}/current`).catch(() => ({}));
  const nu = Object.values(huidig)[0];
  const laatste = nu && nu.timestamp >= hist[hist.length - 1].timestamp ? nu : hist[hist.length - 1];

  await mkdir(RIT_MAP, { recursive: true });
  const index = await leesJson(INDEX, []);

  // Bryton gebruikt één Live Track-link soms de hele dag: een tweede rit krijgt dezelfde sessie, maar de
  // historie begint opnieuw (eerste punt later). Rit = sessie + begintijd van die historie.
  // Gebruikt Bryton een link opnieuw (dagen later), dan staan oude punten vooraan in de historie. Die liggen
  // soms alleen in de privacyzone en worden dan niet getoond: de rit begint bij het eerste stuk dat wel getoond wordt.
  let ritBegin = hist[0];
  for (let i = 0, van = 0; i <= hist.length; i++) {
    if (i < hist.length && (i === 0 || hist[i].timestamp - hist[i - 1].timestamp < NACHT_MS)) continue;
    if (hist.slice(van, i).some(p => !binnenZone([p.location.lat, p.location.lng]))) { ritBegin = hist[van]; break; }
    van = i;
  }
  const startVan = (x, s) => (x.sessieStart && x.sessieStart[s]) || x.start;
  const metSessie = index.filter(x => x.sessies.includes(sessie));
  let rit = metSessie.find(x => Math.abs(startVan(x, sessie) - hist[0].timestamp) < 10 * 60000);
  if (!rit && metSessie.length) {
    rit = { id: ritNaam(ritBegin.timestamp), start: ritBegin.timestamp, sessies: [sessie] };
    index.unshift(rit);
    console.log(`Nieuwe rit ${rit.id} (zelfde Live Track-link als ${metSessie[0].id})`);
  }
  if (!rit) {
    const eerste = hist[0];
    // Een andere Live Track-link is altijd een nieuwe rit. Hervatten (na een pauze of stop) gebeurt binnen
    // dezelfde link: dat vangt de sessie-regel hierboven op.
    rit = { id: ritNaam(ritBegin.timestamp), start: ritBegin.timestamp, sessies: [sessie] };
    index.unshift(rit);
    console.log(`Nieuwe rit ${rit.id}`);
  }

  rit.sessieStart = { ...(rit.sessieStart || {}), [sessie]: hist[0].timestamp };
  const bestand = `${RIT_MAP}/${rit.id}.json`;
  const detail = await leesJson(bestand, { id: rit.id, segmenten: {} });
  // Doorlopende rit over meerdere dagen: knip op de nachten (≥ 4 uur geen punten, of ≥ 6 uur stil).
  // Elke dag wordt een stuk in het segment (gescheiden door null), en detail.dagen zegt welk stuk welke dag is.
  const lange = pauzesUit(hist, sessie).filter(p => p.min >= 360).map(p => p.tot);
  const seg = [], dagen = [];
  let begin = 0;
  for (let i = 1; i <= hist.length; i++) {
    const knip = i === hist.length || hist[i].timestamp - hist[i - 1].timestamp >= NACHT_MS ||
      lange.some(t => hist[i - 1].timestamp < t && hist[i].timestamp >= t);
    if (!knip) continue;
    const stuk = hist.slice(begin, i);
    const pts = prive(stuk.map(p => [+p.location.lat.toFixed(5), +p.location.lng.toFixed(5)]));
    begin = i;
    if (!pts.length) continue;
    if (seg.length) seg.push(null);
    const van = seg.length;
    for (const q of pts) seg.push(q);
    const plek = p => [p.location.lat, p.location.lng];
    dagen.push({ sessie, van, tot: seg.length - 1, start: stuk[0].timestamp, eind: stuk[stuk.length - 1].timestamp,
      thuisBegin: binnenZone(plek(stuk[0])), thuisEind: binnenZone(plek(stuk[stuk.length - 1])),
      km: Math.round(((stuk[stuk.length - 1].distance || 0) - (stuk[0].distance || 0)) / 100) / 10 });
  }
  detail.segmenten[sessie] = seg;
  detail.histN = { ...(detail.histN || {}), [sessie]: hist.length };     // live.js: zoveel Bryton-punten zitten hierin
  detail.dagen = (detail.dagen || []).filter(d => d.sessie !== sessie).concat(dagen).sort((a, b) => a.start - b.start);
  rit.dagen = detail.dagen.length;
  const eind = hist[hist.length - 1];
  // met de club (TCA)? club.json van de knop op de stuurpagina, alleen als die over de dag van deze rit gaat
  const club = await leesJson('club.json', null);
  const ritDag = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(new Date(rit.start));
  if (club && club.datum === ritDag) rit.club = !!club.club;
  if (rit.club) detail.club = true; else delete detail.club;
  detail.eindThuis = !!(eind && binnenZone([eind.location.lat, eind.location.lng]));   // live.js: thuis = nooit 'rust uit in …'
  const maxNu = Math.max(0, ...hist.map(p => p.speed).filter(v => v > 0 && v < 150));   // 6553,5 = 'geen meting'
  // pauzes van deze sessie opnieuw bepalen; plaatsnamen van eerder hergebruiken
  const oud = (detail.pauzes || []).filter(p => p.sessie === sessie);
  const nieuw = pauzesUit(hist, sessie);
  for (const p of nieuw) {
    const eerder = oud.find(o => o.van === p.van);
    if (eerder && 'plaats' in eerder) Object.assign(p, { lat: eerder.lat, lng: eerder.lng, plaats: eerder.plaats, koffie: eerder.koffie });
    else if (!p.bezig || p.min >= 10) await benoemPauze(p);
    else { p.lat = binnenZone([p.lat, p.lng]) ? null : +p.lat.toFixed(5); p.lng = p.lat == null ? null : +p.lng.toFixed(5); }
  }
  detail.pauzes = (detail.pauzes || []).filter(p => p.sessie !== sessie).concat(nieuw).sort((a, b) => a.van - b.van);
  const segmenten = rit.sessies.map(s => detail.segmenten[s]).filter(Boolean);

  // Bryton telt afstand en rijtijd door over een hervatte rit, dus de laatste waarde is het totaal
  Object.assign(rit, {
    eind: laatste.timestamp,
    afstand: laatste.distance || 0,          // meter
    rijtijd: laatste.ridetime || 0,          // seconden in beweging
    duur: laatste.triptime || 0,             // seconden totaal
    pauzes: detail.pauzes.length,
    max: Math.round(Math.max(rit.max > 0 && rit.max < 150 ? rit.max : 0, maxNu) * 10) / 10,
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

main()
  .then(profielenBijwerken)
  .then(routesBijwerken)
  .then(rondjesLeren)
  .then(reizenBijwerken)
  .catch(e => { console.error(e); process.exit(1); });
