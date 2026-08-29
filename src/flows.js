'use strict';
const path = require('path');
const { mkdirp, slugify, step, ok, info, warn, sleep } = require('./util');
const { newContext, preparePage, signIn, launch } = require('./browser');
const { runStep, settle } = require('./capture');
const { pattern } = require('./crawl');

// What makes two screens "the same screen" for the purpose of comparing paths.
// Deliberately coarse: a restyled screen is still the same step, an inserted
// confirmation dialog is not.
async function signature(page, cfg) {
  return page.evaluate(({ titleSelectors, dialogSelectors }) => {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    // Layouts keep an empty dialog shell on every page; only a dialog the user
    // can actually see counts as a step of its own.
    const shown = (el, min = 40) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width < min || r.height < min) return false;
      // checkVisibility walks ancestors; reading the element's own computed
      // style misses a wrapper faded out with opacity, which is how most of
      // these dialogs are hidden.
      if (typeof el.checkVisibility === 'function') {
        if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
      }
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
      if (cs.pointerEvents === 'none' && cs.position === 'fixed') return false;
      return true;
    };
    const dialog = Array.from(document.querySelectorAll(dialogSelectors.join(','))).find(shown);
    // Layouts hide whole panels (assistants, drawers) that sit earlier in the
    // document than the real page heading.
    const scope = document.querySelector('main,[role=main],#main-content,#content') || document;
    const pickHeading = (root) => {
      const cands = Array.from(root.querySelectorAll('h1,h2,h3'))
        .filter((h) => shown(h, 1) && clean(h.innerText))
        .filter((h) => !h.closest('aside,nav,[role=complementary],[role=navigation],[data-controller*=assistant]'));
      if (!cands.length) return null;
      // The page's own title outranks a panel heading further down, so rank by
      // level first and position second.
      cands.sort((a, b) => (+a.tagName[1] - +b.tagName[1])
        || (a.getBoundingClientRect().top - b.getBoundingClientRect().top));
      return cands[0];
    };
    // A configured selector always wins: guessing which heading names a screen
    // is exactly the kind of thing that goes wrong quietly.
    let named = '';
    for (const sel of (titleSelectors || [])) {
      const el = Array.from(document.querySelectorAll(sel)).find((e) => shown(e, 1) && clean(e.innerText));
      if (el) { named = clean(el.innerText); break; }
    }
    const h1 = pickHeading(scope) || pickHeading(document);
    return {
      path: location.pathname,
      title: clean(document.title),
      heading: named || clean(h1 ? h1.innerText : ''),
      dialog: dialog ? clean((dialog.querySelector('h1,h2,h3,[role=heading]') || {}).innerText || 'dialog') : null,
      controls: Array.from(document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea'))
        .filter((e) => e.offsetParent !== null).length,
    };
  }, {
    titleSelectors: cfg.titleSelectors || [],
    dialogSelectors: (cfg.dialogSelectors && cfg.dialogSelectors.length)
      ? cfg.dialogSelectors : ['[role=dialog]', 'dialog[open]', '.modal'],
  }).catch(() => ({ path: '?', title: '?', heading: '', dialog: null, controls: 0 }));
}

function toStep(sig, cfg, index, action) {
  const p = pattern(sig.path, cfg.crawl.collapseIds);
  const title = sig.dialog ? `${sig.dialog} (dialog)` : (sig.heading || sig.title || p);
  // The address is the one identity that is always right, so it travels with
  // every step even when the heading is a good one.
  return {
    index,
    action,
    title,
    where: p,
    dialog: !!sig.dialog,
    signature: `${p}|${(sig.dialog || sig.heading || sig.title || '').toLowerCase()}`,
  };
}

async function replay(browser, cfg, baseUrl, flow, target, outDir, storage) {
  const dir = mkdirp(path.join(outDir, 'flows', target, slugify(flow.name)));
  const vp = cfg.viewports.find((v) => v.name === (flow.viewport || cfg.defaultViewports[0])) || cfg.viewports[0];
  const ctx = await newContext(browser, cfg, vp, storage);
  const page = await ctx.newPage();
  const steps = [];
  let failedAt = null;

  try {
    const start = new URL(flow.start || '/', baseUrl).toString();
    // One retry: a dev server's first response of a run is often the slow one,
    // and a path reported as "unwalkable" for that reason would be a lie.
    try {
      await page.goto(start, { waitUntil: 'domcontentloaded', timeout: 45000 });
    } catch (e) {
      await sleep(2000);
      await page.goto(start, { waitUntil: 'domcontentloaded', timeout: 60000 });
    }
    await preparePage(page);
    await settle(page, flow.waitFor);
    let sig = await signature(page, cfg);
    let s = toStep(sig, cfg, 0, 'Start');
    s.shot = path.join(dir, `00.png`);
    await page.screenshot({ path: s.shot, animations: 'disabled', caret: 'hide', scale: 'css' }).catch(() => { s.shot = null; });
    steps.push(s);

    for (let i = 0; i < flow.steps.length; i++) {
      let action;
      try {
        action = await runStep(page, flow.steps[i], baseUrl);
      } catch (e) {
        failedAt = { index: i + 1, reason: e.message.split('\n')[0], step: flow.steps[i] };
        break;
      }
      await settle(page, null);
      await preparePage(page);
      sig = await signature(page, cfg);
      const st = toStep(sig, cfg, i + 1, `${action.kind}: ${action.label}`);
      st.shot = path.join(dir, `${String(i + 1).padStart(2, '0')}.png`);
      await page.screenshot({ path: st.shot, animations: 'disabled', caret: 'hide', scale: 'css' }).catch(() => { st.shot = null; });
      // Consecutive identical signatures are one screen, not two steps.
      if (steps.length && steps[steps.length - 1].signature === st.signature) {
        steps[steps.length - 1].action += ` → ${action.kind}: ${action.label}`;
        steps[steps.length - 1].shot = st.shot;
      } else {
        steps.push(st);
      }
    }
  } catch (e) {
    failedAt = failedAt || { index: steps.length, reason: e.message.split('\n')[0] };
  }

  await ctx.close();
  return { name: flow.name, description: flow.description, steps, failedAt };
}

async function replayAll(browser, cfg, baseUrl, target, outDir) {
  if (!cfg.flows.length) return [];
  const storage = await signIn(browser, cfg, baseUrl);
  const runs = [];
  for (const f of cfg.flows) {
    step(`${target}  flow: ${f.name}`);
    const r = await replay(browser, cfg, baseUrl, f, target, outDir, storage);
    if (r.failedAt) info(`stopped at step ${r.failedAt.index}: ${r.failedAt.reason}`);
    runs.push(r);
  }
  return runs;
}

// ---------------------------------------------------------------- recorder

const RECORDER = () => {
  const sel = (el) => {
    if (!el || el.nodeType !== 1) return null;
    const tid = el.getAttribute('data-testid') || el.getAttribute('data-test-id');
    if (tid) return `[data-testid="${tid}"]`;
    if (el.id && !/^\d/.test(el.id) && document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1) return `#${CSS.escape(el.id)}`;
    const name = el.getAttribute('name');
    if (name && document.querySelectorAll(`[name="${CSS.escape(name)}"]`).length === 1) return `[name="${CSS.escape(name)}"]`;
    const text = (el.innerText || el.value || '').replace(/\s+/g, ' ').trim();
    if (text && text.length <= 40) {
      const tag = el.tagName.toLowerCase();
      if (tag === 'button' || tag === 'a' || el.type === 'submit') {
        return `${tag}:has-text("${text.replace(/"/g, '\\"')}")`;
      }
    }
    const parts = [];
    let n = el;
    while (n && n.nodeType === 1 && parts.length < 6 && n.tagName !== 'BODY') {
      const p = n.parentElement;
      const idx = p ? Array.from(p.children).filter((c) => c.tagName === n.tagName).indexOf(n) + 1 : 1;
      parts.unshift(`${n.tagName.toLowerCase()}:nth-of-type(${idx})`);
      n = p;
    }
    return parts.join(' > ');
  };
  const send = (s) => window.__uireport_record(s);
  document.addEventListener('click', (e) => {
    const t = e.target.closest('a,button,[role=button],input[type=submit],input[type=checkbox],input[type=radio],label,summary,[onclick]');
    if (!t) return;
    const s = sel(t);
    if (!s) return;
    if (t.type === 'checkbox') send({ [t.checked ? 'uncheck' : 'check']: s });
    else send({ click: s });
  }, true);
  document.addEventListener('change', (e) => {
    const t = e.target;
    const s = sel(t);
    if (!s) return;
    if (t.tagName === 'SELECT') send({ select: s, value: t.value });
    else if (t.type === 'checkbox' || t.type === 'radio') { /* handled on click */ }
    else if (t.value !== undefined && t.type !== 'password') send({ fill: s, value: t.value });
  }, true);
  const banner = document.createElement('div');
  banner.textContent = 'Recording — click through the path, then close this window';
  banner.style.cssText = 'position:fixed;z-index:2147483647;left:0;right:0;bottom:0;background:#111827;color:#fff;font:600 13px system-ui;padding:10px 16px;text-align:center;';
  (document.body || document.documentElement).appendChild(banner);
};

async function record(cfg, name, startPath) {
  const browser = await launch(cfg.__root, { headless: false });
  const storage = await signIn(browser, cfg, cfg.after.url);
  const vp = cfg.viewports.find((v) => v.name === cfg.defaultViewports[0]) || cfg.viewports[0];
  const ctx = await newContext(browser, cfg, vp, storage);
  const steps = [];
  await ctx.exposeBinding('__uireport_record', (_src, s) => {
    const last = steps[steps.length - 1];
    // Typing fires change once per field; keep only the final value.
    if (last && s.fill && last.fill === s.fill) last.value = s.value;
    else steps.push(s);
    info(`recorded  ${JSON.stringify(s)}`);
  });
  await ctx.addInitScript(RECORDER);
  const page = await ctx.newPage();
  await page.goto(new URL(startPath || '/', cfg.after.url).toString(), { waitUntil: 'domcontentloaded' });
  step('Recording. Click through the path in the browser window, then close it.');
  await new Promise((resolve) => {
    ctx.on('close', resolve);
    page.on('close', () => setTimeout(resolve, 300));
  });
  await browser.close().catch(() => {});
  return { name, start: startPath || '/', steps };
}

module.exports = { replay, replayAll, record, signature };
