'use strict';
const path = require('path');
const { mkdirp, step, info, sleep } = require('./util');
const { newContext, signIn } = require('./browser');

const DEFAULT_WIDTHS = [1440, 1280, 1024, 900, 768, 640, 480, 390, 320];
const AT_ONCE = 4;

// What a screen does wrong at the current width, in terms a person would use:
// the page scrolls sideways, a control runs off the edge, two controls sit on
// top of each other, words are cut off.
function measure() {
  const vw = document.documentElement.clientWidth;
  const out = [];
  const name = (el) => (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || el.title || '')
    .replace(/\s+/g, ' ').trim().slice(0, 60);
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    const cs = getComputedStyle(el);
    return cs.visibility === 'hidden' || +cs.opacity === 0 ? null : r;
  };
  // Inside a table that scrolls sideways on purpose, running past the edge is
  // the design.
  const scrollsX = (el) => {
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      const ox = getComputedStyle(n).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
    return false;
  };

  const sideways = document.documentElement.scrollWidth - vw;
  if (sideways > 4) out.push({ key: 'sideways', kind: 'sideways', px: sideways });

  const boxes = [];
  const ctls = Array.from(document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=tab]')).slice(0, 500);
  for (const el of ctls) {
    const r = shown(el);
    // Wholly off the screen is an off-canvas menu waiting to slide in.
    if (!r || r.left >= vw || r.right <= 0) continue;
    const label = name(el);
    if (r.right > vw + 2 && !scrollsX(el)) out.push({ key: `cut|${label}`, kind: 'cut', label, px: Math.round(r.right - vw) });
    // Positioned controls — a clear button inside a search field — overlap
    // by design.
    if (!/absolute|fixed|sticky/.test(getComputedStyle(el).position) && label) boxes.push([el, r, label]);
  }
  const few = boxes.slice(0, 220);
  for (let i = 0; i < few.length; i++) {
    for (let j = i + 1; j < few.length; j++) {
      const [ea, a, la] = few[i]; const [eb, b, lb] = few[j];
      if (ea.contains(eb) || eb.contains(ea)) continue;
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w <= 0 || h <= 0) continue;
      if (w * h > 0.25 * Math.min(a.width * a.height, b.width * b.height)) {
        const pair = [la, lb].sort();
        out.push({ key: `overlap|${pair.join('|')}`, kind: 'overlap', label: pair[0], other: pair[1] });
      }
    }
  }

  const texts = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,td,th,label,button,a,dt,dd,span')).slice(0, 2000);
  for (const el of texts) {
    const cs = getComputedStyle(el);
    // An ellipsis is a truncation somebody chose.
    if (!/hidden|clip/.test(cs.overflowX) || cs.textOverflow === 'ellipsis') continue;
    if (el.scrollWidth <= el.clientWidth + 2 || !shown(el)) continue;
    const label = name(el);
    if (label) out.push({ key: `clipped|${label}`, kind: 'clipped', label });
  }
  const seen = new Set();
  return out.filter((p) => !seen.has(p.key) && seen.add(p.key)).slice(0, 40);
}

// One look per screen and state, at the widest size it is captured at, then
// narrower and narrower on the same page. Problems already present at full
// width are the design, not a break, and are left out.
async function sweepTarget({ browser, cfg, baseUrl, shots, target, outDir, shootAt = {} }) {
  const { openShot, maskRegions } = require('./capture');
  const widest = new Map();
  for (const s of shots) {
    const k = `${s.screen}\u0000${s.state}`;
    if (!widest.has(k) || widest.get(k).viewport.width < s.viewport.width) widest.set(k, s);
  }
  const list = [...widest.values()];
  step(`Narrowing ${list.length} screens in the ${target === 'after' ? 'new' : 'old'} version`);
  const dir = mkdirp(path.join(outDir, 'shots', 'widths', target));
  const storage = await signIn(browser, cfg, baseUrl);
  const all = (cfg.widths && cfg.widths.list) || DEFAULT_WIDTHS;
  const patterns = ((cfg.redact && cfg.redact.enabled !== false && cfg.redact.patterns) || []).map((p) => new RegExp(p.re, 'gi'));
  const scrub = (s) => patterns.reduce((t, re) => t.replace(re, '•••'), s || '');
  const done = new Map();

  // Most of a sweep is waiting for each new width to settle, so a few screens
  // are narrowed at once. Results keep the screens' own order.
  const next = list.entries();
  const worker = async () => { for (const [, s] of next) done.set(s.id, await sweepOne(s)); };
  const sweepOne = async (s) => {
    const widths = all.filter((w) => w < s.viewport.width);
    const ctx = await newContext(browser, cfg, s.viewport, storage);
    const page = await ctx.newPage();
    const rec = { id: s.id, screen: s.screen, state: s.state, from: s.viewport.width, widths: [], shots: {} };
    try {
      await openShot(page, s, baseUrl);
      const base = new Set((await page.evaluate(measure)).map((p) => p.key));
      const want = new Set(shootAt[s.id] || []);
      for (const w of widths) {
        await page.setViewportSize({ width: w, height: s.viewport.height });
        await sleep(180);
        const problems = (await page.evaluate(measure)).filter((p) => !base.has(p.key))
          .map((p) => ({ ...p, label: scrub(p.label), other: p.other && scrub(p.other), key: scrub(p.key) }));
        rec.widths.push({ w, problems });
        if (problems.length || want.has(w)) {
          const file = path.join(dir, `${s.id}@${w}.png`);
          await maskRegions(page, cfg).catch(() => {});
          await page.screenshot({ path: file, fullPage: true, animations: 'disabled', caret: 'hide' }).catch(() => {});
          rec.shots[w] = { file, size: await page.evaluate(() => ({ w: document.documentElement.clientWidth, h: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight) })).catch(() => null) };
        }
      }
      rec.ok = true;
    } catch (e) {
      rec.ok = false;
      rec.error = e.message.split('\n')[0];
    }
    await ctx.close();
    const bad = rec.widths.filter((x) => x.problems.length).map((x) => x.w);
    info(`${target}  ${s.screen} · ${s.state}${rec.ok ? (bad.length ? `  breaks at ${bad.join(', ')}` : '  holds at every width') : `  (${rec.error})`}`);
    return rec;
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, worker));
  return Object.fromEntries(list.map((s) => [s.id, done.get(s.id)]));
}

// Widths where the new version has a problem the old one did not, and the
// reverse. Only widths both sides were looked at count.
function compareWidths(before, after) {
  const out = [];
  for (const [id, a] of Object.entries(after || {})) {
    const b = (before || {})[id];
    if (!a.ok || !b || !b.ok) continue;
    const bAt = new Map(b.widths.map((x) => [x.w, x.problems]));
    const worse = []; const better = [];
    for (const { w, problems } of a.widths) {
      if (!bAt.has(w)) continue;
      const was = bAt.get(w);
      const wasKeys = new Set(was.map((p) => p.key));
      const nowKeys = new Set(problems.map((p) => p.key));
      const added = problems.filter((p) => !wasKeys.has(p.key));
      const gone = was.filter((p) => !nowKeys.has(p.key));
      if (added.length) worse.push({ w, problems: added });
      if (gone.length && !problems.length) better.push({ w, problems: gone });
    }
    const strip = a.widths.filter((x) => bAt.has(x.w))
      .map((x) => ({ w: x.w, before: bAt.get(x.w).length, after: x.problems.length }));
    out.push({ id, screen: a.screen, state: a.state, from: a.from, worse, better, strip,
      shots: { before: b.shots || {}, after: a.shots || {} } });
  }
  return out;
}

module.exports = { sweepTarget, compareWidths, DEFAULT_WIDTHS };
