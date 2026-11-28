(function () {
  'use strict';

  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  // Pictures live once in a store at the foot of the page and are filled in as
  // they scroll near, so a long report opens at once and holds in memory only
  // what has been looked at.
  var store = {};
  try { store = JSON.parse(document.getElementById('img-store').textContent); } catch (e) { /* no pictures */ }
  var fill = function (img) {
    var key = img.getAttribute('data-src');
    if (key && store[key] && !img.getAttribute('src')) img.src = store[key];
  };
  var lazy = $$('img[data-src]');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { fill(e.target); io.unobserve(e.target); } });
    }, { rootMargin: '1500px 0px' });
    lazy.forEach(function (i) { io.observe(i); });
  } else lazy.forEach(fill);

  // One screen, several sizes: a switch between them rather than a second copy.
  $$('section.screen').forEach(function (sec) {
    var tabs = $$('.vpt', sec);
    var panes = $$('.vpane', sec);
    tabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        tabs.forEach(function (t) { t.classList.toggle('on', t === tab); });
        panes.forEach(function (p) { p.classList.toggle('on', p.dataset.vp === tab.dataset.vp); });
      });
    });
  });

  $$('.viewer').forEach(function (viewer) {
    var tabs = $$('.vt', viewer);
    var views = $$('.view', viewer);
    tabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        tabs.forEach(function (t) { t.classList.toggle('on', t === tab); t.setAttribute('aria-pressed', t === tab ? 'true' : 'false'); });
        views.forEach(function (v) { v.classList.toggle('on', v.classList.contains(tab.dataset.view)); });
      });
    });

    var whole = viewer.querySelector('.vt-whole');
    if (whole) {
      whole.addEventListener('click', function () {
        var on = viewer.classList.toggle('whole');
        whole.setAttribute('aria-pressed', on ? 'true' : 'false');
        whole.textContent = on ? 'Just the change' : 'Whole screen';
      });
    }

    var chk = viewer.querySelector('.mkchk');
    if (chk) {
      chk.addEventListener('change', function () {
        $$('.markers', viewer).forEach(function (m) { m.classList.toggle('off', !chk.checked); });
      });
    }

    var onion = viewer.querySelector('.onion');
    if (onion) {
      var slider = onion.querySelector('.slider');
      var set = function (v) { onion.style.setProperty('--pos', v + '%'); };
      slider.addEventListener('input', function () { set(slider.value); });
      // Moving across the picture is quicker than finding the handle.
      onion.addEventListener('pointermove', function (e) {
        if (e.pointerType === 'mouse' && e.buttons !== 1) return;
        var r = onion.getBoundingClientRect();
        var v = Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100));
        slider.value = v; set(v);
      });
    }
  });

  // A legend only where markers actually exist.
  $$('.viewer').forEach(function (viewer) {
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

  // Filtering by impact and by kind of change. Nothing selected means
  // everything is shown; within a group any match counts, across groups all.
  (function () {
    var bar = document.querySelector('.filters');
    if (!bar) return;
    var screens = $$('section.screen:not(.shared)');
    var on = { level: [], kind: [] };
    var clear = bar.querySelector('.fclear');

    var apply = function () {
      screens.forEach(function (sec) {
        var kinds = (sec.dataset.kinds || '').split(' ');
        var okLvl = !on.level.length || on.level.indexOf(sec.dataset.level) > -1;
        var okKind = !on.kind.length || on.kind.some(function (k) { return kinds.indexOf(k) > -1; });
        sec.hidden = !(okLvl && okKind);
      });
      clear.hidden = !(on.level.length || on.kind.length);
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
        on = { level: [], kind: [] };
        $$('.fchip.on', bar).forEach(function (c) { c.classList.remove('on'); c.setAttribute('aria-pressed', 'false'); });
        apply();
      }
    });
  })();

  // ------------------------------------------------------------- zoom view

  // One canvas the width of the screenshot, holding whichever of the three
  // pictures is chosen. Switching keeps the zoom and position, so flicking
  // between before and after at the same spot is the comparison.
  var lb = (function () {
    var el = document.createElement('div');
    el.className = 'lb';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Zoomed picture');
    el.innerHTML = '<div class="lb-bar">'
      + '<div class="lb-title"></div>'
      + '<div class="seg lb-seg" role="group" aria-label="Picture"></div>'
      + '<div class="lb-tools">'
      + '<button class="lb-btn lb-copy" title="Copy what you see, before and after, as one picture (c)">Copy image</button>'
      + '<button class="lb-btn lb-mk" aria-pressed="true" title="Markers (m)">Markers</button>'
      + '<button class="lb-btn lb-out" title="Zoom out (−)" aria-label="Zoom out">−</button>'
      + '<button class="lb-btn lb-pct" title="Actual size (1)">100%</button>'
      + '<button class="lb-btn lb-in" title="Zoom in (+)" aria-label="Zoom in">+</button>'
      + '<button class="lb-btn lb-fit" title="Fit (0)">Fit</button>'
      + '<button class="lb-btn lb-close" title="Close (Esc)" aria-label="Close">✕</button>'
      + '</div></div>'
      + '<div class="lb-stage"><div class="lb-canvas"><img alt=""></div>'
      + '<div class="lb-help">Scroll to pan · pinch or <kbd>ctrl</kbd>+scroll to zoom · double-click to zoom in · <kbd>space</kbd> flips before and after · <kbd>c</kbd> copies what you see</div></div>';
    document.body.appendChild(el);

    var stage = el.querySelector('.lb-stage');
    var canvas = el.querySelector('.lb-canvas');
    var pic = canvas.querySelector('img');
    var seg = el.querySelector('.lb-seg');
    var pctBtn = el.querySelector('.lb-pct');
    var mkBtn = el.querySelector('.lb-mk');
    var help = el.querySelector('.lb-help');
    var state = { open: false, sides: [], cur: null, w: 0, h: 0, s: 1, x: 0, y: 0, markers: true, returnTo: null };

    var apply = function () {
      canvas.style.transform = 'translate(' + state.x + 'px,' + state.y + 'px) scale(' + state.s + ')';
      canvas.classList.toggle('pixels', state.s >= 2);
      pctBtn.textContent = Math.round(state.s * 100) + '%';
    };
    var fitScale = function () {
      var r = stage.getBoundingClientRect();
      return Math.min(1, (r.width - 48) / state.w);
    };
    var fit = function (focusY) {
      var r = stage.getBoundingClientRect();
      state.s = fitScale();
      state.x = (r.width - state.w * state.s) / 2;
      var tall = state.h * state.s > r.height;
      state.y = tall && focusY != null ? r.height / 2 - focusY * state.s : (tall ? 24 : (r.height - state.h * state.s) / 2);
      clamp(); apply();
    };
    // Never let the picture leave the stage entirely.
    var clamp = function () {
      var r = stage.getBoundingClientRect();
      var w = state.w * state.s, h = state.h * state.s, m = 80;
      state.x = Math.min(r.width - m, Math.max(m - w, state.x));
      state.y = Math.min(r.height - m, Math.max(m - h, state.y));
    };
    var zoomAt = function (factor, cx, cy) {
      var r = stage.getBoundingClientRect();
      if (cx == null) { cx = r.width / 2; cy = r.height / 2; }
      var ns = Math.max(Math.min(fitScale(), 1) * 0.5, Math.min(8, state.s * factor));
      state.x = cx - (cx - state.x) * (ns / state.s);
      state.y = cy - (cy - state.y) * (ns / state.s);
      state.s = ns;
      clamp(); apply();
    };

    var show = function (key) {
      var side = state.sides.filter(function (x) { return x.key === key; })[0];
      if (!side) return;
      state.cur = key;
      pic.src = store[side.id] || '';
      pic.style.width = state.w + 'px';
      pic.style.height = side.key === 'diff' || !side.h ? state.h + 'px' : side.h + 'px';
      var old = canvas.querySelector('.markers');
      if (old) old.remove();
      if (side.markers) {
        var m = side.markers.cloneNode(true);
        m.classList.toggle('off', !state.markers);
        canvas.appendChild(m);
      }
      mkBtn.hidden = !state.sides.some(function (x) { return x.markers; });
      $$('.vt', seg).forEach(function (b) {
        var on = b.dataset.key === key;
        b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    };

    var open = function (opts) {
      state.sides = opts.sides;
      state.w = opts.w; state.h = opts.h;
      state.returnTo = document.activeElement;
      el.querySelector('.lb-title').textContent = opts.title || '';
      seg.innerHTML = opts.sides.length > 1 ? opts.sides.map(function (x, i) {
        return '<button class="vt" data-key="' + x.key + '">' + x.label + '<kbd>' + (i + 1) + '</kbd></button>';
      }).join('') : '';
      seg.hidden = opts.sides.length < 2;
      help.classList.remove('gone');
      el.classList.add('open');
      document.documentElement.classList.add('lb-lock');
      state.open = true;
      show(opts.start);
      fit(opts.focusY);
      el.querySelector('.lb-close').focus();
      setTimeout(function () { help.classList.add('gone'); }, 3500);
    };
    var close = function () {
      el.classList.remove('open');
      document.documentElement.classList.remove('lb-lock');
      state.open = false;
      pic.removeAttribute('src');
      if (state.returnTo && state.returnTo.focus) state.returnTo.focus();
    };

    // ------------------------------------------------------ copy as image

    // The part of the picture on screen right now, in screenshot pixels.
    var visible = function () {
      var r = stage.getBoundingClientRect();
      var x0 = Math.max(0, -state.x / state.s), y0 = Math.max(0, -state.y / state.s);
      var x1 = Math.min(state.w, (r.width - state.x) / state.s), y1 = Math.min(state.h, (r.height - state.y) / state.s);
      return x1 - x0 < 4 || y1 - y0 < 4 ? { x: 0, y: 0, w: state.w, h: state.h } : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    };
    var load = function (src) {
      return new Promise(function (res, rej) { var i = new Image(); i.onload = function () { res(i); }; i.onerror = rej; i.src = src; });
    };
    var INK = { added: '#1F7A4D', removed: '#B4232A', moved: '#B45309', ghost: '#B45309', resized: '#2563A8', lead: '#B45309' };
    // The markers are SVG in screenshot coordinates; drawn again here so the
    // copy carries them.
    var drawMarkers = function (ctx, svg, reg, k, ox, oy) {
      if (!svg || !state.markers) return;
      ctx.save();
      ctx.beginPath(); ctx.rect(ox, oy, reg.w * k, reg.h * k); ctx.clip();
      var at = function (v, o, from) { return o + (v - from) * k; };
      $$('g.mk', svg).forEach(function (g) {
        var kind = Object.keys(INK).filter(function (c) { return g.classList.contains(c); })[0];
        if (!kind) return;
        ctx.strokeStyle = INK[kind]; ctx.fillStyle = INK[kind]; ctx.lineWidth = 2;
        ctx.setLineDash(kind === 'ghost' ? [3, 5] : (kind === 'resized' ? [6, 4] : []));
        ctx.globalAlpha = kind === 'ghost' ? 0.7 : 1;
        $$('rect', g).forEach(function (r) {
          ctx.strokeRect(at(+r.getAttribute('x'), ox, reg.x), at(+r.getAttribute('y'), oy, reg.y), +r.getAttribute('width') * k, +r.getAttribute('height') * k);
        });
        $$('line', g).forEach(function (l) {
          ctx.beginPath();
          ctx.moveTo(at(+l.getAttribute('x1'), ox, reg.x), at(+l.getAttribute('y1'), oy, reg.y));
          ctx.lineTo(at(+l.getAttribute('x2'), ox, reg.x), at(+l.getAttribute('y2'), oy, reg.y));
          ctx.stroke();
        });
        $$('text', g).forEach(function (t) {
          ctx.font = '600 ' + Math.round(11 * Math.max(1, k / 1.5)) + 'px -apple-system, sans-serif';
          ctx.fillText(t.textContent, at(+t.getAttribute('x'), ox, reg.x), at(+t.getAttribute('y'), oy, reg.y));
        });
        ctx.globalAlpha = 1;
      });
      ctx.restore();
    };

    var compose = function () {
      var reg = visible();
      var pair = state.sides.filter(function (x) { return x.key === 'before' || x.key === 'after'; });
      var panes = pair.length === 2 ? pair : state.sides.filter(function (x) { return x.key === state.cur; });
      return Promise.all(panes.map(function (p) { return load(store[p.id]); })).then(function (imgs) {
        // Screenshots are taken at twice the size they are shown; keep that
        // sharpness unless the region is large.
        var k = Math.min(imgs[0].naturalWidth / state.w, 2400 / (reg.w * panes.length));
        var pad = 24, head = 52, cap = 30;
        var across = panes.length === 1 || reg.w / reg.h < 1.3;
        var pw = reg.w * k, ph = reg.h * k;
        var W = pad * 2 + (across ? pw * panes.length + pad * (panes.length - 1) : pw);
        var H = head + (across ? cap + ph : (cap + ph) * panes.length + pad * (panes.length - 1)) + pad;
        var c = document.createElement('canvas');
        c.width = Math.round(W); c.height = Math.round(H);
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#F5F6F8'; ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = '#111318'; ctx.font = '650 20px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.fillText(el.querySelector('.lb-title').textContent, pad, 36);
        panes.forEach(function (p, i) {
          var ox = across ? pad + i * (pw + pad) : pad;
          var oy = head + (across ? 0 : i * (cap + ph + pad));
          ctx.fillStyle = p.key === 'after' ? '#3550C8' : '#6B7280';
          ctx.font = '650 15px -apple-system, BlinkMacSystemFont, sans-serif';
          ctx.fillText(p.label || '', ox, oy + 18);
          var im = imgs[i], r = im.naturalWidth / state.w;
          var sw = Math.min(reg.w, im.naturalWidth / r - reg.x), sh = Math.min(reg.h, im.naturalHeight / r - reg.y);
          ctx.fillStyle = '#fff'; ctx.fillRect(ox, oy + cap, pw, ph);
          if (sw > 0 && sh > 0) ctx.drawImage(im, reg.x * r, reg.y * r, sw * r, sh * r, ox, oy + cap, sw * k, sh * k);
          ctx.strokeStyle = '#D2D7DE'; ctx.lineWidth = 1; ctx.strokeRect(ox + 0.5, oy + cap + 0.5, pw - 1, ph - 1);
          drawMarkers(ctx, p.markers, reg, k, ox, oy + cap);
        });
        return new Promise(function (res) { c.toBlob(res, 'image/png'); });
      });
    };

    var copyBtn = el.querySelector('.lb-copy');
    var flash = function (text) {
      copyBtn.textContent = text;
      setTimeout(function () { copyBtn.textContent = 'Copy image'; }, 1600);
    };
    copyBtn.addEventListener('click', function () {
      compose().then(function (blob) {
        var save = function () {
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = (el.querySelector('.lb-title').textContent || 'change').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.png';
          a.click();
          flash('Saved as file');
        };
        if (navigator.clipboard && window.ClipboardItem) {
          navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).then(function () { flash('Copied'); }, save);
        } else save();
      }).catch(function () { flash('Could not copy'); });
    });

    seg.addEventListener('click', function (e) { var b = e.target.closest('.vt'); if (b) show(b.dataset.key); });
    el.querySelector('.lb-close').addEventListener('click', close);
    el.querySelector('.lb-in').addEventListener('click', function () { zoomAt(1.5); });
    el.querySelector('.lb-out').addEventListener('click', function () { zoomAt(1 / 1.5); });
    el.querySelector('.lb-fit').addEventListener('click', function () { fit(); });
    pctBtn.addEventListener('click', function () { zoomAt(1 / state.s); });
    mkBtn.addEventListener('click', function () {
      state.markers = !state.markers;
      mkBtn.setAttribute('aria-pressed', state.markers ? 'true' : 'false');
      var m = canvas.querySelector('.markers');
      if (m) m.classList.toggle('off', !state.markers);
    });

    stage.addEventListener('wheel', function (e) {
      e.preventDefault();
      var r = stage.getBoundingClientRect();
      // A trackpad pinch arrives as a wheel event with ctrlKey set.
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      else { state.x -= e.deltaX; state.y -= e.deltaY; clamp(); apply(); }
    }, { passive: false });

    var drag = null;
    stage.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, ox: state.x, oy: state.y };
      stage.setPointerCapture(e.pointerId);
      stage.classList.add('dragging');
    });
    stage.addEventListener('pointermove', function (e) {
      if (!drag) return;
      state.x = drag.ox + e.clientX - drag.x; state.y = drag.oy + e.clientY - drag.y;
      clamp(); apply();
    });
    var stop = function () { drag = null; stage.classList.remove('dragging'); };
    stage.addEventListener('pointerup', stop);
    stage.addEventListener('pointercancel', stop);
    stage.addEventListener('dblclick', function (e) {
      var r = stage.getBoundingClientRect();
      if (state.s < 1.5) zoomAt(2 / state.s, e.clientX - r.left, e.clientY - r.top);
      else fit();
    });
    window.addEventListener('resize', function () { if (state.open) { clamp(); apply(); } });

    document.addEventListener('keydown', function (e) {
      if (!state.open) return;
      var k = e.key;
      if (k === 'Escape') { close(); }
      else if (k === '+' || k === '=') zoomAt(1.5);
      else if (k === '-' || k === '_') zoomAt(1 / 1.5);
      else if (k === '0') fit();
      else if (k === 'm') mkBtn.click();
      else if (k === 'c') copyBtn.click();
      else if (/^[1-3]$/.test(k) && state.sides[+k - 1]) show(state.sides[+k - 1].key);
      else if (k === ' ' && state.sides.length > 1) {
        show(state.cur === 'before' ? 'after' : 'before');
      } else if (k === 'Tab') {
        // Keep the keyboard inside the dialog.
        var f = $$('button:not([hidden])', el).filter(function (b) { return b.offsetParent; });
        var i = f.indexOf(document.activeElement);
        if (e.shiftKey && i <= 0) { f[f.length - 1].focus(); } else if (!e.shiftKey && i === f.length - 1) { f[0].focus(); } else return;
      } else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);

    return { open: open, isOpen: function () { return state.open; } };
  })();

  document.addEventListener('click', function (e) {
    var im = e.target.closest('img.zoomable');
    if (!im) return;
    fill(im);
    var r = im.getBoundingClientRect();
    var frac = r.height ? (e.clientY - r.top) / r.height : null;

    if (im.classList.contains('solo')) {
      var w = im.naturalWidth || 1280, h = im.naturalHeight || 800;
      return lb.open({ title: im.alt, w: w, h: h, start: 'only', focusY: frac * h,
        sides: [{ key: 'only', label: '', id: im.getAttribute('data-src'), w: w, h: h }] });
    }
    var v = im.closest('.viewer');
    var W = +v.dataset.w || im.naturalWidth, H = +v.dataset.h || im.naturalHeight;
    var marks = function (side) {
      var fig = v.querySelector('.view.side img[data-side="' + side + '"]');
      var wrap = fig && fig.closest('.shotwrap');
      return wrap ? wrap.querySelector('.markers') : null;
    };
    var sizeOf = function (side) {
      var i = v.querySelector('img[data-side="' + side + '"]');
      return i ? +i.getAttribute('height') || 0 : 0;
    };
    var label = function (side) { var t = v.querySelectorAll('.view.side .tag')[side === 'before' ? 0 : 1]; return t ? t.textContent : side; };
    var sides = [
      v.dataset.before && { key: 'before', label: label('before'), id: v.dataset.before, h: sizeOf('before'), markers: marks('before') },
      v.dataset.after && { key: 'after', label: label('after'), id: v.dataset.after, h: sizeOf('after'), markers: marks('after') },
      v.dataset.diff && { key: 'diff', label: 'Difference', id: v.dataset.diff },
    ].filter(Boolean);
    var side = im.dataset.side;
    var ownH = side === 'diff' ? H : (sizeOf(side) || H);
    lb.open({ title: v.dataset.title, w: W, h: H, start: side, sides: sides, focusY: frac != null ? frac * ownH : null });
  });

  // n and p step through the changed screens and paths. A long report is read
  // by jumping between findings, not by scrolling past the ones that are fine.
  (function () {
    var all = $$('section.screen, section.flow');
    if (all.length < 2) return;
    // Jumping into a screen the filter has hidden is not a shortcut, it is a bug.
    var live = function () { return all.filter(function (s) { return !s.hidden; }); };
    var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var at = -1;
    var go = function (d) {
      var stops = live();
      if (!stops.length) return;
      at = Math.max(0, Math.min(stops.length - 1, at + d));
      stops[at].scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
    };
    document.addEventListener('keydown', function (e) {
      if (lb.isOpen() || e.metaKey || e.ctrlKey || e.altKey) return;
      var el = e.target;
      if (el && (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName))) return;
      if (e.key === 'n' || e.key === 'j') { go(1); e.preventDefault(); }
      else if (e.key === 'p' || e.key === 'k') { go(-1); e.preventDefault(); }
    });
  })();
})();
