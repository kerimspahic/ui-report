#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const U = require('./util');
const { step, ok, info, warn, die, mkdirp, writeJSON, readJSON, slugify, repoRoot } = U;
const Config = require('./config');
const { launch, newContext, signIn } = require('./browser');
const { captureTarget, shotsFor } = require('./capture');
const { crawl } = require('./crawl');
const { diffShot, diffFlow, confirmAgainst, noisyKeys } = require('./diff');
const { replayAll, record } = require('./flows');
const { comparePair } = require('./pixels');
const Worktree = require('./worktree');
const Baseline = require('./baseline');
const Report = require('./report');
const { encodeAll } = require('./encode');
const { fingerprintTarget } = require('./fingerprint');
const { sweepTarget, compareWidths } = require('./widths');
const History = require('./history');

const VERSION = '1.0.0';

function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) out.flags[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith('--')) out.flags[k] = argv[++i];
      else out.flags[k] = true;
    } else out._.push(a);
  }
  return out;
}

function overridesFrom(flags) {
  const o = {};
  if (flags.after) o.after = { url: flags.after };
  if (flags.title) o.title = flags.title;
  if (flags.out) o.output = { dir: flags.out };
  if (flags.before) {
    const b = String(flags.before);
    if (b === 'baseline') o.before = { source: 'baseline' };
    else if (b === 'last') o.before = { source: 'last' };
    else if (b.startsWith('url:')) o.before = { source: 'url', url: b.slice(4) };
    else if (b.startsWith('ref:')) o.before = { source: 'ref', ref: b.slice(4) };
    else if (/^https?:/.test(b)) o.before = { source: 'url', url: b };
    else o.before = { source: 'ref', ref: b };
  }
  if (flags.viewports) o.defaultViewports = String(flags.viewports).split(',').map((s) => s.trim());
  return o;
}

// ------------------------------------------------------------------- init

// The branch this project treats as trunk, which is what a change is normally
// measured against. "HEAD" would compare the branch with itself.
function trunkBranch(root) {
  const head = U.shSafe('git', ['-C', root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (head) return head.replace(/^origin\//, '');
  for (const b of ['main', 'master', 'develop']) {
    if (U.shSafe('git', ['-C', root, 'rev-parse', '--verify', '--quiet', b])) return b;
  }
  return 'HEAD';
}

function detectPreset(root) {
  const has = (...p) => fs.existsSync(path.join(root, ...p));
  if (has('bin', 'rails') || has('config', 'application.rb')) return 'rails';
  return null;
}

function cmdInit(args) {
  const root = repoRoot();
  const file = path.join(root, Config.FILE);
  if (fs.existsSync(file) && !args.flags.force) die(`${Config.FILE} already exists — pass --force to overwrite`);

  const preset = args.flags.preset || detectPreset(root);
  const ref = args.flags.before || trunkBranch(root);
  const todo = [
    preset ? null : 'serve.command — how to start this app, with {port} where its port goes',
    'auth.email and auth.password, or export UIREPORT_EMAIL and UIREPORT_PASSWORD',
    'auth.enabled: false instead, if the application has no sign-in',
  ].filter(Boolean);

  const starter = {
    '//': `Fill in: ${todo.join('; ')}.`,
    title: args.flags.title || 'Interface change report',
    subtitle: 'What changed on screen, and what changed in the steps',
    product: path.basename(root),
    after: { url: args.flags.after || 'http://localhost:3000', label: 'New' },
    before: { source: 'ref', ref, label: 'Current' },
    auth: {
      enabled: true,
      email: args.flags.email || '',
      password: args.flags.password || '',
    },
    defaultViewports: ['desktop'],
    crawl: { enabled: true, start: ['/'], maxScreens: 25, maxDepth: 2 },
    screens: [],
    flows: [],
    volatile: [],
    redact: { enabled: true, selectors: [] },
  };
  // A preset supplies serve.command, the sign-in path and the crawl
  // exclusions. Writing those keys here as nulls would override it, since
  // anything the config states beats the preset behind it.
  if (preset) starter.preset = preset;
  else starter.serve = { command: args.flags.serve || null, prepare: [], copy: ['.env'], healthPath: null };

  writeJSON(file, starter);
  ok(`wrote ${path.relative(process.cwd(), file)}`);
  if (preset) info(`using the "${preset}" preset: serve command, sign-in path and crawl exclusions come from it`);
  if (ref === 'HEAD') warn('no trunk branch found — set before.ref, or the report compares this version with itself');
  else info(`comparing against "${ref}" — change before.ref for anything else`);
  for (const t of todo) info(`still to fill in: ${t}`);
  info('then:  uireport crawl --write   and   uireport run --open');
  info('worth ignoring in git: tmp/ui-report/ and .uireport-baseline/');
}

// ------------------------------------------------------------------ crawl

async function cmdCrawl(args) {
  const cfg = Config.require();
  const browser = await launch(cfg.__root, { browser: cfg.browser });
  try {
    const storage = await signIn(browser, cfg, cfg.after.url);
    const ctx = await newContext(browser, cfg, cfg.viewports[0], storage);
    const screens = await crawl(ctx, cfg.after.url, cfg);
    await ctx.close();
    if (args.flags.write) {
      const raw = readJSON(cfg.__path);
      const known = new Set((raw.screens || []).map((s) => s.path));
      raw.screens = [...(raw.screens || []), ...screens.filter((s) => !known.has(s.path))];
      writeJSON(cfg.__path, raw);
      ok(`${raw.screens.length} screens now listed in ${Config.FILE}`);
    } else {
      process.stdout.write(JSON.stringify(screens, null, 2) + '\n');
      info('pass --write to save these into the config');
    }
  } finally { await browser.close(); }
}

// ----------------------------------------------------------------- record

async function cmdRecord(args) {
  const cfg = Config.require();
  const name = args._[0];
  if (!name) die('usage: uireport record "<flow name>" [--start /path]');
  const flow = await record(cfg, name, args.flags.start);
  if (!flow.steps.length) { warn('nothing was recorded'); return; }
  const raw = readJSON(cfg.__path);
  raw.flows = (raw.flows || []).filter((f) => f.name !== name);
  raw.flows.push(flow);
  writeJSON(cfg.__path, raw);
  ok(`flow "${name}" saved with ${flow.steps.length} steps`);
}

// -------------------------------------------------------------------- run

async function cmdRun(args) {
  const cfg = Config.require(process.cwd(), overridesFrom(args.flags));
  Object.assign(cfg, Config.deepMerge(cfg, overridesFrom(args.flags)));

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = mkdirp(path.resolve(cfg.__root, cfg.output.dir, stamp));
  const cleanups = [];
  let browser = null;

  // An interrupted run must not leave a checkout or a server behind.
  let cleaning = null;
  const cleanUp = async () => {
    if (cleaning) return cleaning;
    cleaning = (async () => {
      if (browser) { await browser.close().catch(() => {}); browser = null; }
      for (const fn of cleanups.splice(0)) {
        try { await fn(); } catch (e) { warn(`cleanup failed: ${e.message}`); }
      }
    })();
    return cleaning;
  };
  const onSignal = (sig) => { process.stderr.write('\n'); cleanUp().then(() => process.exit(sig === 'SIGINT' ? 130 : 143)); };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const usingBaseline = cfg.before.source === 'baseline';
  const usingLast = cfg.before.source === 'last';
  // Either way the other side is pictures already taken, not a second server.
  const stored = usingBaseline || usingLast;
  let before;
  if (usingLast) {
    if (!History.runDirs(cfg, { exclude: outDir }).length) die('there is no earlier run to compare against — run once without `--before last` first');
    // The captures themselves are picked once the screens are known.
    // Same database, but records may have changed since, so the report keeps
    // its note about list lengths.
    before = { label: 'Last run', how: '', sameData: null, cleanup: [] };
  } else if (usingBaseline) {
    const bl = Baseline.load(cfg);
    before = { url: bl.url, label: cfg.before.label || bl.label || 'Approved', how: `The version approved on ${new Date(bl.approvedAt).toLocaleDateString()}.`, baseline: bl, cleanup: [] };
  } else if (cfg.before.source === 'ref') {
    before = await Worktree.serveRef(cfg, cfg.before.ref, { logFile: path.join(outDir, 'before-server.log') });
    cleanups.push(...before.cleanup);
  } else {
    // Something already serving, at an address the config names.
    if (!cfg.before.url) die('set before.url, or use before.source "ref" to serve another commit');
    step(`Before build: ${cfg.before.url}`);
    await U.waitForUp(cfg.before.url, { label: 'before build', path: (cfg.serve || {}).healthPath });
    before = {
      url: cfg.before.url,
      label: cfg.before.label || 'Current',
      how: 'A build already running at this address.',
      // Whether it shares a database with the version under review is not
      // knowable from an address alone, so the report says so.
      sameData: null,
      cleanup: [],
    };
  }

  step(`After build: ${cfg.after.url}`);
  await U.waitForUp(cfg.after.url, { label: 'after build', path: (cfg.serve || {}).healthPath });

  browser = await launch(cfg.__root, { browser: cfg.browser });
  let htmlFile = null;

  try {
    // --- screens
    let screens = cfg.screens || [];
    let screensSource = null;
    if (args.flags.screens) {
      const only = String(args.flags.screens).split(',').map((s) => s.trim());
      screens = only.map((p) => ({ name: p, path: p }));
      screensSource = `Limited to ${only.length} screen${only.length === 1 ? '' : 's'} named on the command line.`;
    } else if (!screens.length && cfg.crawl.enabled) {
      const storage = await signIn(browser, cfg, cfg.after.url);
      const ctx = await newContext(browser, cfg, cfg.viewports[0], storage);
      screens = await crawl(ctx, cfg.after.url, cfg);
      await ctx.close();
      screensSource = `Screens were found automatically by following links from ${cfg.crawl.start.join(', ')}, up to ${cfg.crawl.maxScreens}.`;
    } else if (screens.length) {
      screensSource = `${screens.length} screens were listed for this report.`;
    }
    if (!screens.length) die('no screens to compare — add some to the config or enable crawling');

    let shots = shotsFor(cfg, screens);
    const noteById = new Map(shots.map((s) => [s.id, s.note]));

    let last = null;
    if (usingLast) {
      last = History.lastCaptures(cfg, shots.map((s) => s.id), { exclude: outDir });
      before.url = last.url;
      before.how = `This project's previous run, from ${new Date(last.when).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} — each screen as it was the last time it was captured.`;
      before.label = `Last run, ${new Date(last.when).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
      const have = new Set(last.captures.map((c) => c.id));
      const missing = shots.filter((s) => !have.has(s.id)).length;
      if (missing) warn(`${missing} screen states were never captured before, so they show as new`);
    }
    const storedCaps = usingLast ? last.captures : (usingBaseline ? before.baseline.captures : null);

    // --- the quick look: skip what did not change
    const fingerprints = { after: {}, before: {} };
    let skipped = [];
    if (args.flags.changed) {
      fingerprints.after = await fingerprintTarget({ browser, cfg, baseUrl: cfg.after.url, shots, label: 'new version' });
      fingerprints.before = stored
        ? (usingLast ? last.fingerprints : Object.fromEntries(storedCaps.map((c) => [c.id, c.fp])))
        : await fingerprintTarget({ browser, cfg, baseUrl: before.url, shots, label: 'old version' });
      const same = (s) => !!fingerprints.after[s.id] && fingerprints.after[s.id] === fingerprints.before[s.id];
      skipped = shots.filter(same);
      shots = shots.filter((s) => !same(s));
      ok(`${skipped.length} of ${skipped.length + shots.length} screen states look exactly the same and are skipped`);
    }
    step(`${shots.length} screen states to capture on each side`);

    // --- capture
    const afterCaps = shots.length ? await captureTarget({ browser, cfg, baseUrl: cfg.after.url, target: 'after', shots, outDir }) : [];
    const beforeCaps = stored
      ? storedCaps.filter((c) => shots.some((s) => s.id === c.id))
      : (shots.length ? await captureTarget({ browser, cfg, baseUrl: before.url, target: 'before', shots, outDir }) : []);
    for (const c of afterCaps) if (c.fp) fingerprints.after[c.id] = c.fp;

    // One more pass over the new build, whose code has not changed between the
    // two. It pays for two things at once: whatever differs between these two
    // captures is this screen's own noise and cannot be evidence of anything,
    // and a finding that fails to show up against the second capture did not
    // reproduce and does not belong in the report.
    const learning = cfg.noise.learn !== false && !usingBaseline && !args.flags['no-learn'];
    const againCaps = learning && shots.length
      ? await captureTarget({ browser, cfg, baseUrl: cfg.after.url, target: 'again', shots, outDir })
      : [];

    const bById = new Map(beforeCaps.map((c) => [c.id, c]));
    const aById = new Map(afterCaps.map((c) => [c.id, c]));
    const a2ById = new Map(againCaps.map((c) => [c.id, c]));

    // --- pixels
    const pxCtx = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const pxPage = await pxCtx.newPage();
    await pxPage.goto('about:blank');
    const pxDir = mkdirp(path.join(outDir, 'shots', 'difference'));

    const rows = [];
    let noiseSuppressed = 0; let unconfirmed = 0;
    const learned = {};
    for (const s of shots) {
      const b = bById.get(s.id); const a = aById.get(s.id); const a2 = a2ById.get(s.id);
      const px = { antialias: cfg.thresholds.antialias !== false };

      // What this screen does on its own, with nothing changed.
      let noise = null; let noiseFloor = 0;
      if (a2 && a && a.ok && a2.ok) {
        noise = noisyKeys(diffShot(a, a2, cfg, s.thresholds));
        noiseSuppressed += noise.size;
        if (a.file && a2.file && fs.existsSync(a.file) && fs.existsSync(a2.file)) {
          try {
            const n = await comparePair(pxPage, a.file, a2.file, path.join(pxDir, `${s.id}.noise.png`), px);
            noiseFloor = n.percent;
          } catch (e) { /* the floor stays at zero */ }
        }
      }

      const d = diffShot(b, a, cfg, s.thresholds, noise);
      learned[s.id] = { noise: noise ? [...noise] : null, thresholds: s.thresholds };
      if (noise && b && b.ok && a2 && a2.ok) {
        confirmAgainst(d, diffShot(b, a2, cfg, s.thresholds, noise));
        unconfirmed += d.unconfirmed || 0;
      }
      d.noiseFloor = noiseFloor || undefined;
      d.note = noteById.get(s.id) || null;
      if (!d.unreadable && b && a && b.file && a.file && fs.existsSync(b.file) && fs.existsSync(a.file)) {
        try {
          d.pixels = await comparePair(pxPage, b.file, a.file, path.join(pxDir, `${s.id}.png`), px);
          // A picture-only change has to beat what the screen does when nothing
          // changed at all, not just the configured floor.
          if (d.pixels.percent >= Math.max(s.thresholds.pixel, noiseFloor * 1.5) && d.total === 0 && !d.headline) {
            // Something moved that the element pass could not name.
            d.total = 1;
            d.counts.picture = 1;
          }
        } catch (e) { warn(`difference image failed for ${s.id}: ${e.message.split('\n')[0]}`); }
      }
      rows.push({ before: b, after: a, diff: d });
    }
    await pxCtx.close();

    // --- flows
    let flows = [];
    if (cfg.flows.length && !args.flags['no-flows'] && !stored) {
      const aRuns = await replayAll(browser, cfg, cfg.after.url, 'after', outDir);
      const bRuns = await replayAll(browser, cfg, before.url, 'before', outDir);
      const bByName = new Map(bRuns.map((r) => [r.name, r]));
      flows = aRuns.map((r) => diffFlow(bByName.get(r.name) || { name: r.name, steps: [] }, r));
    } else if (cfg.flows.length && stored) {
      warn('paths are not compared against stored pictures — they need both builds running');
    }

    // --- narrower and narrower
    let widths = null;
    if (cfg.widths.enabled !== false && !args.flags['no-widths'] && shots.length) {
      const wA = await sweepTarget({ browser, cfg, baseUrl: cfg.after.url, shots, target: 'after', outDir });
      let wB = null;
      if (usingLast) wB = last.widths;
      else if (!stored) {
        // The old version is photographed wherever the new one broke, so the
        // two can be shown side by side.
        const shootAt = Object.fromEntries(Object.entries(wA).map(([id, r]) => [id, r.widths.filter((x) => x.problems.length).map((x) => x.w)]));
        wB = await sweepTarget({ browser, cfg, baseUrl: before.url, shots, target: 'before', outDir, shootAt });
      }
      widths = { after: wA, before: wB };
    }

    // --- report
    const vpNames = [...new Set(shots.map((s) => s.viewport.name))];
    const model = {
      title: cfg.title,
      subtitle: cfg.subtitle,
      product: cfg.product,
      generatedAt: new Date().toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' }),
      viewportNote: vpNames.map((n) => {
        const v = cfg.viewports.find((x) => x.name === n);
        return `${n} ${v.width}×${v.height}`;
      }).join(', '),
      screensSource,
      dataNote: before.sameData === true ? null
        : 'The two versions may not be reading the same records. Layout, wording, controls, steps and readability are compared regardless; the number of rows in a list is reported separately and should be read with that in mind.',
      before: { label: before.label, url: before.url, how: before.how },
      after: { label: cfg.after.label, url: cfg.after.url, how: 'The version being reviewed.' },
      mode: [usingLast ? 'since last run' : '', args.flags.changed ? 'changed screens only' : ''].filter(Boolean).join(', ') || null,
      skipped: skipped.map((s) => ({ screen: s.screen, state: s.state, viewport: s.viewport.name })),
      widths: widths && widths.before ? compareWidths(widths.before, widths.after) : null,
      shots: rows,
      flows,
    };

    await encodeAll(browser, Report.imageFiles(model));
    htmlFile = Report.write(model, cfg, outDir);
    ok(`report written to ${htmlFile}`);

    writeJSON(path.join(outDir, 'run.json'), {
      version: VERSION,
      generatedAt: new Date().toISOString(),
      before: { label: before.label, url: before.url },
      after: { label: cfg.after.label, url: cfg.after.url },
      screens,
      captures: { before: beforeCaps, after: afterCaps },
      model: { ...model, shots: undefined, flows: undefined },
      pixels: Object.fromEntries(rows.filter((r) => r.diff.pixels).map((r) => [r.diff.id, r.diff.pixels])),
      flowRuns: flows.map((f) => ({ name: f.name, description: f.description, beforeSteps: f.beforeSteps, afterSteps: f.afterSteps, beforeFailed: f.beforeFailed, afterFailed: f.afterFailed })),
      learned,
      fingerprints,
      widths,
      summary: rows.map((r) => ({ id: r.diff.id, screen: r.diff.screen, state: r.diff.state, viewport: r.diff.viewport, counts: r.diff.counts, total: r.diff.total, pixels: r.diff.pixels ? r.diff.pixels.percent : null })),
      flows: flows.map((f) => ({ name: f.name, changed: f.changed, headline: f.headline })),
    });

    const latest = path.resolve(cfg.__root, cfg.output.dir, 'latest');
    fs.rmSync(latest, { recursive: true, force: true });
    try { fs.symlinkSync(outDir, latest, 'dir'); } catch (e) { /* windows / no perms */ }
    History.writeIndex(cfg);

    const changed = rows.filter((r) => r.diff.total > 0 || r.diff.headline).length;
    const unwalked = flows.filter((f) => f.inconclusive).length;
    ok(`${changed} of ${rows.length + skipped.length} screens changed`
      + (flows.length ? `, ${flows.filter((f) => f.changed).length} of ${flows.length} paths changed` : '')
      + (unwalked ? `, ${unwalked} not compared` : ''));
    // Silence about a path that never ran is how a broken selector gets read
    // as a passing result.
    for (const f of flows.filter((x) => x.inconclusive)) warn(`path "${f.name}" was not compared — ${f.headline}`);
    process.stdout.write(`${htmlFile}\n`);

    if (args.flags.open || cfg.output.openWhenDone) {
      execFile('open', [htmlFile], () => {});
    }
  } finally {
    await cleanUp();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

// ----------------------------------------------------------------- render

// Rebuild the document from a finished run. No browser, no capture — for
// iterating on how the report reads without paying for the comparison again.
async function cmdRender(args) {
  const cfg = Config.require(process.cwd(), overridesFrom(args.flags));
  const base = path.resolve(cfg.__root, cfg.output.dir);
  const dir = args.flags.run ? path.resolve(args.flags.run) : path.join(base, 'latest');
  const run = readJSON(path.join(dir, 'run.json'));
  if (!run.model) die('this run predates `render` — re-run to produce a report that can be re-rendered');

  const bById = new Map(run.captures.before.map((c) => [c.id, c]));
  if (!run.learned) warn('this run predates the repeat pass, so the rebuilt report has no noise filtering');
  const rows = run.captures.after.map((a) => {
    const b = bById.get(a.id);
    const l = (run.learned || {})[a.id] || {};
    const d = diffShot(b, a, cfg, l.thresholds, l.noise ? new Set(l.noise) : null);
    if (run.pixels && run.pixels[a.id]) d.pixels = run.pixels[a.id];
    return { before: b, after: a, diff: d };
  });
  const flows = (run.flowRuns || []).map((f) => diffFlow(
    { name: f.name, description: f.description, steps: f.beforeSteps, failedAt: f.beforeFailed },
    { name: f.name, description: f.description, steps: f.afterSteps, failedAt: f.afterFailed },
  ));

  const model = { ...run.model, shots: rows, flows };
  const browser = await launch(cfg.__root, { browser: cfg.browser });
  try { await encodeAll(browser, Report.imageFiles(model)); }
  finally { await browser.close().catch(() => {}); }
  const htmlFile = Report.write(model, cfg, dir);
  History.writeIndex(cfg);
  ok(`report rebuilt at ${htmlFile}`);
  process.stdout.write(`${htmlFile}\n`);
}

// ------------------------------------------------------------------- runs

function cmdRuns(args) {
  const cfg = Config.require();
  const file = History.writeIndex(cfg);
  if (!file) die('no runs yet — `uireport run` makes the first');
  process.stdout.write(`${file}\n`);
  if (args.flags.open) execFile('open', [file], () => {});
}

// ---------------------------------------------------------------- approve

function cmdApprove(args) {
  const cfg = Config.require();
  const base = path.resolve(cfg.__root, cfg.output.dir);
  const run = args.flags.run ? path.resolve(args.flags.run) : path.join(base, 'latest');
  Baseline.approve(cfg, run);
}

function usage() {
  process.stdout.write(`
uireport ${VERSION} — visual and behavioural change reports

  uireport init [--preset <name>]     write uireport.config.json in this project
  uireport crawl [--write]            discover screens by following links
  uireport record "<name>" [--start /path]
                                      click a path once; it is saved and replayed
  uireport run [options]              capture both versions, compare, write the report
  uireport render [--run <dir>]       rebuild the report from a finished run
  uireport approve [--run <dir>]      make the last run's new version the baseline
  uireport runs [--open]              list every run on one page
  uireport version                    print the version

Options for init
  --preset <name>     a file in presets/ (rails). Detected automatically where it can be.
  --before <ref>      what to compare against    (default: the trunk branch)
  --after <url>       where this version is served
  --force             overwrite an existing config

Options for run
  --before <what>     <git ref> | url:<http://…> | baseline | last
                      last: your previous run's pictures — no second server
  --changed           look at every screen quickly first; compare only the ones that differ
  --no-widths         skip narrowing each screen to find where it breaks
  --after <url>       the version being reviewed        (default: config)
  --screens a,b       only these paths
  --viewports a,b     only these viewport names
  --no-flows          skip recorded paths
  --no-learn          skip the second look that filters restless elements
  --out <dir>         where the report goes
  --open              open it when finished

The report never contains code, files, or anything a customer should not read.
`);
}

async function main() {
  const [, , cmd, ...rest] = process.argv;
  const args = parseArgs(rest);
  try {
    switch (cmd) {
      case 'init': return cmdInit(args);
      case 'crawl': return await cmdCrawl(args);
      case 'record': return await cmdRecord(args);
      case 'run': return await cmdRun(args);
      case 'render': return await cmdRender(args);
      case 'approve': return cmdApprove(args);
      case 'runs': return cmdRuns(args);
      case 'version': case '--version': return process.stdout.write(`${VERSION}\n`);
      default: return usage();
    }
  } catch (e) {
    die(e.stack || e.message);
  }
}

main();
