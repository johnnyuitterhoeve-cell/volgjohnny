/* Volg Johnny — seintje als Johnny vertrekt (Web Push via de Cloudflare-worker, zie worker/volgjohnny-push.js).
 * Knop in "Op je telefoon": aanzetten vraagt toestemming, meldt dit toestel aan en stuurt meteen een proefmelding.
 * iPhone: werkt alleen vanuit de app op het beginscherm (iOS 16.4+). */
(function () {
  var WORKER = 'https://volgjohnny-push.WORKER-ADRES.workers.dev';    // ingevuld na het plaatsen van de worker
  var el = function (id) { return document.getElementById(id); };
  var knop = el('meld-knop'), uit = el('meld-uit'), proef = el('meld-proef'), tekst = el('meld-uitleg');
  if (!knop) return;

  var ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  var opBeginscherm = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  var kan = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  function toon(staat, regel) {
    knop.hidden = staat === 'aan' || staat === 'kan-niet';
    uit.hidden = proef.hidden = staat !== 'aan';
    tekst.textContent = regel;
    document.documentElement.dataset.meldingen = staat;
  }
  function b64(s) {
    var p = '='.repeat((4 - s.length % 4) % 4), r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(r, function (c) { return c.charCodeAt(0); });
  }
  function post(pad, data) {
    return fetch(WORKER + pad, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      .then(function (a) { if (!a.ok) throw new Error('worker ' + a.status); return a.json(); });
  }

  if (WORKER.indexOf('WORKER-ADRES') >= 0) { document.getElementById('meldingen').hidden = true; return; }   // nog niet geplaatst
  if (!kan) {
    toon('kan-niet', ios && !opBeginscherm
      ? 'Op een iPhone werkt dit alleen vanuit de app: zet volgjohnny.nl eerst op je beginscherm (zie hierboven), open hem daar en kom hier terug.'
      : 'Dit toestel of deze browser kan (nog) geen meldingen ontvangen.');
    return;
  }
  if (ios && !opBeginscherm) {
    toon('kan-niet', 'Op een iPhone werkt dit alleen vanuit de app: zet volgjohnny.nl eerst op je beginscherm (zie hierboven), open hem daar en kom hier terug.');
    return;
  }

  navigator.serviceWorker.ready.then(function (reg) {
    return reg.pushManager.getSubscription().then(function (sub) {
      if (sub && Notification.permission === 'granted') {
        post('/aanmelden', sub.toJSON()).catch(function () {});      // voor de zekerheid opnieuw doorgeven
        toon('aan', 'Meldingen staan aan. Je krijgt een seintje zodra Johnny vertrekt.');
      } else if (Notification.permission === 'denied') {
        toon('uit', 'Meldingen zijn geblokkeerd voor deze site. Zet ze aan in de instellingen van je browser of app en probeer opnieuw.');
      } else {
        toon('uit', 'Krijg een seintje op je telefoon zodra Johnny vertrekt. Eén tik op de melding en je ziet hem live.');
      }
    });
  });

  knop.addEventListener('click', function () {
    knop.disabled = true;
    tekst.textContent = 'Even aanmelden…';
    Notification.requestPermission().then(function (p) {
      if (p !== 'granted') throw new Error('geen toestemming');
      return Promise.all([navigator.serviceWorker.ready, fetch(WORKER + '/sleutel').then(function (a) { return a.json(); })]);
    }).then(function (r) {
      return r[0].pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(r[1].publicKey) });
    }).then(function (sub) {
      return post('/aanmelden', sub.toJSON()).then(function () { return post('/test', { endpoint: sub.endpoint }); });
    }).then(function () {
      toon('aan', 'Meldingen staan aan. Je krijgt zo een proefmelding, en straks een seintje zodra Johnny vertrekt.');
    }).catch(function (e) {
      toon('uit', /toestemming/.test(e.message) ? 'Je hebt geen toestemming gegeven voor meldingen. Probeer het nog eens als je wilt.'
        : 'Aanmelden lukte niet (' + e.message + '). Probeer het later nog eens.');
    }).then(function () { knop.disabled = false; });
  });

  proef.addEventListener('click', function () {
    navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); })
      .then(function (sub) { return sub && post('/test', { endpoint: sub.endpoint }); })
      .then(function () { tekst.textContent = 'Proefmelding verstuurd. Hij kan een paar seconden onderweg zijn.'; })
      .catch(function () { tekst.textContent = 'De proefmelding lukte niet. Zet meldingen uit en weer aan.'; });
  });

  uit.addEventListener('click', function () {
    navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); })
      .then(function (sub) { if (!sub) return; post('/afmelden', { endpoint: sub.endpoint }).catch(function () {}); return sub.unsubscribe(); })
      .then(function () { toon('uit', 'Meldingen staan uit. Je kunt ze altijd weer aanzetten.'); });
  });
})();
