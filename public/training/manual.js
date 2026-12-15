// Table-of-contents active-section highlight for the Operations Manual.
// External (not inline) so it satisfies the app's script-src 'self' CSP.
(function () {
  var links = Array.prototype.slice.call(document.querySelectorAll('nav.toc a'));
  if (!links.length) return;
  var map = new Map(links.map(function (a) { return [a.getAttribute('href').slice(1), a]; }));
  var modules = Array.prototype.slice.call(document.querySelectorAll('section.module'));
  var obs = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (e.isIntersecting) {
        links.forEach(function (l) { l.classList.remove('active'); });
        var a = map.get(e.target.id);
        if (a) a.classList.add('active');
      }
    });
  }, { rootMargin: '-10% 0px -80% 0px', threshold: 0 });
  modules.forEach(function (m) { obs.observe(m); });
})();
