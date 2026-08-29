'use strict';
const fs = require('fs');
const path = require('path');
const { warn } = require('./util');

// axe-core is the rules engine behind Lighthouse's accessibility audit. The tool
// carries its own, and falls back to the project's if one is ever missing.
let cached;
function axeSource(root) {
  if (cached !== undefined) return cached;
  // Ours first, for the same reason Playwright is: the project under test is
  // not responsible for what this tool needs.
  const candidates = [
    path.join(__dirname, '..', 'node_modules', 'axe-core', 'axe.min.js'),
    path.join(root, 'node_modules', 'axe-core', 'axe.min.js'),
    path.join(root, 'playwright', 'node_modules', 'axe-core', 'axe.min.js'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) { cached = fs.readFileSync(c, 'utf8'); return cached; }
  }
  cached = null;
  return cached;
}

let warned = false;

// Only rules whose failure a person actually meets. The full rule set includes
// advisory checks that would fill a customer's report with work nobody asked
// for on this change.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

async function audit(page, root, { rootSelector } = {}) {
  const src = axeSource(root);
  if (!src) {
    if (!warned) { warn('axe-core is not installed, so accessibility is not being checked'); warned = true; }
    return null;
  }
  try {
    await page.evaluate(src);
    return await page.evaluate(async ({ tags, sel }) => {
      /* global axe */
      const res = await axe.run(sel ? document.querySelector(sel) || document : document, {
        runOnly: { type: 'tag', values: tags },
        resultTypes: ['violations'],
        performanceTimer: false,
      });
      const clean = (s) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      return res.violations.map((v) => ({
        id: v.id,
        impact: v.impact || 'minor',
        help: v.help,
        // The element is named the way the rest of the report names elements,
        // so a reader can find it without a selector.
        nodes: v.nodes.slice(0, 8).map((n) => ({
          target: (n.target || []).join(' '),
          label: clean((() => {
            const el = document.querySelector((n.target || [])[0] || '');
            if (!el) return '';
            return el.getAttribute('aria-label') || el.innerText || el.getAttribute('alt')
              || el.getAttribute('placeholder') || el.tagName.toLowerCase();
          })()),
        })),
      }));
    }, { tags: TAGS, sel: rootSelector || null });
  } catch (e) {
    warn(`accessibility check failed: ${e.message.split('\n')[0]}`);
    return null;
  }
}

// Counted per rule, not per element.
//
// The obvious approach — identify each failing element and compare the two
// sets — does not survive a rebuilt page. axe names an element with a CSS path
// built from its classes and its position, so moving a wrapper renames every
// element under it and each unchanged violation reads as a brand new one. The
// same screen scored eight new barriers against itself that way. Naming them by
// their visible text instead only moves the problem: text is what changes.
//
// What is true regardless of how the markup was rearranged is how many elements
// fail each rule. A rule that failed twelve times and now fails fifteen is three
// new barriers, whoever they belong to.
function byRule(list) {
  const out = new Map();
  for (const v of list || []) {
    out.set(v.id, { id: v.id, help: v.help, impact: v.impact, count: v.nodes.length, examples: v.nodes });
  }
  return out;
}

function diffA11y(before, after) {
  if (!before || !after) return null;
  const b = byRule(before); const a = byRule(after);
  const introduced = []; const fixed = [];
  for (const [id, r] of a) {
    const was = b.has(id) ? b.get(id).count : 0;
    if (r.count > was) introduced.push({ ...r, was, now: r.count, added: r.count - was });
  }
  for (const [id, r] of b) {
    const now = a.has(id) ? a.get(id).count : 0;
    if (now < r.count) fixed.push({ ...r, was: r.count, now, removed: r.count - now });
  }
  if (!introduced.length && !fixed.length) return null;
  const standing = [...a.values()].reduce((n, r) => n + r.count, 0);
  return { introduced, fixed, standing, count: introduced.reduce((n, r) => n + r.added, 0) };
}

module.exports = { audit, diffA11y };
