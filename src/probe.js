'use strict';

// Everything the report knows about a screen is gathered here, in the page,
// from what a browser can actually see. Nothing reads the source of the app.
function inPage(opts) {
  const MAX = opts.maxElements || 1200;
  const STYLE_PROPS = [
    'color', 'backgroundColor', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle',
    'lineHeight', 'letterSpacing', 'textAlign', 'textTransform', 'textDecorationLine',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
    'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
    'borderTopColor', 'borderTopStyle', 'borderRadius',
    'boxShadow', 'opacity', 'display', 'position', 'flexDirection', 'justifyContent',
    'alignItems', 'gap', 'gridTemplateColumns', 'overflowX', 'overflowY', 'zIndex',
    'width', 'height', 'minHeight', 'maxWidth',
  ];

  const INTERACTIVE = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[contenteditable=true],[onclick]';

  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const cut = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);

  // A panel collapsed to nothing, or clipping its contents, keeps those
  // contents laid out at full size: they measure as on screen and are not.
  // Scrollers are left alone — what they hold is a scroll away, and a capture
  // that expands them shows it.
  const clipCache = new Map();
  function clipOf(n) {
    if (!clipCache.has(n)) {
      const s = getComputedStyle(n);
      const clips = (v) => v === 'hidden' || v === 'clip';
      const r = n.getBoundingClientRect();
      const collapsed = s.overflowX !== 'visible' || s.overflowY !== 'visible' ? (r.width < 1 || r.height < 1) : false;
      clipCache.set(n, { x: clips(s.overflowX), y: clips(s.overflowY), collapsed, r });
    }
    return clipCache.get(n);
  }
  function clippedAway(el, rect) {
    for (let n = el.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      const c = clipOf(n);
      if (c.collapsed) return true;
      if (c.x && (rect.right <= c.r.left || rect.left >= c.r.right)) return true;
      if (c.y && (rect.bottom <= c.r.top || rect.top >= c.r.bottom)) return true;
    }
    return false;
  }

  function visible(el, cs, rect) {
    if (!rect || rect.width < 1 || rect.height < 1) return false;
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    if (parseFloat(cs.opacity) === 0) return false;
    if (el.closest('[hidden],[aria-hidden=true]')) return false;
    if (clippedAway(el, rect)) return false;
    return true;
  }

  // Deterministic approximation of the accessible name. It only has to be
  // stable enough to pair the same control across two builds.
  function accName(el) {
    const al = el.getAttribute && el.getAttribute('aria-label');
    if (al) return clean(al);
    const lb = el.getAttribute && el.getAttribute('aria-labelledby');
    if (lb) {
      const t = lb.split(/\s+/).map((id) => {
        const n = document.getElementById(id);
        return n ? n.innerText || n.textContent : '';
      }).join(' ');
      if (clean(t)) return clean(t);
    }
    if (el.id) {
      const lab = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lab) return clean(lab.innerText || lab.textContent);
    }
    const wrap = el.closest && el.closest('label');
    if (wrap && wrap !== el) return clean(wrap.innerText || wrap.textContent);
    if (el.tagName === 'IMG') return clean(el.getAttribute('alt') || '');
    if (el.tagName === 'INPUT') {
      const t = (el.type || '').toLowerCase();
      if (t === 'submit' || t === 'button') return clean(el.value);
      if (el.placeholder) return clean(el.placeholder);
    }
    const ttl = el.getAttribute && el.getAttribute('title');
    const own = clean(el.innerText || el.textContent || '');
    if (own && own.length <= 120) return own;
    if (ttl) return clean(ttl);
    return cut(own, 120);
  }

  function role(el) {
    const explicit = el.getAttribute && el.getAttribute('role');
    if (explicit) return explicit;
    const t = el.tagName.toLowerCase();
    const map = {
      a: el.hasAttribute('href') ? 'link' : 'generic', button: 'button', select: 'combobox',
      textarea: 'textbox', summary: 'disclosure', img: 'image', table: 'table', form: 'form',
      h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
      nav: 'navigation', main: 'main', header: 'banner', footer: 'contentinfo', dialog: 'dialog',
      ul: 'list', ol: 'list', li: 'listitem', td: 'cell', th: 'columnheader', tr: 'row',
    };
    if (t === 'input') {
      const ty = (el.type || 'text').toLowerCase();
      if (ty === 'checkbox') return 'checkbox';
      if (ty === 'radio') return 'radio';
      if (ty === 'submit' || ty === 'button') return 'button';
      if (ty === 'hidden') return 'hidden';
      return 'textbox';
    }
    return map[t] || 'generic';
  }

  // Structural fallback key, used when name matching fails.
  function domPath(el) {
    const parts = [];
    let n = el;
    while (n && n.nodeType === 1 && parts.length < 12 && n !== document.body) {
      const p = n.parentElement;
      let idx = 1;
      if (p) {
        const sibs = Array.from(p.children).filter((c) => c.tagName === n.tagName);
        idx = sibs.indexOf(n) + 1;
      }
      parts.unshift(`${n.tagName.toLowerCase()}:${idx}`);
      n = n.parentElement;
    }
    return parts.join('/');
  }

  function parseColor(c) {
    const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(c || '');
    if (!m) return null;
    return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
  }
  function lum({ r, g, b }) {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }
  function blend(fg, bg) {
    const a = fg.a;
    return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
  }
  function effectiveBg(el) {
    let n = el, acc = null;
    while (n && n.nodeType === 1) {
      const c = parseColor(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) { acc = acc ? blend(acc, c) : c; if (acc.a >= 1) break; }
      n = n.parentElement;
    }
    return acc && acc.a >= 1 ? acc : { r: 255, g: 255, b: 255, a: 1 };
  }
  function contrast(el, cs) {
    const fg = parseColor(cs.color);
    if (!fg) return null;
    const bg = effectiveBg(el);
    const f = fg.a < 1 ? blend(fg, bg) : fg;
    const l1 = lum(f), l2 = lum(bg);
    const hi = Math.max(l1, l2), lo = Math.min(l1, l2);
    return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  }

  function ownText(el) {
    let t = '';
    for (const n of el.childNodes) if (n.nodeType === 3) t += n.nodeValue;
    return clean(t);
  }

  const root = opts.rootSelector ? document.querySelector(opts.rootSelector) : document.body;
  if (!root) return { error: `root selector ${opts.rootSelector} not found` };

  // Anything the config calls volatile is measured but never compared — a clock
  // or an unread badge would otherwise report itself as a change every run.
  const volatileSet = new Set();
  for (const sel of (opts.volatile || [])) {
    try {
      document.querySelectorAll(sel).forEach((el) => {
        volatileSet.add(el);
        el.querySelectorAll('*').forEach((c) => volatileSet.add(c));
      });
    } catch (e) { /* a bad selector should not stop the capture */ }
  }

  const rootRect = root.getBoundingClientRect();
  const originX = opts.rootSelector ? rootRect.left : -window.scrollX;
  const originY = opts.rootSelector ? rootRect.top : -window.scrollY;

  const all = Array.from(root.querySelectorAll('*'));
  if (root !== document.body) all.unshift(root);

  const elements = [];
  const seenKey = Object.create(null);

  for (const el of all) {
    if (elements.length >= MAX) break;
    const tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'link' || tag === 'meta' || tag === 'template') continue;
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    if (!visible(el, cs, rect)) continue;

    const isInteractive = el.matches(INTERACTIVE);
    const own = ownText(el);
    const isHeading = /^h[1-6]$/.test(tag);
    const isMedia = tag === 'img' || tag === 'svg' || tag === 'canvas';
    const hasTestId = el.hasAttribute('data-testid') || el.hasAttribute('data-test-id');
    const isBox = (parseFloat(cs.borderTopWidth) > 0 || cs.boxShadow !== 'none')
      && rect.width > 40 && rect.height > 20;
    if (!(isInteractive || own || isHeading || isMedia || hasTestId || isBox)) continue;

    const name = accName(el);
    const r = role(el);
    if (r === 'hidden') continue;
    const base = `${r}|${cut(name, 60)}`;
    seenKey[base] = (seenKey[base] || 0) + 1;
    const key = `${base}#${seenKey[base]}`;

    const styles = {};
    for (const p of STYLE_PROPS) styles[p] = cs[p];

    const p = domPath(el);
    const rec = {
      key, role: r, name: cut(name, 120), tag,
      path: p,
      // Same shape, different position in a list: one table row among many.
      shape: p.replace(/:\d+/g, ':#'),
      volatile: volatileSet.has(el) || undefined,
      box: {
        x: Math.round(rect.left - originX), y: Math.round(rect.top - originY),
        w: Math.round(rect.width), h: Math.round(rect.height),
      },
      text: cut(own, 200),
      order: elements.length,
      styles,
      kind: isInteractive ? 'control' : (isHeading ? 'heading' : (isMedia ? 'media' : (own ? 'text' : 'box'))),
    };

    // Whether the content actually fits where it was put. A German label in an
    // English button, a customer name in a fixed column, an empty state that
    // renders nothing: all of them are visible to a person and invisible to a
    // comparison that only asks where the box is.
    if (own || el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight) {
      const overW = el.scrollWidth - el.clientWidth;
      const overH = el.scrollHeight - el.clientHeight;
      const scrolls = cs.overflowX === 'auto' || cs.overflowX === 'scroll'
        || cs.overflowY === 'auto' || cs.overflowY === 'scroll';
      const lines = parseFloat(cs.lineHeight) > 0
        ? Math.max(1, Math.round(rect.height / parseFloat(cs.lineHeight))) : null;
      const fit = {
        // A scroller is meant to overflow; a fixed box is not.
        clipped: !scrolls && (overW > 1 || overH > 1),
        overflowX: overW > 1 ? overW : 0,
        overflowY: overH > 1 ? overH : 0,
        ellipsis: cs.textOverflow === 'ellipsis' && overW > 1,
        lines,
      };
      // Text going empty is a wording change and is reported as one; there is
      // no box left to measure once the text is gone.
      if (fit.clipped || fit.ellipsis || fit.lines) rec.fit = fit;
    }

    if (isInteractive) {
      rec.control = {
        type: (el.type || tag).toLowerCase(),
        disabled: !!(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        required: !!(el.required || el.getAttribute('aria-required') === 'true'),
        readOnly: !!el.readOnly,
        checked: el.checked === undefined ? null : !!el.checked,
        placeholder: el.placeholder || null,
        href: el.getAttribute && el.getAttribute('href') || null,
        target: el.getAttribute && el.getAttribute('target') || null,
        value: (el.type === 'password') ? null : cut(clean(el.value || ''), 60) || null,
        options: tag === 'select' ? Array.from(el.options).map((o) => clean(o.text)).slice(0, 40) : null,
      };
    }

    if (opts.contrast && own && rec.kind !== 'box') {
      const c = contrast(el, cs);
      if (c !== null) rec.contrast = c;
    }

    elements.push(rec);
  }

  const forms = Array.from(root.querySelectorAll('form')).slice(0, 30).map((f) => ({
    name: accName(f) ? cut(accName(f), 60) : null,
    action: f.getAttribute('action') || '',
    method: (f.getAttribute('method') || 'get').toLowerCase(),
    fields: Array.from(f.elements || []).filter((e) => e.type !== 'hidden').map((e) => ({
      label: cut(accName(e), 60), type: (e.type || '').toLowerCase(), required: !!e.required,
    })).slice(0, 40),
  }));

  const headings = Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6'))
    .map((h) => ({ level: +h.tagName[1], text: cut(clean(h.innerText), 120) }))
    .filter((h) => h.text).slice(0, 60);

  return {
    url: location.pathname + location.search,
    title: document.title,
    headings,
    forms,
    elements,
    docHeight: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight),
    docWidth: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth),
    text: cut(clean(root.innerText || ''), 20000),
  };
}

async function probe(page, opts = {}) {
  return page.evaluate(inPage, {
    maxElements: opts.maxElements || 1200,
    contrast: opts.contrast !== false,
    rootSelector: opts.rootSelector || null,
    volatile: opts.volatile || [],
  });
}

module.exports = { probe, inPage };
