(function () {
  'use strict';

  document.querySelectorAll('.viewer').forEach(function (viewer) {
    var tabs = viewer.querySelectorAll('.vt');
    var views = viewer.querySelectorAll('.view');
    tabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        tabs.forEach(function (t) { t.classList.toggle('on', t === tab); });
        views.forEach(function (v) { v.classList.toggle('on', v.classList.contains(tab.dataset.view)); });
      });
    });

    var chk = viewer.querySelector('.mkchk');
    if (chk) {
      chk.addEventListener('change', function () {
        viewer.querySelectorAll('.markers').forEach(function (m) { m.classList.toggle('off', !chk.checked); });
      });
    }

    var onion = viewer.querySelector('.onion');
    if (onion) {
      var slider = onion.querySelector('.slider');
      var set = function (v) { onion.style.setProperty('--pos', v + '%'); };
      slider.addEventListener('input', function () { set(slider.value); });
      // Dragging across the image is quicker than finding the handle.
      onion.addEventListener('mousemove', function (e) {
        if (e.buttons !== 1) return;
        var r = onion.getBoundingClientRect();
        var v = Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100));
        slider.value = v; set(v);
      });
    }
  });

  // Filtering: a chip per viewport and per kind of change. Nothing is selected
  // to begin with, which means everything is shown.
  (function () {
    var bar = document.querySelector('.filters');
    if (!bar) return;
    var screens = Array.prototype.slice.call(document.querySelectorAll('section.screen'));
    var on = { viewport: [], kind: [] };
    var clear = bar.querySelector('.fclear');

    var apply = function () {
      var any = on.viewport.length || on.kind.length;
      screens.forEach(function (sec) {
        var vp = sec.dataset.viewport || '';
        var kinds = (sec.dataset.kinds || '').split(' ');
        var okVp = !on.viewport.length || on.viewport.indexOf(vp) > -1;
        var okKind = !on.kind.length || on.kind.some(function (k) { return kinds.indexOf(k) > -1; });
        sec.hidden = !(okVp && okKind);
      });
      clear.hidden = !any;
    };

    bar.addEventListener('click', function (e) {
      var b = e.target.closest('.fchip');
      if (b) {
        var list = on[b.dataset.group];
        var i = list.indexOf(b.dataset.value);
        if (i > -1) list.splice(i, 1); else list.push(b.dataset.value);
        b.classList.toggle('on', i === -1);
        b.setAttribute('aria-pressed', i === -1 ? 'true' : 'false');
        return apply();
      }
      if (e.target.closest('.fclear')) {
        on = { viewport: [], kind: [] };
        bar.querySelectorAll('.fchip.on').forEach(function (c) { c.classList.remove('on'); c.setAttribute('aria-pressed', 'false'); });
        apply();
      }
    });
  })();

  // n and p step through the changed screens and paths. A long report is read
  // by jumping between findings, not by scrolling past the ones that are fine.
  (function () {
    var all = Array.prototype.slice.call(document.querySelectorAll('section.screen, section.flow'));
    var stops = all;
    // Jumping into a screen the filter has hidden is not a shortcut, it is a bug.
    var live = function () { return all.filter(function (s) { return !s.hidden; }); };
    if (stops.length < 2) return;
    var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var at = -1;
    var go = function (d) {
      stops = live();
      if (!stops.length) return;
      at = Math.max(0, Math.min(stops.length - 1, at + d));
      stops[at].scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
    };
    document.addEventListener('keydown', function (e) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      var el = e.target;
      if (el && (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName))) return;
      if (e.key === 'n' || e.key === 'j') { go(1); e.preventDefault(); }
      else if (e.key === 'p' || e.key === 'k') { go(-1); e.preventDefault(); }
    });
  })();

  // A legend only where markers actually exist.
  document.querySelectorAll('.viewer').forEach(function (viewer) {
    var kinds = {
      added: ['New', 'var(--added)'],
      removed: ['Removed', 'var(--removed)'],
      moved: ['Moved', 'var(--moved)'],
      resized: ['Resized', 'var(--resized)'],
    };
    var found = Object.keys(kinds).filter(function (k) { return viewer.querySelector('.mk.' + k); });
    if (!found.length) return;
    var el = document.createElement('div');
    el.className = 'legend';
    el.innerHTML = found.map(function (k) {
      return '<span><i style="border-color:' + kinds[k][1] + '"></i>' + kinds[k][0] + '</span>';
    }).join('');
    viewer.appendChild(el);
  });
})();
