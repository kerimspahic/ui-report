'use strict';
const fs = require('fs');
const path = require('path');
const { mkdirp, readJSON, writeJSON, step, ok, die, info } = require('./util');

const DIR = '.uireport-baseline';

const dir = (cfg) => path.join(cfg.__root, DIR);

function load(cfg) {
  const f = path.join(dir(cfg), 'captures.json');
  if (!fs.existsSync(f)) die(`no approved baseline yet — run \`uireport run\` then \`uireport approve\``);
  const data = readJSON(f);
  // Paths are stored relative so an approved baseline survives a moved checkout.
  for (const c of data.captures) if (c.file) c.file = path.join(dir(cfg), c.file);
  return data;
}

// Promote the "new" side of the last run to the reference every later run
// compares against.
function approve(cfg, runDir) {
  const runFile = path.join(runDir, 'run.json');
  if (!fs.existsSync(runFile)) die(`no run found at ${runFile}`);
  const run = readJSON(runFile);
  const d = mkdirp(dir(cfg));
  const shots = mkdirp(path.join(d, 'shots'));

  fs.rmSync(shots, { recursive: true, force: true });
  mkdirp(shots);

  const captures = run.captures.after.map((c) => {
    const copy = { ...c };
    if (c.file && fs.existsSync(c.file)) {
      const rel = path.join('shots', path.basename(c.file));
      fs.copyFileSync(c.file, path.join(d, rel));
      copy.file = rel;
    } else copy.file = null;
    return copy;
  });

  writeJSON(path.join(d, 'captures.json'), {
    approvedAt: new Date().toISOString(),
    label: run.after.label,
    url: run.after.url,
    screens: run.screens,
    captures,
  });
  ok(`baseline approved — ${captures.length} screens stored in ${DIR}/`);
  info('set before.source to "baseline" in uireport.config.json to compare against it');
}

module.exports = { load, approve, dir, DIR };
