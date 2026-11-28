'use strict';
const path = require('path');
const { mkdirp, slugify, step, info, warn, sleep } = require('./util');
const { newContext, preparePage, signIn } = require('./browser');
const { probe } = require('./probe');
const { audit } = require('./a11y');
const { fingerprint } = require('./fingerprint');

const MAX_AUTO_HEIGHT = 6000;

// One vocabulary for state setup and for recorded flows, so a flow step can be
// replayed as a state and vice versa.
async function runStep(page, s, baseUrl) {
  const to = { timeout: 15000 };
  // A selector often matches a hidden copy first — a collapsed menu, a mobile
  // duplicate. Always act on the first one a person could actually see.
  const vis = (sel) => {
    const loc = page.locator(sel);
    try { return loc.filter({ visible: true }).first(); } catch (e) { return loc.first(); }
  };
  if (s.goto !== undefined) {
    await page.goto(new URL(s.goto, baseUrl).toString(), { waitUntil: 'domcontentloaded', timeout: 45000 });
    return { kind: 'goto', label: s.goto };
  }
  if (s.wait !== undefined) {
    if (typeof s.wait === 'number') { await sleep(s.wait); return { kind: 'wait', label: `${s.wait}ms` }; }
    await vis(s.wait).waitFor({ state: 'visible', ...to });
    return { kind: 'wait', label: s.wait };
  }
  if (s.click !== undefined) {
    const loc = vis(s.click);
    await loc.waitFor({ state: 'visible', ...to });
    const label = (await loc.innerText().catch(() => '')).trim().split('\n')[0] || s.click;
    await loc.click(to);
    return { kind: 'click', label };
  }
  if (s.fill !== undefined) {
    await vis(s.fill).fill(String(s.value ?? ''), to);
    return { kind: 'fill', label: s.fill };
  }
  if (s.select !== undefined) {
    await vis(s.select).selectOption(String(s.value ?? ''), to);
    return { kind: 'select', label: `${s.select} = ${s.value}` };
  }
  if (s.hover !== undefined) {
    const loc = vis(s.hover);
    await loc.waitFor({ state: 'visible', ...to });
    await loc.hover(to);
    return { kind: 'hover', label: s.hover };
  }
  if (s.focus !== undefined) {
    const loc = vis(s.focus);
    await loc.waitFor({ state: 'visible', ...to });
    await loc.focus(to);
    return { kind: 'focus', label: s.focus };
  }
  if (s.check !== undefined) { await vis(s.check).check(to); return { kind: 'check', label: s.check }; }
  if (s.uncheck !== undefined) { await vis(s.uncheck).uncheck(to); return { kind: 'uncheck', label: s.uncheck }; }
  if (s.press !== undefined) {
    if (s.selector) await vis(s.selector).press(s.press, to);
    else await page.keyboard.press(s.press);
    return { kind: 'press', label: s.press };
  }
  // Some apps load a dialog into a frame element rather than giving it a URL
  // of its own. Pointing that frame at an endpoint opens the dialog in place,
  // on the real, styled page.
  if (s.frame !== undefined) {
    const src = new URL(s.src, baseUrl).toString();
    await page.evaluate(({ sel, src: url }) => {
      const f = document.querySelector(sel);
      if (!f) throw new Error(`frame ${sel} not found`);
      f.setAttribute('src', url);
    }, { sel: s.frame, src });
    await page.waitForFunction((sel) => {
      const f = document.querySelector(sel);
      return f && !f.hasAttribute('busy') && f.children.length > 0;
    }, s.frame, { timeout: 20000 }).catch(() => {});
    return { kind: 'open', label: s.src };
  }
  if (s.eval !== undefined) {
    await page.evaluate((code) => {
      // eslint-disable-next-line no-new-func
      return new Function(code)();
    }, s.eval);
    return { kind: 'run', label: s.label || 'script' };
  }
  if (s.scrollTo !== undefined) {
    await vis(s.scrollTo).scrollIntoViewIfNeeded(to);
    return { kind: 'scroll', label: s.scrollTo };
  }
  warn(`unknown step: ${JSON.stringify(s)}`);
  return { kind: 'unknown', label: JSON.stringify(s) };
}

// A dialog that scrolls inside itself shows a fraction of what it holds, and a
// screenshot of it is a screenshot of that fraction. Before capturing, the
// constraint that makes it scroll is lifted so the whole card is laid out —
// and how much was hidden is recorded, because that is a finding of its own.
async function expandForCapture(page, rootSelector) {
  return page.evaluate((sel) => {
    const MARK = 'data-uireport-capture';
    document.querySelectorAll(`[${MARK}]`).forEach((e) => e.removeAttribute(MARK));

    const shown = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1
        && (typeof el.checkVisibility !== 'function' || el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
    };

    let root = sel ? document.querySelector(sel) : document.body;
    if (!root) return { error: `${sel} not found` };

    // A full-screen scrim is not the thing being reviewed. When the clip lands
    // on one, step inside to the card it is dimming.
    let hops = 0;
    while (hops++ < 3) {
      const cs = getComputedStyle(root);
      const r = root.getBoundingClientRect();
      const coversViewport = r.width >= innerWidth * 0.95 && r.height >= innerHeight * 0.95;
      if (cs.position !== 'fixed' || !coversViewport) break;
      const kids = Array.from(root.children).filter(shown);
      if (kids.length !== 1) break;
      const k = kids[0].getBoundingClientRect();
      if (k.width >= r.width * 0.98 && k.height >= r.height * 0.98) break;
      root = kids[0];
    }

    const before = { visible: Math.round(root.clientHeight), full: Math.round(root.scrollHeight) };

    // Ancestors first: a fixed, viewport-height wrapper would clip the card no
    // matter how tall the card itself is allowed to become.
    for (let a = root.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.position === 'fixed' || cs.position === 'sticky') {
        a.style.setProperty('position', 'absolute', 'important');
        a.style.setProperty('inset', 'auto', 'important');
        a.style.setProperty('top', '0', 'important');
        a.style.setProperty('left', '0', 'important');
        a.style.setProperty('width', '100%', 'important');
      }
      if (cs.maxHeight !== 'none') a.style.setProperty('max-height', 'none', 'important');
      if (/auto|scroll|hidden/.test(cs.overflowY)) a.style.setProperty('overflow', 'visible', 'important');
      a.style.setProperty('height', 'auto', 'important');
    }

    // Then the card and anything scrolling inside it. Two passes, because
    // freeing a parent can reveal a child that was never given the chance to
    // overflow.
    const touched = new Set();
    const relax = (el) => {
      el.style.setProperty('max-height', 'none', 'important');
      el.style.setProperty('height', 'auto', 'important');
      el.style.setProperty('overflow', 'visible', 'important');
      touched.add(el);
    };
    const constrained = (el) => {
      const cs = getComputedStyle(el);
      if (el.scrollHeight > el.clientHeight + 2) return true;
      return cs.maxHeight !== 'none' && /auto|scroll/.test(cs.overflowY);
    };
    for (let pass = 0; pass < 2; pass++) {
      if (constrained(root) || pass === 0) relax(root);
      root.querySelectorAll('*').forEach((el) => { if (constrained(el)) relax(el); });
    }
    const expanded = touched.size;

    root.setAttribute(MARK, '1');
    const after = Math.round(root.getBoundingClientRect().height);
    return {
      selector: `[${MARK}="1"]`,
      expanded,
      scroll: {
        scrolled: before.full > before.visible + 2,
        visible: before.visible,
        full: Math.max(before.full, after),
      },
    };
  }, rootSelector || null);
}

// Volatile regions get a flat block so a clock cannot register as a change.
// Redacted regions get the same treatment, for a different reason.
async function maskRegions(page, cfg) {
  const volatile = cfg.volatile || [];
  const redact = cfg.redact && cfg.redact.enabled ? (cfg.redact.selectors || []) : [];
  if (!volatile.length && !redact.length) return;
  await page.evaluate(({ volatile, redact }) => {
    const paint = (sel, colour, tag) => {
      document.querySelectorAll(sel).forEach((el) => {
        el.setAttribute('data-uireport-masked', tag);
        el.style.setProperty('background', colour, 'important');
        el.style.setProperty('color', 'transparent', 'important');
        el.style.setProperty('border-color', colour, 'important');
        el.querySelectorAll('*').forEach((c) => {
          c.style.setProperty('color', 'transparent', 'important');
          c.style.setProperty('background', 'transparent', 'important');
        });
      });
    };
    volatile.forEach((s) => paint(s, '#E9EDF3', 'volatile'));
    redact.forEach((s) => paint(s, '#1F2937', 'redacted'));
  }, { volatile, redact }).catch(() => {});
}

// The report is shared outside the team, so captured text is scrubbed before it
// is ever written to disk — not at render time.
function scrub(probeResult, cfg) {
  if (!probeResult || !cfg.redact || !cfg.redact.enabled) return probeResult;
  const pats = (cfg.redact.patterns || []).map((p) => ({ name: p.name, re: new RegExp(p.re, 'gi') }));
  if (!pats.length) return probeResult;
  const mask = (s) => {
    if (typeof s !== 'string' || !s) return s;
    let out = s;
    for (const p of pats) out = out.replace(p.re, (m) => '•'.repeat(Math.min(m.length, 12)));
    return out;
  };
  for (const el of probeResult.elements || []) {
    el.name = mask(el.name); el.text = mask(el.text);
    if (el.control) { el.control.value = mask(el.control.value); el.control.placeholder = mask(el.control.placeholder); }
  }
  for (const h of probeResult.headings || []) h.text = mask(h.text);
  probeResult.text = mask(probeResult.text);
  return probeResult;
}

async function settle(page, waitFor) {
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  if (waitFor) await page.locator(waitFor).first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
  await sleep(150);
}

// Empty-submit each form and read back whatever the app says. Purely observed:
// no knowledge of validation rules, only of the messages a user would see.
async function probeForms(page) {
  return page.evaluate(async () => {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const out = [];
    const forms = Array.from(document.querySelectorAll('form')).slice(0, 6);
    for (const f of forms) {
      const before = new Set(Array.from(document.querySelectorAll('[role=alert],.error,.field_with_errors,.invalid-feedback')).map((e) => clean(e.textContent)));
      const invalid = [];
      for (const el of Array.from(f.elements || [])) {
        if (el.type === 'hidden' || el.disabled) continue;
        if (typeof el.checkValidity === 'function' && !el.checkValidity()) {
          const lab = el.labels && el.labels[0] ? clean(el.labels[0].textContent) : (el.name || el.type);
          invalid.push({ field: lab, message: clean(el.validationMessage) });
        }
      }
      out.push({
        form: clean(f.getAttribute('aria-label') || f.name || f.id || f.getAttribute('action') || 'form'),
        blocksEmptySubmit: invalid.length > 0,
        messages: invalid.slice(0, 20),
        existingErrors: [...before].filter(Boolean).slice(0, 10),
      });
    }
    return out;
  }).catch(() => []);
}

// Expand the viewport so a card that scrolls internally is captured whole
// rather than clipped, then shoot only what was asked for.
async function shoot(page, { clip, autoHeight, fullPage, viewport, file }) {
  if (autoHeight !== false && !clip) {
    const h = await page.evaluate(() => Math.max(document.body.scrollHeight, document.documentElement.scrollHeight)).catch(() => 0);
    const want = Math.min(Math.max(h, viewport.height), MAX_AUTO_HEIGHT);
    if (want > viewport.height) {
      await page.setViewportSize({ width: viewport.width, height: want });
      await sleep(120);
    }
  }
  if (clip) {
    const loc = page.locator(clip).first();
    await loc.waitFor({ state: 'visible', timeout: 15000 });
    const box = await loc.boundingBox();
    if (box && box.height > viewport.height) {
      await page.setViewportSize({ width: viewport.width, height: Math.min(Math.ceil(box.height) + 80, MAX_AUTO_HEIGHT) });
      await sleep(120);
    }
    await loc.screenshot({ path: file, animations: 'disabled', caret: 'hide' });
    const b = await loc.boundingBox();
    return { w: Math.round(b ? b.width : 0), h: Math.round(b ? b.height : 0) };
  }
  await page.screenshot({ path: file, fullPage: !!fullPage, animations: 'disabled', caret: 'hide' });
  const size = page.viewportSize();
  return { w: size.width, h: size.height };
}

function shotsFor(cfg, screens) {
  const shots = [];
  const vpByName = Object.fromEntries(cfg.viewports.map((v) => [v.name, v]));
  for (const sc of screens) {
    const states = sc.states && sc.states.length ? sc.states : [{ name: 'Default' }];
    const vps = (sc.viewports || cfg.defaultViewports).map((n) => vpByName[n]).filter(Boolean);
    for (const st of states) {
      for (const vp of vps) {
        shots.push({
          id: `${slugify(sc.name)}__${slugify(st.name)}__${vp.name}`,
          screen: sc.name, screenPath: st.path || sc.path,
          state: st.name, viewport: vp,
          clip: st.clip || sc.clip || null,
          waitFor: st.waitFor || sc.waitFor || null,
          steps: [...(sc.steps || []), ...(st.steps || [])],
          autoHeight: st.autoHeight !== undefined ? st.autoHeight : sc.autoHeight,
          expand: st.expand !== undefined ? st.expand : sc.expand,
          fullPage: st.fullPage !== undefined ? st.fullPage : sc.fullPage,
          note: st.note || sc.note || null,
          // A busy dashboard and a still settings page cannot share one
          // "how much counts as a change" number.
          thresholds: { ...cfg.thresholds, ...(sc.thresholds || {}), ...(st.thresholds || {}) },
        });
      }
    }
  }
  return shots;
}

// Open a shot's screen and bring it to the state it is photographed in. Every
// pass that looks at a screen goes through here, so a fingerprint taken in the
// quick pass and one taken during capture describe the same moment.
async function openShot(page, s, baseUrl) {
  await page.setViewportSize({ width: s.viewport.width, height: s.viewport.height });
  const res = await page.goto(new URL(s.screenPath, baseUrl).toString(), { waitUntil: 'domcontentloaded', timeout: 45000 });
  const status = res ? res.status() : 0;
  // A screen that errors has not changed, it has broken. Comparing an
  // error page against a real one reports every element as removed and
  // buries the one fact that matters.
  if (status >= 400) throw new Error(`the server answered ${status}`);
  await preparePage(page);
  for (const st of s.steps) await runStep(page, st, baseUrl);
  await settle(page, s.waitFor);
  // Focus is a state worth photographing, so a shot that asked for it
  // must not have it blurred away again.
  await preparePage(page, { blur: !s.steps.some((st) => st.focus !== undefined) });
  return status;
}

async function captureTarget({ browser, cfg, baseUrl, target, shots, outDir }) {
  const dir = mkdirp(path.join(outDir, 'shots', target));
  const storage = await signIn(browser, cfg, baseUrl);
  const byViewport = new Map();
  for (const s of shots) {
    const k = s.viewport.name;
    if (!byViewport.has(k)) byViewport.set(k, []);
    byViewport.get(k).push(s);
  }

  const results = [];
  for (const [vpName, group] of byViewport) {
    const vp = group[0].viewport;
    const ctx = await newContext(browser, cfg, vp, storage);
    for (const s of group) {
      const file = path.join(dir, `${s.id}.png`);
      const page = await ctx.newPage();
      const rec = { id: s.id, screen: s.screen, state: s.state, viewport: vpName, file, ok: false };
      try {
        rec.status = await openShot(page, s, baseUrl);
        // Before anything submits a form or opens a dialog, so a later quick
        // pass can tell whether this screen changed without capturing it.
        rec.fp = await fingerprint(page, cfg, s.clip);
        rec.forms = cfg.probe.forms ? await probeForms(page) : [];
        // Skipped on the repeat pass: it compares a build against itself, and
        // axe would find the same violations both times.
        if (cfg.a11y && cfg.a11y.enabled && target !== 'again') {
          rec.a11y = await audit(page, cfg.__root, { rootSelector: s.clip });
        }

        // Everything after this point measures and photographs the same,
        // fully laid-out element — so the markers land where they belong.
        let clip = s.clip;
        // On by default for a clipped card, where the whole point is the card.
        // Opt-in for a whole page, where relaxing every scroller would rearrange
        // furniture nobody asked about.
        const wantExpand = s.expand !== undefined ? s.expand : !!s.clip;
        if (wantExpand) {
          const ex = await expandForCapture(page, s.clip).catch(() => null);
          if (ex && ex.selector) {
            clip = ex.selector;
            rec.scroll = ex.scroll;
            rec.expandedCount = ex.expanded;
            await sleep(120);
          }
        }
        // Measure the real page first; masking is for the picture only, and
        // would otherwise show up as a colour change on every masked element.
        rec.probe = await probe(page, {
          maxElements: cfg.probe.maxElements,
          contrast: cfg.probe.contrast,
          rootSelector: clip,
          volatile: [...(cfg.volatile || []), ...((cfg.ignore && cfg.ignore.selectors) || [])],
        });
        scrub(rec.probe, cfg);
        await maskRegions(page, cfg);
        rec.size = await shoot(page, { ...s, clip, viewport: vp, file });
        rec.ok = true;
      } catch (e) {
        rec.error = e.message.split('\n')[0];
        // A screen that fails on one side and works on the other is itself a
        // finding, so record it instead of dropping the shot.
        try { await page.screenshot({ path: file }); rec.size = { w: vp.width, h: vp.height }; } catch (e2) { rec.file = null; }
      }
      await page.close();
      results.push(rec);
      info(`${target}  ${s.screen} · ${s.state} · ${vpName}${rec.ok ? '' : `  (${rec.error})`}`);
    }
    await ctx.close();
  }
  return results;
}

module.exports = { captureTarget, shotsFor, openShot, maskRegions, runStep, settle, probeForms, scrub, expandForCapture };
