/* Volg Johnny — op de telefoon: één vinger scrolt de pagina, twee vingers bewegen en zoomen de kaart */
window.VJTweeVingers = function (kaart) {
  if (!window.matchMedia || !matchMedia('(pointer: coarse)').matches) return;
  kaart.dragging.disable();
  var vak = kaart.getContainer();
  var tip = document.createElement('p');
  tip.className = 'kaart-tip'; tip.setAttribute('aria-hidden', 'true');
  tip.textContent = 'Gebruik twee vingers om de kaart te bewegen';
  vak.appendChild(tip);
  var klok = null, start = null;
  vak.addEventListener('touchstart', function (e) {
    start = e.touches.length === 1 ? e.touches[0].clientY : null;
  }, { passive: true });
  vak.addEventListener('touchmove', function (e) {
    if (start == null || e.touches.length !== 1 || Math.abs(e.touches[0].clientY - start) < 8) return;
    start = null;
    tip.classList.add('kaart-tip--zichtbaar');
    clearTimeout(klok);
    klok = setTimeout(function () { tip.classList.remove('kaart-tip--zichtbaar'); }, 1600);
  }, { passive: true });
};
