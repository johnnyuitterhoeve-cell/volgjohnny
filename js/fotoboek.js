/* Volg Johnny — foto's onderweg bij een rit (fotos/sessies/<Bryton-sessie>.json, gemaakt door de Pi).
 *
 * VJFotoboek.maak(kaart, vak) → { laad(sessies) }
 *  - kleine ronde fotootjes op de kaart (niet voor foto's in de privacyzone: die hebben geen plek)
 *  - een fotostrip in `vak` (veeg opzij), klik = grote weergave met vorige/volgende, vegen en Esc
 */
window.VJFotoboek = (function () {
  var uurFmt = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', hourCycle: 'h23', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
  function komma(x) { return x.toFixed(1).replace('.', ','); }
  function duur(f) { var s = Math.round(f.duur || 0); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function meta(f) {
    var d = [uurFmt.format(new Date(f.ms || Date.parse(f.tijd)))];
    if (f.video) d.push('video ' + duur(f));
    if (f.km) d.push('km ' + komma(f.km));
    if (f.hoogte != null) d.push(f.hoogte + ' m');
    return d.join(' · ');
  }

  // Eén lichtbak per pagina
  var lb = null, lijst = [], nu = 0;
  function lichtbak() {
    if (lb) return lb;
    lb = document.createElement('dialog');
    lb.className = 'lichtbak'; lb.setAttribute('aria-label', 'Foto');
    lb.innerHTML = '<button type="button" class="lichtbak__sluit" aria-label="Sluiten">✕</button>' +
      '<button type="button" class="lichtbak__pijl lichtbak__pijl--vorige" aria-label="Vorige foto">‹</button>' +
      '<figure><img alt=""><video controls playsinline preload="metadata" hidden></video><figcaption><span class="lichtbak__meta"></span><span class="lichtbak__tekst"></span></figcaption></figure>' +
      '<button type="button" class="lichtbak__pijl lichtbak__pijl--volgende" aria-label="Volgende foto">›</button>';
    document.body.appendChild(lb);
    lb.querySelector('.lichtbak__sluit').addEventListener('click', function () { lb.close(); });
    lb.addEventListener('close', function () { lb.querySelector('video').pause(); });
    lb.querySelector('.lichtbak__pijl--vorige').addEventListener('click', function () { open(nu - 1); });
    lb.querySelector('.lichtbak__pijl--volgende').addEventListener('click', function () { open(nu + 1); });
    lb.addEventListener('click', function (e) { if (e.target === lb) lb.close(); });
    lb.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft') open(nu - 1);
      if (e.key === 'ArrowRight') open(nu + 1);
    });
    var start = null;
    lb.addEventListener('pointerdown', function (e) { start = e.target.tagName === 'VIDEO' ? null : e.clientX; });   // niet vegen tijdens het spoelen
    lb.addEventListener('pointerup', function (e) {
      if (start == null) return;
      var dx = e.clientX - start; start = null;
      if (Math.abs(dx) > 50) open(nu + (dx < 0 ? 1 : -1));
    });
    return lb;
  }
  function open(i) {
    var d = lichtbak();
    nu = (i + lijst.length) % lijst.length;
    var f = lijst[nu];
    var img = d.querySelector('img'), vid = d.querySelector('video');
    vid.pause();
    img.hidden = !!f.video; vid.hidden = !f.video;
    if (f.video) {                                     // video: afspelen in de lichtbak, foto = voorplaatje
      vid.poster = f.bestand;
      if (vid.getAttribute('src') !== f.video) vid.src = f.video;
      vid.setAttribute('aria-label', f.tekst || 'Video onderweg');
      img.removeAttribute('src');
    } else {
      vid.removeAttribute('src'); vid.load();
      img.src = f.bestand;
      img.alt = f.tekst || 'Foto onderweg';
    }
    d.querySelector('.lichtbak__meta').textContent = meta(f);
    d.querySelector('.lichtbak__tekst').textContent = f.tekst || '';
    if (window.VJBewerk) VJBewerk.zetIn(d.querySelector('figcaption'), f, function () {
      d.querySelector('.lichtbak__tekst').textContent = f.tekst || '';
    }, function () {                                   // weggehaald: dicht; de kaart volgt bij de volgende update
      lijst = lijst.filter(function (x) { return x !== f; });
      d.close();
      [].forEach.call(document.querySelectorAll('img[src="' + f.klein + '"], img[src="' + f.bestand + '"]'), function (img) {
        var knop = img.closest('button'); (knop || img).style.display = 'none';
      });
    });
    d.querySelectorAll('.lichtbak__pijl').forEach(function (b) { b.hidden = lijst.length < 2; });
    if (!d.open) d.showModal();
  }

  function maak(kaart, vak) {
    var lagen = [], fotos = [], sleutel = '';
    function teken() {
      lagen.forEach(function (l) { kaart.removeLayer(l); }); lagen = [];   // kaart = null: alleen de strip, geen rondjes
      var strip = vak.querySelector('.fotostrip');
      strip.innerHTML = '';
      vak.hidden = !fotos.length;
      fotos.forEach(function (f, i) {
        if (kaart && f.lat != null && !(window.VJPrivacy && VJPrivacy.binnen([f.lat, f.lng]))) {
          lagen.push(L.marker([f.lat, f.lng], {
            icon: L.divIcon({ className: f.video ? 'kaartfoto--video' : '', html: '<img class="kaartfoto" src="' + f.klein + '" alt="">', iconSize: [34, 34], iconAnchor: [17, 17] }),
            title: f.tekst || meta(f), zIndexOffset: 500
          }).on('click', function () { lijst = fotos; open(i); }).addTo(kaart));
        }
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'fotostrip__item' + (f.video ? ' fotostrip__item--video' : '');
        b.innerHTML = '<img src="' + f.klein + '" alt="" loading="lazy">' + (f.video ? '<i class="fotostrip__speel" aria-hidden="true">▶ ' + duur(f) + '</i>' : '') + '<span></span>';
        if (f.video) b.setAttribute('aria-label', 'Video afspelen, ' + duur(f));
        b.querySelector('span').textContent = meta(f) + (f.tekst ? ' · ' + f.tekst : '');
        b.addEventListener('click', function () { lijst = fotos; open(i); });
        strip.appendChild(b);
      });
      var titel = vak.querySelector('[data-aantal]');
      if (titel) titel.textContent = "Foto's onderweg";
    }
    return {
      laad: function (sessies, van, tot) {   // van/tot (ms): alleen foto's van die rit
        sessies = (sessies || []).filter(function (s) { return /^[\w-]+$/.test(s); });
        if (!sessies.length) { fotos = []; teken(); return Promise.resolve(); }
        return Promise.all(sessies.map(function (s) {
          return fetch('fotos/sessies/' + s + '.json', { cache: 'no-cache' })
            .then(function (a) { return a.ok ? a.json() : { fotos: [] }; })
            .catch(function () { return { fotos: [] }; });
        })).then(function (lijsten) {
          var nieuw = [].concat.apply([], lijsten.map(function (j) { return j.fotos || []; }))
            .filter(function (f) {
              if (!van || !f.ms) return true;
              if (f.ms >= van - 30 * 60000 && f.ms <= (tot || Infinity) + 30 * 60000) return true;
              return f.lat == null && tot && f.ms > tot && new Date(f.ms).toDateString() === new Date(tot).toDateString();   // later die dag, zonder plek
            })
            .sort(function (a, b) { return (a.ms || 0) - (b.ms || 0); });
          var s = JSON.stringify(nieuw.map(function (f) { return f.bestand + (f.tekst || ''); }));
          if (s === sleutel) return;               // niets veranderd: niet opnieuw tekenen
          sleutel = s; fotos = nieuw; teken();
        });
      }
    };
  }
  return { maak: maak };
})();
