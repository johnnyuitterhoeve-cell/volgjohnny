/* Volg Johnny — een rit delen op Instagram (alleen op Johnny's eigen toestel, net als "Titel aanpassen").
 *
 * VJDeel.knop(plek, rit) zet een knop "Delen op Instagram" in `plek`. Die maakt een verhaal-plaatje
 * (1080 × 1920): de vorm van de route, titel, datum, km / hoogtemeters / rijtijd en volgjohnny.nl.
 * Heeft de rit foto's, dan kan er één als achtergrond. Delen gaat via het deelmenu van de telefoon
 * (navigator.share met een bestand); waar dat niet kan, wordt het plaatje gedownload.
 * Het spoor komt uit het archief en is al zonder privacyzone; voor de zekerheid gaat het nog door VJPrivacy.
 */
window.VJDeel = (function () {
  var B = 1080, H = 1920;
  var ZEE = '#123B46', ORANJE = '#F0561D', TCA = '#2f27d3', GRIJS = '#A9C3C8';
  var datumFmt = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });
  var tijdFmt = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', hourCycle: 'h23', minute: '2-digit', timeZone: 'Europe/Amsterdam' });

  function komma(x, d) { return x.toFixed(d == null ? 1 : d).replace('.', ','); }
  function duur(s) { var u = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return u + ':' + String(m).padStart(2, '0'); }
  function ritTitel(r) {
    if (r.titel) return r.titel;
    var g = (r.routes || []).slice().sort(function (a, b) { return (b.pct || 0) - (a.pct || 0); })[0];
    return g && g.titel ? g.titel + (g.dag ? ' (dag ' + g.dag + ')' : '') : null;
  }

  // Web-Mercator, zodat de vorm klopt met de kaart
  function proj(p) {
    var x = (p[1] + 180) / 360, s = Math.sin(p[0] * Math.PI / 180);
    return [x, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
  }

  function regels(ctx, tekst, breed, max) {        // tekst over hooguit `max` regels, anders afkappen met …
    var woorden = tekst.split(/\s+/), uit = [], regel = '';
    woorden.forEach(function (w) {
      var t = regel ? regel + ' ' + w : w;
      if (ctx.measureText(t).width <= breed || !regel) regel = t; else { uit.push(regel); regel = w; }
    });
    if (regel) uit.push(regel);
    if (uit.length > max) {
      uit = uit.slice(0, max);
      var l = uit[max - 1];
      while (l.length > 1 && ctx.measureText(l + '…').width > breed) l = l.slice(0, -1);
      uit[max - 1] = l + '…';
    }
    return uit;
  }

  function laadBeeld(src) {
    return new Promise(function (ok, nee) { var i = new Image(); i.onload = function () { ok(i); }; i.onerror = nee; i.src = src; });
  }

  function teken(canvas, r, foto) {
    var ctx = canvas.getContext('2d');
    var kleur = r.club ? TCA : ORANJE;
    ctx.fillStyle = ZEE; ctx.fillRect(0, 0, B, H);

    // tekstblok vanaf de onderkant: voet (H-95), lijn (H-170), cijfers (H-250/H-205), datum, titel
    var start = new Date(r.start), datum = datumFmt.format(start);
    datum = datum.charAt(0).toUpperCase() + datum.slice(1);
    var titel = ritTitel(r) || datum;
    ctx.font = '700 104px "Barlow Condensed", "Arial Narrow", sans-serif';
    var titelRegels = regels(ctx, titel, B - 200, 2);
    var yCijfer = H - 250, yDatum = yCijfer - 150, yTitel = yDatum - 70;        // basislijn laatste titelregel
    var titelBoven = yTitel - (titelRegels.length - 1) * 104 - 90;
    var vlakOnder = titelBoven - 40;                // tot hier de route

    // achtergrond: foto (naar onder donker) of het effen zee-blauw
    if (foto) {
      var s = Math.max(B / foto.naturalWidth, H / foto.naturalHeight);
      var w = foto.naturalWidth * s, h = foto.naturalHeight * s;
      ctx.drawImage(foto, (B - w) / 2, (H - h) / 2 - 120, w, h);
      var onder = vlakOnder / H;
      var g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, 'rgba(18,59,70,.55)'); g.addColorStop(Math.max(.1, onder - .35), 'rgba(18,59,70,.15)');
      g.addColorStop(Math.min(.95, onder + .02), 'rgba(18,59,70,.9)'); g.addColorStop(Math.min(.99, onder + .1), ZEE); g.addColorStop(1, ZEE);
      ctx.fillStyle = g; ctx.fillRect(0, 0, B, H);
    }

    // de route
    var stukken = [];
    Object.keys(r.segmenten || {}).forEach(function (s) {
      var pts = r.segmenten[s] || [];
      stukken = stukken.concat(window.VJPrivacy ? VJPrivacy.stukken(pts) : [pts.filter(Boolean)]);
    });
    var xy = stukken.map(function (st) { return st.map(proj); });
    var alle = [].concat.apply([], xy);
    if (alle.length > 1) {
      var minX = Math.min.apply(null, alle.map(function (p) { return p[0]; })), maxX = Math.max.apply(null, alle.map(function (p) { return p[0]; }));
      var minY = Math.min.apply(null, alle.map(function (p) { return p[1]; })), maxY = Math.max.apply(null, alle.map(function (p) { return p[1]; }));
      var vak = { x: 110, y: 230, b: B - 220, h: Math.max(200, vlakOnder - 230) };
      var schaal = Math.min(vak.b / Math.max(maxX - minX, 1e-9), vak.h / Math.max(maxY - minY, 1e-9));
      var ox = vak.x + (vak.b - (maxX - minX) * schaal) / 2, oy = vak.y + (vak.h - (maxY - minY) * schaal) / 2;
      var pad = function () {
        ctx.beginPath();
        xy.forEach(function (st) {
          st.forEach(function (p, i) {
            var px = ox + (p[0] - minX) * schaal, py = oy + (p[1] - minY) * schaal;
            if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
          });
        });
      };
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      pad(); ctx.strokeStyle = 'rgba(255,255,255,.92)'; ctx.lineWidth = 26; ctx.stroke();
      pad(); ctx.strokeStyle = kleur; ctx.lineWidth = 14; ctx.stroke();
    }

    // merk bovenaan
    ctx.fillStyle = '#fff'; ctx.textBaseline = 'alphabetic';
    ctx.beginPath(); ctx.arc(110, 128, 22, 0, Math.PI * 2); ctx.fillStyle = kleur; ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '700 56px "Barlow Condensed", "Arial Narrow", sans-serif';
    ctx.fillText(r.club ? 'Volg TCA' : 'Volg Johnny', 150, 148);

    // titel en datum
    ctx.font = '700 104px "Barlow Condensed", "Arial Narrow", sans-serif'; ctx.fillStyle = '#fff';
    titelRegels.forEach(function (l, i) { ctx.fillText(l, 100, yTitel - (titelRegels.length - 1 - i) * 104); });
    ctx.font = '500 40px Barlow, system-ui, sans-serif'; ctx.fillStyle = GRIJS;
    ctx.fillText(r.live ? 'Vandaag vertrokken om ' + tijdFmt.format(start) + (r.club ? ' · met TCA' : '')
      : (ritTitel(r) ? datum + ', ' : '') + 'vertrek ' + tijdFmt.format(start) + (r.club ? ' · met TCA' : ''), 100, yDatum);

    // cijfers
    var op = r.profiel && r.profiel.op;
    var gem = r.rijtijd > 0 ? komma((r.afstand / 1000) / (r.rijtijd / 3600)) : '–';
    var cijfers = r.live
      ? [[komma((r.afstand || 0) / 1000), 'km tot nu toe'], [duur(r.rijtijd || 0), 'rijtijd'], [gem, 'km/u gemiddeld']]
      : [[komma((r.afstand || 0) / 1000), 'km'], [op != null ? String(Math.round(op)).replace(/\B(?=(\d{3})+(?!\d))/g, '.') : '–', 'hoogtemeters'],
         [duur(r.rijtijd || 0), 'rijtijd']];
    var kol = (B - 200) / 3;
    cijfers.forEach(function (c, i) {
      var x = 100 + i * kol;
      ctx.fillStyle = i === 0 ? kleur : '#fff';
      ctx.font = '700 112px "Barlow Condensed", "Arial Narrow", sans-serif';
      ctx.fillText(c[0], x, yCijfer);
      ctx.fillStyle = GRIJS; ctx.font = '500 36px Barlow, system-ui, sans-serif';
      ctx.fillText(c[1], x, yCijfer + 48);
    });

    // onderaan
    ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(100, H - 170, B - 200, 2);
    ctx.fillStyle = '#fff'; ctx.font = '600 46px Barlow, system-ui, sans-serif';
    ctx.fillText(r.live ? 'Volg me live op volgjohnny.nl' : 'volgjohnny.nl', 100, H - 95);
    if (r.live) {                                      // "Nu live" rechtsboven
      ctx.font = '600 40px Barlow, system-ui, sans-serif';
      var tw = ctx.measureText('Nu live').width, bx = B - 100 - tw - 70;
      ctx.fillStyle = 'rgba(255,255,255,.95)';
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(bx, 92, tw + 70, 64, 32); else ctx.rect(bx, 92, tw + 70, 64); ctx.fill();
      ctx.fillStyle = '#5F8F45'; ctx.beginPath(); ctx.arc(bx + 32, 124, 11, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = ZEE; ctx.fillText('Nu live', bx + 52, 138);
    } else if (r.rijtijd > 0) {
      ctx.fillStyle = GRIJS; ctx.font = '500 36px Barlow, system-ui, sans-serif'; ctx.textAlign = 'right';
      ctx.fillText(komma((r.afstand / 1000) / (r.rijtijd / 3600)) + ' km/u gemiddeld', B - 100, H - 95);
      ctx.textAlign = 'left';
    }
  }

  function fotosVan(r) {                               // foto's van deze rit (zelfde venster als het fotoboek)
    return Promise.all((r.sessies || []).filter(function (s) { return /^[\w-]+$/.test(s); }).map(function (s) {
      return fetch('fotos/sessies/' + s + '.json', { cache: 'no-cache' }).then(function (a) { return a.ok ? a.json() : { fotos: [] }; })
        .catch(function () { return { fotos: [] }; });
    })).then(function (l) {
      return [].concat.apply([], l.map(function (j) { return j.fotos || []; })).filter(function (f) {
        return !f.ms || (f.ms >= r.start - 30 * 60000 && f.ms <= (r.eind || Infinity) + 30 * 60000);
      });
    });
  }

  function venster(r) {
    var d = document.createElement('dialog');
    d.className = 'deelvak'; d.setAttribute('aria-label', 'Rit delen op Instagram');
    d.innerHTML = '<div class="deelvak__beeld"><canvas width="' + B + '" height="' + H + '"></canvas></div>' +
      '<div class="deelvak__knoppen"><button type="button" class="knop knop--oranje" data-deel>Delen</button>' +
      '<button type="button" class="knop" data-achter hidden>Andere achtergrond</button>' +
      '<button type="button" class="knop knop--stil" data-sluit>Sluiten</button></div>' +
      '<p class="deelvak__tip">Kies in het deelmenu Instagram, dan Verhaal of Bericht. Tip: zet er een linksticker naar volgjohnny.nl bij.</p>';
    document.body.appendChild(d);
    var canvas = d.querySelector('canvas'), achterKnop = d.querySelector('[data-achter]');
    var keuzes = [null], nr = 0, beelden = {};
    function herteken() {
      var f = keuzes[nr];
      if (!f) { teken(canvas, r, null); return Promise.resolve(); }
      return (beelden[f.bestand] || (beelden[f.bestand] = laadBeeld(f.bestand)))
        .then(function (img) { teken(canvas, r, img); })
        .catch(function () { teken(canvas, r, null); });
    }
    Promise.all([
      document.fonts ? Promise.all(['700 104px "Barlow Condensed"', '500 40px Barlow', '600 46px Barlow'].map(function (f) { return document.fonts.load(f); })) : null,
      fotosVan(r)
    ]).catch(function () { return [null, []]; }).then(function (x) {
      var fotos = (x && x[1]) || [];
      keuzes = fotos.length ? fotos.concat([null]) : [null];   // met foto's: de eerste foto als begin
      achterKnop.hidden = keuzes.length < 2;
      return herteken();
    });
    achterKnop.addEventListener('click', function () { nr = (nr + 1) % keuzes.length; herteken(); });
    d.querySelector('[data-sluit]').addEventListener('click', function () { d.close(); });
    d.addEventListener('close', function () { d.remove(); });
    d.querySelector('[data-deel]').addEventListener('click', function () {
      var knop = this;
      knop.disabled = true;
      canvas.toBlob(function (blob) {
        knop.disabled = false;
        if (!blob) return;
        var naam = 'volgjohnny-' + (r.live ? 'live' : (r.id || 'rit')) + '.png';
        var bestand = new File([blob], naam, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [bestand] })) {
          navigator.share({ files: [bestand], title: ritTitel(r) || 'Mijn rit', text: r.live ? 'Volg me live op volgjohnny.nl' : 'volgjohnny.nl' }).catch(function () {});
        } else {                                       // computer: gewoon opslaan
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = naam;
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
        }
      }, 'image/png');
    });
    d.showModal();
  }

  function knop(plek, r) {
    if (!window.VJBewerk || !VJBewerk.actief() || !r || !r.segmenten) return;
    var k = document.createElement('button');
    k.type = 'button'; k.className = 'bewerk__knop'; k.innerHTML = '<svg class="bewerk__icoon" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M9 3 7.2 5H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3.2L15 3H9Zm3 5a5 5 0 1 1 0 10 5 5 0 0 1 0-10Zm0 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"/></svg>Delen op Instagram';
    k.addEventListener('click', function () { venster(r); });
    if (/[?&]deel=1/.test(location.search)) setTimeout(function () { venster(r); }, 300);   // vanuit het camera-menu
    var v = document.createElement('div');             // eigen vakje: "Titel aanpassen" herschrijft het zijne
    v.className = 'bewerk bewerk--licht bewerk--deel'; v.appendChild(k); plek.appendChild(v);
  }

  return { knop: knop, teken: teken, open: venster };
})();
