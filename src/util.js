'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const E = process.stderr.isTTY ? String.fromCharCode(27) : '';
const C = {
  reset: `${E}[0m`, bold: `${E}[1m`, dim: `${E}[2m`,
  red: `${E}[31m`, green: `${E}[32m`, yellow: `${E}[33m`,
  blue: `${E}[34m`, cyan: `${E}[36m`,
};

let quiet = false;
const setQuiet = (v) => { quiet = v; };

const step = (m) => { if (!quiet) process.stderr.write(`${C.cyan}·${C.reset} ${m}\n`); };
const ok = (m) => { if (!quiet) process.stderr.write(`${C.green}✓${C.reset} ${m}\n`); };
const warn = (m) => process.stderr.write(`${C.yellow}!${C.reset} ${m}\n`);
const info = (m) => { if (!quiet) process.stderr.write(`  ${C.dim}${m}${C.reset}\n`); };
const die = (m) => { process.stderr.write(`${C.red}✗${C.reset} ${m}\n`); process.exit(1); };

function mkdirp(p) { fs.mkdirSync(p, { recursive: true }); return p; }

function readJSON(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { if (fallback !== undefined) return fallback; throw e; }
}

function writeJSON(p, obj) {
  mkdirp(path.dirname(p));
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
}

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
}

function shSafe(cmd, args, opts = {}) {
  try { return sh(cmd, args, opts); } catch (e) { return null; }
}

function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'x';
}

function repoRoot(from = process.cwd()) {
  return shSafe('git', ['-C', from, 'rev-parse', '--show-toplevel']) || from;
}

// Longest common subsequence over two arrays with a custom equality.
// Drives the flow-step diff: an inserted step is what turns A->B into A->C->B.
function lcsDiff(a, b, eq = (x, y) => x === y) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = eq(a[i], b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (eq(a[i], b[j])) { out.push({ type: 'same', a: a[i], b: b[j], ai: i, bi: j }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'remove', a: a[i], ai: i }); i++; }
    else { out.push({ type: 'add', b: b[j], bi: j }); j++; }
  }
  while (i < n) { out.push({ type: 'remove', a: a[i], ai: i }); i++; }
  while (j < m) { out.push({ type: 'add', b: b[j], bi: j }); j++; }
  return out;
}

const round = (n, d = 0) => { const f = 10 ** d; return Math.round(n * f) / f; };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Poll until something is serving. A health path is tried first when the
// project names one; a root that answers at all is good enough otherwise.
async function waitForUp(url, { timeout = 240000, label = 'app', path: healthPath, hint } = {}) {
  const deadline = Date.now() + timeout;
  let lastErr = '';
  while (Date.now() < deadline) {
    if (healthPath) {
      try {
        const res = await fetch(`${url}${healthPath}`, { signal: AbortSignal.timeout(3000) });
        if (res.ok) return true;
        lastErr = `HTTP ${res.status}`;
      } catch (e) { lastErr = e.message; }
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual' });
      if (res.status < 500) return true;
      lastErr = `HTTP ${res.status}`;
    } catch (e) { lastErr = e.message; }
    await sleep(2000);
  }
  die(`${label} at ${url} did not come up within ${Math.round(timeout / 1000)}s (${lastErr})${hint ? `\n  ${hint}` : ''}`);
}

module.exports = {
  C, setQuiet, step, ok, warn, info, die,
  mkdirp, readJSON, writeJSON, sh, shSafe,
  slugify, repoRoot, lcsDiff, round, sleep, waitForUp,
};
