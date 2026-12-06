// Volg Johnny — meldingen bij vertrek (Cloudflare Worker)
//
// Wat het doet
//  - Bewaart wie meldingen wil (Web Push-aanmeldingen van de Volg Johnny-app) in KV.
//  - Kijkt elke minuut (Cron Trigger) bij het Google-script of er een NIEUWE rit is begonnen.
//    Zo ja: een melding naar iedereen ("Johnny is vertrokken"). Een hervatte rit (zelfde Bryton-sessie) telt niet.
//  - Meldingen zonder inhoud ("tickle"): de app haalt de tekst zelf op bij /laatste. Daardoor is alleen een
//    VAPID-handtekening nodig en geen versleuteling, en er zijn GEEN geheimen om in te stellen: de sleutels
//    maakt de worker de eerste keer zelf aan en bewaart ze in KV.
//
// Instellen (Cloudflare-dashboard): Worker met deze code, KV-namespace gekoppeld als binding "VJ",
// Cron Trigger "* * * * *". Klaar.
//
// Adressen
//  GET  /sleutel      → { publicKey }               (nodig om je aan te melden)
//  POST /aanmelden    ← PushSubscription (JSON)     → { ok }
//  POST /afmelden     ← { endpoint }                → { ok }
//  POST /test         ← { endpoint }                → stuurt alleen naar dat ene toestel een proefmelding
//  GET  /laatste      → { titel, tekst, url, tijd }  (de app toont dit bij een melding)
//  GET  /status       → { aangemeld, laatsteRit }
//  POST /eigenaar     ← { endpoint } + Authorization: Bearer <inbox-sleutel>  → dit toestel krijgt ook Johnny's eigen meldingen
//  POST /voor-johnny  ← { titel, tekst, url } + Authorization: Bearer <inbox-sleutel>  → alleen naar Johnny's toestellen (Pi)
//  Bewijs dat het Johnny is: de sleutel moet bij de PRIVÉ inbox-repository kunnen (GitHub controleert dat);
//  de worker bewaart de sleutel zelf niet, alleen een vingerafdruk een dag lang.

const SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbzcBnyV376SO_-_Hg8-GMpIrOOg2_t5mL4VVxR1YcaxaGQETP3gK6xpf7CbVyvtMF0M/exec?format=json';
const SITE = 'https://volgjohnny.nl';
const TOEGESTAAN = [SITE, 'https://www.volgjohnny.nl', 'https://johnnyuitterhoeve-cell.github.io'];
const VERS_MIN = 20;      // alleen melden als de rit hooguit 20 min geleden begon (niet bij een oude rit)

// ---------------------------------------------------------------- hulpjes
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const tekstB64u = s => b64u(new TextEncoder().encode(s));

function cors(req) {
  const o = req.headers.get('Origin') || '';
  return {
    'Access-Control-Allow-Origin': TOEGESTAAN.includes(o) ? o : SITE,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Vary': 'Origin'
  };
}
const json = (req, data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...cors(req) } });

async function sleutels(env) {
  let k = await env.VJ.get('vapid', 'json');
  if (k) return k;
  const paar = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  k = {
    prive: await crypto.subtle.exportKey('jwk', paar.privateKey),
    publiek: b64u(await crypto.subtle.exportKey('raw', paar.publicKey))
  };
  await env.VJ.put('vapid', JSON.stringify(k));
  return k;
}

async function vapidKop(env, endpoint) {
  const k = await sleutels(env);
  const kop = tekstB64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const inhoud = tekstB64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SITE }));
  const priv = await crypto.subtle.importKey('jwk', k.prive, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, new TextEncoder().encode(kop + '.' + inhoud));
  return `vapid t=${kop}.${inhoud}.${b64u(sig)}, k=${k.publiek}`;
}

async function sleutelVan(endpoint) {
  return 'sub:' + b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint))).slice(0, 32);
}

async function stuurNaar(env, sub, bericht) {
  if (bericht) await env.VJ.put('bericht:' + (await sleutelVan(sub.endpoint)).slice(4), JSON.stringify({ ...bericht, tijd: Date.now() }), { expirationTtl: 3600 });
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { 'TTL': '3600', 'Urgency': 'high', 'Content-Length': '0', 'Authorization': await vapidKop(env, sub.endpoint) }
  });
  if (r.status === 404 || r.status === 410) await env.VJ.delete(await sleutelVan(sub.endpoint));   // toestel afgemeld
  // laatste antwoord per pushdienst bewaren (zonder adres), te zien bij /status
  await env.VJ.put('antwoord:' + new URL(sub.endpoint).host, JSON.stringify({ status: r.status, tekst: (await r.text()).slice(0, 300), tijd: new Date().toISOString() }));
  return r.status;
}

async function alleAanmeldingen(env) {
  const uit = [];
  let cursor;
  do {
    const l = await env.VJ.list({ prefix: 'sub:', cursor });
    for (const k of l.keys) { const s = await env.VJ.get(k.name, 'json'); if (s) uit.push(s); }
    cursor = l.list_complete ? null : l.cursor;
  } while (cursor);
  return uit;
}

// ---------------------------------------------------------------- is dit Johnny? (sleutel van de privé inbox)
const INBOX = 'johnnyuitterhoeve-cell/volgjohnny-inbox';
async function isJohnny(env, req) {
  const m = /^Bearer\s+(\S{20,})$/.exec(req.headers.get('Authorization') || '');
  if (!m) return false;
  const vinger = 'johnny:' + b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(m[1]))).slice(0, 32);
  if (await env.VJ.get(vinger)) return true;
  const a = await fetch('https://api.github.com/repos/' + INBOX, {
    headers: { 'Authorization': 'Bearer ' + m[1], 'Accept': 'application/vnd.github+json', 'User-Agent': 'volgjohnny-push' }
  });
  if (!a.ok) return false;
  const repo = await a.json();
  if (!repo.private || String(repo.full_name).toLowerCase() !== INBOX) return false;
  await env.VJ.put(vinger, '1', { expirationTtl: 86400 });
  return true;
}

// ---------------------------------------------------------------- rijdt Johnny vandaag met de club?
async function metDeClub() {
  try {
    const c = await (await fetch(SITE + '/club.json?t=' + Date.now(), { cf: { cacheTtl: 0 } })).json();
    const vandaag = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(new Date());
    return !!(c && c.club && c.datum === vandaag);
  } catch (e) { return false; }
}

// ---------------------------------------------------------------- tekst om in WhatsApp te delen
async function deelTekst(wie) {
  let route = '';
  try {
    const vandaag = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(new Date());
    const actief = await (await fetch(SITE + '/routes/actief.json?t=' + Date.now(), { cf: { cacheTtl: 0 } })).json();
    if (actief && actief.modus === 'route' && actief.datum === vandaag && actief.route) {
      const lijst = await (await fetch(SITE + '/routes/routes.json?t=' + Date.now(), { cf: { cacheTtl: 0 } })).json();
      const r = (lijst || []).find(x => x.naam === actief.route);
      if (r) route = ` Vandaag ${r.titel}` + (actief.dag ? ` (dag ${actief.dag})` : ` (${Math.round(r.km)} km)`) + '.';
    }
  } catch (e) { /* zonder route */ }
  return (wie === 'TCA' ? 'We zijn vertrokken met TCA! 🚴' : 'Ik ben vertrokken! 🚴') + route + ' Volg me live: ' + SITE;
}

// ---------------------------------------------------------------- elke minuut: nieuwe rit?
// Hardlopen (Garmin): het script geeft alleen de begintijd door (uit de LiveTrack-mail), geen plek.
async function kijkOfJohnnyLoopt(env, r) {
  const begon = r.loop && Number(r.loop.begon);
  if (!begon) return 'geen loop';
  const vorige = Number(await env.VJ.get('laatsteLoop') || 0);
  if (Math.abs(vorige - begon) < 60000) return 'loop al gemeld';
  await env.VJ.put('laatsteLoop', String(begon));
  if (Date.now() - begon > VERS_MIN * 60000) return 'oude loop, niet gemeld';
  const tijd = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' }).format(new Date(begon));
  const volger = { titel: 'Johnny is gaan hardlopen 🏃', tekst: `Sinds ${tijd} aan het lopen.`, url: SITE + '/' };
  const eigen = { titel: 'Je loop is gemeld 🏃', tekst: 'Je volgers kregen een seintje. Tik om het ook in WhatsApp te delen.',
                  url: 'https://wa.me/?text=' + encodeURIComponent('Ik ga hardlopen! 🏃 Volg me live: ' + SITE + '/') };
  const subs = await alleAanmeldingen(env);
  const uit = await Promise.allSettled(subs.map(s => stuurNaar(env, s, s.eigenaar ? eigen : volger)));
  return `loop gemeld aan ${subs.length} (${uit.filter(u => u.status === 'fulfilled' && u.value < 300).length} gelukt)`;
}

async function kijkOfJohnnyVertrekt(env) {
  const a = await fetch(SCRIPT_URL, { redirect: 'follow', headers: { 'User-Agent': 'volgjohnny-push' } });
  if (!a.ok) return 'script ' + a.status;
  const r = await a.json();
  const loop = await kijkOfJohnnyLoopt(env, r);
  const m = /[?&]id=([\w-]+)/.exec(r.link || '');
  if (!r.actief || !m) return 'geen rit; ' + loop;
  const nu = r.nu || {};
  const begon = (nu.timestamp || 0) - ((nu.triptime || nu.ridetime || 0) * 1000);
  // Bryton gebruikt één Live Track-link soms de hele dag: rit = link + begintijd
  const sessie = m[1] + '@' + begon;
  const vorige = await env.VJ.get('laatsteRit');
  if (vorige) {
    const [vid, vbegon] = vorige.split('@');
    if (vid === m[1] && Math.abs(Number(vbegon) - begon) < 15 * 60000) return 'al gemeld';
  }
  await env.VJ.put('laatsteRit', sessie);
  if (Date.now() - begon > VERS_MIN * 60000) return 'oude rit, niet gemeld';   // te laat (rit liep al langer)
  const wie = await metDeClub() ? 'TCA' : 'Johnny';   // knop "Ik rijd met de club (TCA)" staat vandaag aan
  const tijd = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' }).format(new Date(begon || Date.now()));
  await env.VJ.put('laatste', JSON.stringify({ titel: `${wie} is vertrokken 🚴`, tekst: `Sinds ${tijd} onderweg. Tik om ${wie === 'TCA' ? 'de club' : 'hem'} live te volgen.`, url: SITE + '/', tijd: Date.now() }));
  // Volgers: "Johnny is vertrokken". Johnny's eigen telefoon: "Je bent live!" en een tik opent WhatsApp met
  // een kant-en-klaar bericht (hij kiest zelf de groep en verstuurt; WhatsApp zelf sturen kan niet netjes).
  const subs = await alleAanmeldingen(env);
  const wa = 'https://wa.me/?text=' + encodeURIComponent(await deelTekst(wie));
  const eigenBericht = { titel: 'Je bent live! 🚴', tekst: 'Tik om je link in WhatsApp te delen.', url: wa };
  const uitslag = await Promise.allSettled(subs.map(s => s.eigenaar ? stuurNaar(env, s, eigenBericht) : stuurNaar(env, s)));
  return `gemeld aan ${subs.length} (${uitslag.filter(u => u.status === 'fulfilled' && u.value < 300).length} gelukt)`;
}

// ---------------------------------------------------------------- adressen
export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors(req) });
    const pad = new URL(req.url).pathname;
    try {
      if (pad === '/sleutel') return json(req, { publicKey: (await sleutels(env)).publiek });
      if (pad === '/laatste') {                  // ?sub=<endpoint>: eigen bericht van dit toestel (proef / voor Johnny) telt mee
        const l = await env.VJ.get('laatste', 'json');
        const sub = new URL(req.url).searchParams.get('sub');
        const eigen = sub ? await env.VJ.get('bericht:' + (await sleutelVan(sub)).slice(4), 'json') : null;
        if (sub) await env.VJ.put('opgehaald:' + (await sleutelVan(sub)).slice(4, 16), JSON.stringify({ tijd: new Date().toISOString(), eigen: !!eigen }), { expirationTtl: 7 * 86400 });
        const nieuwste = eigen && (!l || eigen.tijd > l.tijd) ? eigen : l;
        return json(req, nieuwste || { titel: 'Volg Johnny', tekst: 'Tik om de live kaart te openen.', url: SITE + '/' });
      }
      if (pad === '/status') {
        const subs = await alleAanmeldingen(env);
        const diensten = {};
        for (const s of subs) { const h = new URL(s.endpoint).host; diensten[h] = (diensten[h] || 0) + 1; }
        const antwoorden = {};
        for (const h of Object.keys(diensten)) antwoorden[h] = await env.VJ.get('antwoord:' + h, 'json');
        const opgehaald = [];                        // controle: wanneer haalde elk toestel zijn laatste melding op (geen adressen)
        for (const s of subs) { const o = await env.VJ.get('opgehaald:' + (await sleutelVan(s.endpoint)).slice(4, 16), 'json'); opgehaald.push({ dienst: new URL(s.endpoint).host.split('.')[0], eigen: !!s.eigenaar, opgehaald: o && o.tijd }); }
        return json(req, { aangemeld: subs.length, eigen: subs.filter(s => s.eigenaar).length, diensten, antwoorden, opgehaald, laatsteRit: await env.VJ.get('laatsteRit'), laatsteLoop: await env.VJ.get('laatsteLoop') });
      }
      if (pad === '/loop') return json(req, { klaar: Number(await env.VJ.get('loopKlaar') || 0) });   // hardlopen: "klaar"-tik van Johnny
      if (req.method !== 'POST') return json(req, { fout: 'onbekend adres' }, 404);
      const body = await req.json();
      if (pad === '/voor-johnny') {
        if (!(await isJohnny(env, req))) return json(req, { fout: 'geen toegang' }, 403);
        const bericht = { titel: String(body.titel || 'Volg Johnny').slice(0, 80), tekst: String(body.tekst || '').slice(0, 300),
                          url: /^https:\/\/(www\.)?volgjohnny\.nl\//.test(body.url || '') ? body.url : SITE + '/stuur/' };
        const eigen = (await alleAanmeldingen(env)).filter(s => s.eigenaar);
        const uit = await Promise.allSettled(eigen.map(s => stuurNaar(env, s, bericht)));
        return json(req, { ok: true, toestellen: eigen.length, gelukt: uit.filter(u => u.status === 'fulfilled' && u.value < 300).length });
      }
      if (pad === '/loop-klaar') {                  // Johnny tikt "Klaar met lopen" (begintijd van die loop)
        if (!(await isJohnny(env, req))) return json(req, { fout: 'geen toegang' }, 403);
        await env.VJ.put('loopKlaar', String(Number(body.begon) || Date.now()));
        return json(req, { ok: true });
      }
      if (pad === '/voor-volgers') {                // bijv. "Johnny schreef een verslag": alle volgers, niet Johnny's eigen toestellen
        if (!(await isJohnny(env, req))) return json(req, { fout: 'geen toegang' }, 403);
        const bericht = { titel: String(body.titel || 'Volg Johnny').slice(0, 80), tekst: String(body.tekst || '').slice(0, 300),
                          url: /^https:\/\/(www\.)?volgjohnny\.nl\//.test(body.url || '') ? body.url : SITE + '/' };
        const volgers = (await alleAanmeldingen(env)).filter(s => !s.eigenaar);
        const uit = await Promise.allSettled(volgers.map(s => stuurNaar(env, s, bericht)));
        return json(req, { ok: true, toestellen: volgers.length, gelukt: uit.filter(u => u.status === 'fulfilled' && u.value < 300).length });
      }
      if (!body || typeof body.endpoint !== 'string' || !/^https:\/\//.test(body.endpoint) || body.endpoint.length > 1000) return json(req, { fout: 'ongeldig' }, 400);
      if (pad === '/aanmelden') {
        const was = await env.VJ.get(await sleutelVan(body.endpoint), 'json');
        await env.VJ.put(await sleutelVan(body.endpoint), JSON.stringify({ endpoint: body.endpoint, sinds: Date.now(), ...(was && was.eigenaar ? { eigenaar: true } : {}) }));
        return json(req, { ok: true });
      }
      if (pad === '/afmelden') { await env.VJ.delete(await sleutelVan(body.endpoint)); return json(req, { ok: true }); }
      if (pad === '/test') {
        const s = await env.VJ.get(await sleutelVan(body.endpoint), 'json');
        if (!s) return json(req, { fout: 'niet aangemeld' }, 404);
        const proef = s.eigenaar
          ? { titel: 'Jouw meldingen staan aan ✅', tekst: 'Hier krijg je ook berichtjes die alleen voor jou zijn.', url: SITE + '/stuur/' }
          : { titel: 'Meldingen staan aan ✅', tekst: 'Zo krijg je straks een seintje als Johnny vertrekt.', url: SITE + '/' };
        return json(req, { ok: true, status: await stuurNaar(env, s, proef) });
      }
      if (pad === '/eigenaar') {
        if (!(await isJohnny(env, req))) return json(req, { fout: 'geen toegang' }, 403);
        await env.VJ.put(await sleutelVan(body.endpoint), JSON.stringify({ endpoint: body.endpoint, sinds: Date.now(), eigenaar: true }));
        return json(req, { ok: true });
      }
      return json(req, { fout: 'onbekend adres' }, 404);
    } catch (e) {
      return json(req, { fout: String(e && e.message || e) }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(kijkOfJohnnyVertrekt(env).then(u => console.log('vertrek-check:', u)));
  }
};
