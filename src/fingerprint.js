'use strict';
const { step, info } = require('./util');
const { newContext, signIn } = require('./browser');
const { CLOCK } = require('./diff');

// A short hash of everything on a screen a person could see: the visible
// elements, their words, their boxes and the styles that paint them. Two
// screens with the same fingerprint look the same, so the expensive part of a
// comparison can be skipped for them. It errs towards "different": a false
// alarm costs one full capture, a miss would hide a change.
async function fingerprint(page, cfg, rootSelector) {
  return page.evaluate(({ root, skip, clock }) => {
    const CLOCK_RE = new RegExp(clock, 'i');
    const PROPS = ['color', 'backgroundColor', 'backgroundImage', 'fontFamily', 'fontSize', 'fontWeight',
      'fontStyle', 'lineHeight', 'letterSpacing', 'textAlign', 'textTransform', 'textDecorationLine',
      'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderTopColor',
      'borderRadius', 'boxShadow', 'opacity', 'outlineStyle', 'display', 'visibility', 'transform'];
    const top = (root && document.querySelector(root)) || document.body;
    if (!top) return null;
    const hidden = new Set();
    for (const sel of skip) { try { document.querySelectorAll(sel).forEach((e) => hidden.add(e)); } catch (e) { /* bad selector */ } }
    const inSkipped = (el) => { for (let n = el; n; n = n.parentElement) if (hidden.has(n)) return true; return false; };

    let h1 = 0x811c9dc5; let h2 = 0x01000193;
    const feed = (s) => {
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 16777619);
        h2 = Math.imul(h2 ^ c, 2246822519);
      }
    };
    const own = (el) => Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ')
      .replace(/\s+/g, ' ').trim();
    const walker = document.createTreeWalker(top, NodeFilter.SHOW_ELEMENT);
    let n = 0;
    for (let el = top; el && n < 4000; el = walker.nextNode()) {
      if (inSkipped(el)) continue;
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      n++;
      let text = own(el);
      if (CLOCK_RE.test(text)) text = '#clock';
      feed(`${el.tagName}|${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}|${text}|`);
      if (el.tagName === 'IMG') feed(el.currentSrc || el.src || '');
      if (el.matches('input,select,textarea')) feed(`${el.type}|${el.value}|${el.disabled}|${el.required}|${el.checked}`);
      for (const p of PROPS) feed(cs[p]);
    }
    return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}:${n}`;
  }, {
    root: rootSelector || null,
    skip: [...(cfg.volatile || []), ...((cfg.ignore && cfg.ignore.selectors) || [])],
    clock: CLOCK.source,
  }).catch(() => null);
}

// Open every shot once and fingerprint it, without measuring or photographing.
async function fingerprintTarget({ browser, cfg, baseUrl, shots, label }) {
  const { openShot } = require('./capture');
  step(`Looking over ${shots.length} screens in the ${label}`);
  const storage = await signIn(browser, cfg, baseUrl);
  const out = {};
  const byViewport = new Map();
  for (const s of shots) {
    if (!byViewport.has(s.viewport.name)) byViewport.set(s.viewport.name, []);
    byViewport.get(s.viewport.name).push(s);
  }
  for (const group of byViewport.values()) {
    const ctx = await newContext(browser, cfg, group[0].viewport, storage);
    for (const s of group) {
      const page = await ctx.newPage();
      try {
        await openShot(page, s, baseUrl);
        out[s.id] = await fingerprint(page, cfg, s.clip);
      } catch (e) {
        out[s.id] = null;
      }
      await page.close();
    }
    await ctx.close();
  }
  info(`${Object.values(out).filter(Boolean).length} of ${shots.length} looked at`);
  return out;
}

module.exports = { fingerprint, fingerprintTarget };
