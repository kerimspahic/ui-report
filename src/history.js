'use strict';
const fs = require('fs');
const path = require('path');
const { readJSON, writeJSON } = require('./util');

const RUN = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d$/;

// Every finished run under the output directory, newest first.
function runDirs(cfg, { exclude } = {}) {
  const base = path.resolve(cfg.__root, cfg.output.dir);
  let names = [];
  try { names = fs.readdirSync(base); } catch (e) { return []; }
  return names.filter((n) => RUN.test(n)).sort().reverse()
    .map((n) => path.join(base, n))
    .filter((d) => d !== exclude && fs.existsSync(path.join(d, 'run.json')));
}

// The last time each screen was captured, so "since my last run" needs no
// second server: those captures are the other side. A run that skipped a
// screen as unchanged has no capture of it; an earlier run does.
function lastCaptures(cfg, ids, { exclude } = {}) {
  const want = new Set(ids);
  const captures = new Map(); const fingerprints = new Map(); const widths = {};
  let newest = null;
  for (const dir of runDirs(cfg, { exclude })) {
    let run;
    try { run = readJSON(path.join(dir, 'run.json')); } catch (e) { continue; }
    if (!newest) newest = { dir, run };
    const fps = (run.fingerprints && run.fingerprints.after) || {};
    for (const c of (run.captures && run.captures.after) || []) {
      if (!want.has(c.id)) continue;
      if (!fingerprints.has(c.id) && (fps[c.id] || c.fp)) fingerprints.set(c.id, fps[c.id] || c.fp);
      if (!captures.has(c.id) && c.ok && c.file && fs.existsSync(c.file)) captures.set(c.id, { ...c, fp: fingerprints.get(c.id) || c.fp });
    }
    for (const [id, fp] of Object.entries(fps)) if (want.has(id) && !fingerprints.has(id) && fp) fingerprints.set(id, fp);
    for (const [id, w] of Object.entries((run.widths && run.widths.after) || {})) if (!widths[id]) widths[id] = w;
    if ([...want].every((id) => captures.has(id))) break;
  }
  if (!newest) return null;
  return {
    captures: [...captures.values()],
    fingerprints: Object.fromEntries(fingerprints),
    widths,
    url: newest.run.after && newest.run.after.url,
    when: newest.run.generatedAt,
  };
}

const esc = (s) => String(s === undefined || s === null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// The few facts the index shows, for a run that predates verdict.json.
function backfill(dir) {
  let run;
  try { run = readJSON(path.join(dir, 'run.json')); } catch (e) { return null; }
  const rows = run.summary || [];
  const keys = new Map();
  for (const r of rows) {
    const k = `${r.screen}\u0000${r.state}`;
    keys.set(k, (keys.get(k) || false) || r.total > 0);
  }
  const changed = [...keys.values()].filter(Boolean).length;
  const out = {
    generatedAt: run.generatedAt,
    before: run.before, after: run.after,
    line: rows.length ? `${changed} of ${keys.size} screens changed.` : 'No summary was kept for this run.',
    tone: null, counts: null, screens: keys.size, changed, identical: keys.size - changed,
    flows: { total: (run.flows || []).length, changed: (run.flows || []).filter((f) => f.changed).length },
  };
  try { writeJSON(path.join(dir, 'verdict.json'), out); } catch (e) { /* read-only is fine */ }
  return out;
}

const LEVELS = [['broken', 'Broken'], ['attention', 'Needs attention'], ['behaviour', 'Works differently'], ['look', 'Looks different']];

// One page listing every run, newest first, beside the runs themselves.
function writeIndex(cfg) {
  const base = path.resolve(cfg.__root, cfg.output.dir);
  const runs = runDirs(cfg).map((dir) => {
    let v = null;
    try { v = readJSON(path.join(dir, 'verdict.json')); } catch (e) { v = backfill(dir); }
    return v && { dir: path.basename(dir), hasReport: fs.existsSync(path.join(dir, 'report.html')), ...v };
  }).filter(Boolean);
  if (!runs.length) return null;

  const css = fs.readFileSync(path.join(__dirname, '..', 'templates', 'report.css'), 'utf8');
  const when = (r) => {
    // The folder is named from the run's UTC start time.
    const d = new Date(r.dir.replace(/T(\d\d)-(\d\d)-(\d\d)$/, 'T$1:$2:$3Z'));
    return isNaN(d) ? r.dir : d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  };
  const bar = (r) => {
    if (!r.screens) return '';
    const segs = r.counts
      ? [...LEVELS.map(([k]) => [k, r.counts[k] || 0]), ['same', r.identical || 0]]
      : [['look', r.changed || 0], ['same', r.identical || 0]];
    return `<div class="bar mini">${segs.filter(([, n]) => n).map(([k, n]) => `<span class="seg-${k}" style="flex:${n}"></span>`).join('')}</div>`;
  };
  const rows = runs.map((r) => `<li class="run${r.tone ? ` v-${esc(r.tone)}` : ''}">
    <a class="run-link" ${r.hasReport ? `href="${esc(r.dir)}/report.html"` : ''}>
      <span class="run-when">${esc(when(r))}</span>
      <span class="run-what"><span class="tag before">${esc(r.before && r.before.label)}</span> → <span class="tag after">${esc(r.after && r.after.label)}</span>${r.mode ? ` <span class="pill">${esc(r.mode)}</span>` : ''}</span>
      <span class="run-line">${esc(r.line)}</span>
      <span class="run-nums">${r.screens ? `${r.changed} of ${r.screens} changed` : ''}${r.flows && r.flows.total ? ` · ${r.flows.changed}/${r.flows.total} paths` : ''}${r.widths ? ` · ${r.widths} break${r.widths === 1 ? 's' : ''} when narrower` : ''}</span>
      ${bar(r)}
    </a></li>`).join('\n');

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${esc(cfg.product || 'ui-report')} — runs</title>
<style>${css}
.runs { list-style: none; margin: 22px 0 60px; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.run-link { display: grid; grid-template-columns: 170px 1fr auto; grid-template-areas: "when what nums" "when line line" "when bar bar"; gap: 6px 18px;
  background: var(--card); border: 1px solid var(--rule); border-radius: var(--radius); padding: 14px 18px; color: inherit; box-shadow: var(--shadow); position: relative; overflow: hidden; }
.run-link[href]:hover { text-decoration: none; border-color: var(--rule-2); box-shadow: var(--shadow-lift); }
.run-link::before { content: ""; position: absolute; inset: 0 auto 0 0; width: 4px; background: var(--v, var(--rule-2)); }
.run-when { grid-area: when; font-weight: 600; font-size: 14px; }
.run-what { grid-area: what; font-size: 13px; color: var(--ink-3); display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.run-line { grid-area: line; font-size: 15px; font-weight: 600; letter-spacing: -0.01em; }
.run-nums { grid-area: nums; font-size: 12.5px; color: var(--ink-3); white-space: nowrap; }
.bar.mini { grid-area: bar; height: 6px; margin-top: 4px; }
@media (max-width: 700px) { .run-link { grid-template-columns: 1fr; grid-template-areas: "when" "what" "line" "nums" "bar"; } }
</style></head><body>
<header class="hero"><p class="eyebrow">${esc(cfg.product || 'ui-report')}</p><h1>Every run</h1>
<p class="tagline">${runs.length} reports in ${esc(path.relative(cfg.__root, base) || base)}, newest first.</p></header>
<main><ul class="runs">${rows}</ul></main>
</body></html>`;
  const file = path.join(base, 'index.html');
  fs.writeFileSync(file, html);
  return file;
}

module.exports = { runDirs, lastCaptures, writeIndex };
