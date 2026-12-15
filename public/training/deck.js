// Shared slide-deck navigation for the MH Dunn Property training decks.
// External (not inline) so it satisfies the app's script-src 'self' CSP.
(function () {
  var deck = document.getElementById('deck');
  if (!deck) return;
  var slides = Array.prototype.slice.call(document.querySelectorAll('.slide'));
  var progress = document.getElementById('progress');

  function current() {
    var idx = Math.round(deck.scrollTop / window.innerHeight);
    return Math.max(0, Math.min(slides.length - 1, idx));
  }
  function go(idx) {
    idx = Math.max(0, Math.min(slides.length - 1, idx));
    slides[idx].scrollIntoView({ behavior: 'smooth' });
  }
  function update() {
    if (!progress) return;
    var pct = (deck.scrollTop / (deck.scrollHeight - window.innerHeight)) * 100;
    progress.style.width = (isFinite(pct) ? pct : 0) + '%';
  }
  deck.addEventListener('scroll', update, { passive: true });
  update();

  var next = document.getElementById('next');
  var prev = document.getElementById('prev');
  if (next) next.addEventListener('click', function () { go(current() + 1); });
  if (prev) prev.addEventListener('click', function () { go(current() - 1); });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ' || e.key === 'ArrowRight') {
      e.preventDefault(); go(current() + 1);
    } else if (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'ArrowLeft') {
      e.preventDefault(); go(current() - 1);
    } else if (e.key === 'Home') {
      e.preventDefault(); go(0);
    } else if (e.key === 'End') {
      e.preventDefault(); go(slides.length - 1);
    }
  });
})();
