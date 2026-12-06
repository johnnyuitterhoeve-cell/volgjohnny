/**
 * VolgJohnny – eigen live-kaart van de huidige Bryton-rit.
 *
 * Werking: het script zoekt in jouw Gmail de nieuwste Bryton Live Track-mail,
 * haalt daaruit de rit-code, en vraagt bij Bryton de positie en route op.
 * De website toont dat op een eigen kaart en ververst elke 30 seconden.
 *
 * Het script leest ALLEEN mails van Bryton en verandert niets in je mailbox.
 * Let op: Bryton biedt deze gegevens niet officieel aan; als zij hun site
 * veranderen, kan de kaart stoppen met werken.
 */

// ===== Instellingen =====
var NAAM = 'Johnny';
// Hoe oud de laatste Bryton-mail maximaal mag zijn (in uren) om als "nu aan het rijden" te tellen.
var MAX_UUR = 12;
// Hoe ver terug (in dagen) naar een Bryton-mail gezocht wordt. Een hervatte rit stuurt geen nieuwe mail,
// dus zo lang kun je een rit pauzeren en later verder rijden.
var ZOEK_DAGEN = 14;
// Hardlopen (Garmin LiveTrack): hoe lang na de start-mail de site "Johnny loopt hard" toont (in uren).
var LOOP_UUR = 2;
// ========================

function doGet(e) {
  // volgjohnny.nl haalt de gegevens op via ...?format=json
  // Het hele spoor alleen met &punten=1 (reserve van de site); anders alleen rit-code en huidige positie.
  // Zo blijft het script ook bij lange ritten en reizen snel en binnen de dagelijkse limiet van Google.
  if (e && e.parameter && e.parameter.format === 'json') {
    return ContentService.createTextOutput(haalRit(e.parameter.punten === '1')).setMimeType(ContentService.MimeType.JSON);
  }
  return HtmlService.createHtmlOutput(PAGINA.replace(/__NAAM__/g, NAAM))
    .setTitle('Volg ' + NAAM)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL); // nodig voor de telefoon-app
}

/** Geeft de ritgegevens terug als JSON-tekst. metPunten: ook het hele spoor (zwaar bij lange ritten).
 *  Zonder argument (de eigen webpagina van het script, google.script.run) wel met spoor. */
function haalRit(metPunten) {
  if (metPunten === undefined) metPunten = true;
  var sleutel = metPunten ? 'rit-p' : 'rit';
  var cache = CacheService.getScriptCache();
  var bewaard = cache.get(sleutel);
  if (bewaard) return bewaard;

  var uit = { actief: false };
  var mail = zoekRitId_();
  if (mail) {
    var ritId = mail.id;
    var server = 'https://gr' + ritId.split('-')[0] + '.brytonsport.com/api/v1/report/' + ritId;
    var huidig = haalJson_(server + '/current');
    var nu = null;
    for (var k in huidig) { nu = huidig[k]; break; }
    var mailUren = (Date.now() - mail.datum.getTime()) / 3600000;
    var recent = nu && (Date.now() - nu.timestamp) < 20 * 60 * 1000; // positie < 20 min oud
    // Actief: mail van de laatste MAX_UUR, of een hervatte rit die weer posities stuurt.
    if (nu && (mailUren <= MAX_UUR || recent)) {
      var punten = [];
      for (var skip = 0; metPunten && skip < 20000; skip += 100) {
        var deel = haalJson_(server + '/history?skip=' + skip + '&limit=100');
        var data = (deel && deel.result && deel.result.data) || [];
        for (var i = 0; i < data.length; i++) {
          punten.push([+data[i].location.lat.toFixed(5), +data[i].location.lng.toFixed(5)]);
        }
        if (data.length < 100) break;
      }
      uit = { actief: true, id: ritId, nu: nu, punten: punten, link: 'https://www.brytonsport.com/live-track/#/?id=' + ritId };
    }
  }
  // Hardlopen: alleen de begintijd uit de Garmin-mail (geen plek; Garmin geeft die niet vrij)
  var loop = zoekLoop_();
  if (loop) uit.loop = loop;
  var tekst = JSON.stringify(uit);
  try { cache.put(sleutel, tekst, 20); } catch (e) {} // 20 sec bewaren, scheelt verzoeken bij veel bezoekers
  return tekst;
}

/** Zoekt de nieuwste Bryton-mail (max. ZOEK_DAGEN oud) en geeft { id, datum } terug, bijv. id "5-158743-FX8KII". */
function zoekRitId_() {
  var grens = new Date(Date.now() - ZOEK_DAGEN * 24 * 3600000);
  // Bryton-mails, maar ook een rit die je zelf hebt gedeeld (bijv. vanuit de Bryton-app via Gmail naar jezelf)
  var threads = GmailApp.search('{from:bryton brytonsport "brytonsport.com"} newer_than:' + ZOEK_DAGEN + 'd', 0, 10); // nieuwste eerst
  var direct = /brytonsport\.com\/live-track\/#\/\?id=([\w-]+)/;
  var knop = /<a[^>]+href=["'](https?:\/\/[^"']+)["'][^>]*>(?:(?!<\/a>)[\s\S])*?Live\s*(?:traceren|track)/i;

  for (var i = 0; i < threads.length; i++) {
    var berichten = threads[i].getMessages();
    for (var j = berichten.length - 1; j >= 0; j--) {
      var bericht = berichten[j];
      if (bericht.getDate() < grens) continue;
      var html = bericht.getBody();
      var gevonden = (bericht.getPlainBody() + ' ' + html).match(direct);
      if (gevonden) return { id: gevonden[1], datum: bericht.getDate() };
      gevonden = html.match(knop);
      if (gevonden) {
        var id = volgDoorstuurlink_(gevonden[1].replace(/&amp;/g, '&'));
        if (id) return { id: id, datum: bericht.getDate() };
      }
    }
  }
  return null;
}

/** Nieuwste Garmin LiveTrack-mail ("Johnny heeft een activiteit gestart") van de laatste LOOP_UUR → { begon: ms }. */
function zoekLoop_() {
  var cache = CacheService.getScriptCache(), bewaard = cache.get('loop');
  if (bewaard) return bewaard === '-' ? null : JSON.parse(bewaard);
  var uit = zoekLoopInMail_();
  try { cache.put('loop', uit ? JSON.stringify(uit) : '-', 60); } catch (e) {}
  return uit;
}
function zoekLoopInMail_() {
  var threads = GmailApp.search('from:garmin.com LiveTrack newer_than:1d', 0, 3);
  var nieuwste = null, bericht = null;
  for (var i = 0; i < threads.length; i++) {
    var berichten = threads[i].getMessages(), b = berichten[berichten.length - 1];
    if (!nieuwste || b.getDate() > nieuwste) { nieuwste = b.getDate(); bericht = b; }
  }
  if (!nieuwste || Date.now() - nieuwste.getTime() > LOOP_UUR * 3600000) return null;
  // de link naar de LiveTrack-pagina van Garmin (rechtstreeks in de mail, of achter de knop)
  var html = bericht.getBody().replace(/&amp;/g, '&');
  var link = (html.match(/https:\/\/livetrack\.garmin\.com\/session\/[\w-]+\/token\/\w+/) || [])[0] || null;
  if (!link) {                                    // knop "Activiteit weergeven in LiveTrack": doorsturen volgen
    var hrefs = html.match(/href=["']https?:\/\/[^"']+["']/gi) || [];
    for (var k = 0, geprobeerd = 0; k < hrefs.length && !link && geprobeerd < 4; k++) {
      var u = hrefs[k].slice(6, -1);
      if (/afmelden|unsubscribe|privacy|contact|maps\.google/i.test(u)) continue;
      geprobeerd++;
      try { link = volgNaarGarmin_(u); } catch (e) {}
    }
  }
  return { begon: nieuwste.getTime(), link: link };
}

/** Knop in de Garmin-mail → doorsturen volgen tot de LiveTrack-link. */
function volgNaarGarmin_(url) {
  for (var stap = 0; stap < 5 && url; stap++) {
    var m = url.match(/https:\/\/livetrack\.garmin\.com\/session\/[\w-]+\/token\/\w+/);
    if (m) return m[0];
    var antwoord = UrlFetchApp.fetch(url, { followRedirects: false, muteHttpExceptions: true });
    var kop = antwoord.getHeaders();
    url = kop['Location'] || kop['location'] || null;
  }
  return null;
}

/** De mail-link loopt via een doorstuurdienst; volg die tot de Bryton-link (en onthoud het resultaat). */
function volgDoorstuurlink_(url) {
  var props = PropertiesService.getScriptProperties();
  var sleutel = 'link_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, url));
  var bekend = props.getProperty(sleutel);
  if (bekend) return bekend;

  for (var stap = 0; stap < 5 && url; stap++) {
    var m = url.match(/brytonsport\.com\/live-track\/#\/\?id=([\w-]+)/);
    if (m) { props.setProperty(sleutel, m[1]); return m[1]; }
    var antwoord = UrlFetchApp.fetch(url, { followRedirects: false, muteHttpExceptions: true });
    var kop = antwoord.getHeaders();
    url = kop['Location'] || kop['location'] || null;
  }
  return null;
}

function haalJson_(url) {
  var antwoord = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (antwoord.getResponseCode() !== 200) return null;
  return JSON.parse(antwoord.getContentText());
}

// Handig om te testen in de editor: kies deze functie en klik op "Uitvoeren".
function test() {
  var r = JSON.parse(haalRit());
  Logger.log(r.actief ? ('Rit gevonden: ' + r.punten.length + ' punten, nu: ' + JSON.stringify(r.nu)) : 'Geen recente rit');
}

var PAGINA = String.raw`<!DOCTYPE html>
<html><head>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>
  html,body{margin:0;height:100%;font-family:system-ui,-apple-system,sans-serif}
  #kaart{position:absolute;top:0;left:0;right:0;bottom:0}
  #kop{position:absolute;top:12px;left:50%;transform:translateX(-50%);z-index:1000;
       background:#fff;padding:8px 18px;border-radius:24px;box-shadow:0 2px 8px rgba(0,0,0,.2);
       font-weight:700;font-size:18px;white-space:nowrap}
  #paneel{position:absolute;left:12px;right:12px;bottom:20px;z-index:1000;max-width:560px;margin:auto;
          background:#fff;border-radius:14px;box-shadow:0 2px 10px rgba(0,0,0,.25);
          display:flex;justify-content:space-around;padding:12px 8px;text-align:center}
  .w{font-size:22px;font-weight:700;color:#e8501a}
  .l{font-size:12px;color:#666;margin-top:2px}
  #status{position:absolute;top:60px;left:50%;transform:translateX(-50%);z-index:1000;
          font-size:13px;color:#444;background:rgba(255,255,255,.9);padding:4px 12px;border-radius:12px}
  #leeg{display:none;position:absolute;inset:0;z-index:2000;background:#fff;text-align:center;padding-top:30vh}
  #leeg h1{font-size:28px;margin:0 0 8px}
  .stip{width:18px;height:18px;border-radius:50%;background:#e8501a;border:3px solid #fff;box-shadow:0 0 0 2px #e8501a}
</style>
</head><body>
<div id="kaart"></div>
<div id="kop">🚴 Volg __NAAM__</div>
<div id="status">Laden…</div>
<div id="paneel">
  <div><div class="w" id="afstand">–</div><div class="l">km</div></div>
  <div><div class="w" id="tijd">–</div><div class="l">rijtijd</div></div>
  <div><div class="w" id="snelheid">–</div><div class="l">km/u</div></div>
</div>
<div id="leeg"><h1>__NAAM__ rijdt nu niet 🚲</h1><p>Kom terug als hij onderweg is.</p></div>
<script>
  var kaart = L.map('kaart', {zoomControl: false}).setView([51.5, 3.8], 10);
  L.control.zoom({position: 'topright'}).addTo(kaart);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; OpenStreetMap'
  }).addTo(kaart);
  var lijn = L.polyline([], {color: '#e8501a', weight: 5, opacity: .85}).addTo(kaart);
  var stip = L.marker([0, 0], {icon: L.divIcon({className: '', html: '<div class="stip"></div>', iconSize: [24, 24], iconAnchor: [12, 12]})});
  var eersteKeer = true;

  function tijd(s) { var u = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return u + ':' + (m < 10 ? '0' : '') + m; }

  function teken(tekst) {
    var r = JSON.parse(tekst);
    if (!r.actief) { document.getElementById('leeg').style.display = 'block'; return; }
    document.getElementById('leeg').style.display = 'none';
    if (r.punten.length) lijn.setLatLngs(r.punten);
    if (r.nu) {
      var pos = [r.nu.location.lat, r.nu.location.lng];
      stip.setLatLng(pos).addTo(kaart);
      document.getElementById('afstand').textContent = (r.nu.distance / 1000).toFixed(1);
      document.getElementById('tijd').textContent = tijd(r.nu.ridetime);
      document.getElementById('snelheid').textContent = Math.round(r.nu.speed);
      var min = Math.round((Date.now() - r.nu.timestamp) / 60000);
      document.getElementById('status').textContent =
        min < 2 ? 'Live · zojuist bijgewerkt' : 'Laatste positie ' + min + ' min geleden';
      if (eersteKeer) {
        if (r.punten.length > 1) kaart.fitBounds(lijn.getBounds(), {padding: [40, 40]});
        else kaart.setView(pos, 14);
        eersteKeer = false;
      }
    }
  }
  function laad() {
    google.script.run.withSuccessHandler(teken)
      .withFailureHandler(function () { document.getElementById('status').textContent = 'Even geen verbinding…'; })
      .haalRit();
  }
  laad();
  setInterval(laad, 30000);
</script>
</body></html>`;
