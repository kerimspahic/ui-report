'use strict';
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { step, ok, info, warn, die, slugify, sleep, waitForUp } = require('./util');

// The "before" side is a second copy of the source at another commit, served
// against the SAME database as the build under review. Two databases holding
// different records make every table row look like a change; one database
// means everything the report shows is the change itself.
//
// The working copy is never touched: the checkout is a detached worktree in a
// temporary directory, and it is destroyed when the run ends.

// Resolved, because git reports worktree paths resolved: on macOS os.tmpdir()
// is /var/… while git prints /private/var/…, and the sweep below compares them.
const BASE = path.join(fs.realpathSync(os.tmpdir()), 'uireport-worktrees');

function git(root, args, { check = true } = {}) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  if (check && r.status !== 0) die(`git ${args.join(' ')} failed:\n${(r.stderr || '').trim()}`);
  return (r.stdout || '').trim();
}

const quietly = (root, args) => spawnSync('git', ['-C', root, ...args], { stdio: 'ignore' });

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const alive = (pgid) => {
  try { process.kill(pgid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

const fill = (s, vars) => String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));

// A run that was killed hard leaves a checkout behind. Anything under our own
// temp directory whose owning process is gone is ours to remove.
function sweepAbandoned(root) {
  let removed = 0;
  for (const block of git(root, ['worktree', 'list', '--porcelain'], { check: false }).split('\n\n')) {
    const m = /^worktree (.+)$/m.exec(block);
    if (!m || !m[1].startsWith(BASE + path.sep)) continue;
    const pid = Number((/-(\d+)$/.exec(path.basename(m[1])) || [])[1]);
    if (pid && pid !== process.pid && alive(pid)) continue;
    quietly(root, ['worktree', 'remove', '--force', m[1]]);
    fs.rmSync(m[1], { recursive: true, force: true });
    removed++;
  }
  quietly(root, ['worktree', 'prune']);
  if (removed) info(`cleared ${removed} checkout${removed === 1 ? '' : 's'} left behind by an earlier run`);
}

// Files a checkout needs to boot that git does not carry: credentials, and
// whatever points the application at its database. Copied from the build under
// review, which is what puts both sides on the same data.
function carryOver(cfg, root, dir) {
  const serve = cfg.serve || {};
  for (const rel of serve.copy || []) {
    const from = path.join(root, rel);
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(from, path.join(dir, rel));
  }
  for (const rel of serve.link || []) {
    const from = path.join(root, rel);
    const to = path.join(dir, rel);
    if (!fs.existsSync(from) || fs.existsSync(to)) continue;
    try { fs.symlinkSync(from, to, 'dir'); } catch (e) { warn(`could not link ${rel}: ${e.message}`); }
  }
}

function runPrepare(cfg, dir, env) {
  const cmds = (cfg.serve || {}).prepare || [];
  for (const cmd of cmds) {
    step(`Preparing the other version: ${cmd}`);
    const r = spawnSync('/bin/sh', ['-c', cmd], { cwd: dir, env, encoding: 'utf8' });
    if (r.status !== 0) {
      const out = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n').slice(-12).join('\n');
      die(`preparation failed: ${cmd}\n${out}`);
    }
  }
}

// Serve `ref` from a throwaway checkout. Returns the same shape as the other
// "before" sources, plus a cleanup that is safe to call more than once.
async function serveRef(cfg, refInput, { logFile } = {}) {
  const root = cfg.__root;
  const serve = cfg.serve || {};
  if (!serve.command) {
    die('before.source is "ref" but serve.command is not set — it is the command that starts the other version, with {port} where its port goes');
  }

  const ref = refInput || 'HEAD';
  const sha = git(root, ['rev-parse', '--verify', `${ref}^{commit}`], { check: false });
  if (!sha) die(`cannot find "${ref}" in this repository`);
  if (sha === git(root, ['rev-parse', 'HEAD'], { check: false })) {
    warn(`"${ref}" is the commit you are already on — the two sides will be identical`);
  }

  sweepAbandoned(root);

  const dir = path.join(BASE, `${slugify(ref)}-${process.pid}`);
  const port = serve.port || await freePort();
  const url = `http://127.0.0.1:${port}`;

  let child = null;
  let cleaned = false;

  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    if (child && child.pid) {
      const pgid = -child.pid;
      step('Stopping the other version');
      try { process.kill(pgid, 'SIGTERM'); } catch (e) { /* already gone */ }
      for (let i = 0; i < 50 && alive(pgid); i++) await sleep(100);
      if (alive(pgid)) { try { process.kill(pgid, 'SIGKILL'); } catch (e) { /* gone */ } }
    }
    quietly(root, ['worktree', 'remove', '--force', dir]);
    fs.rmSync(dir, { recursive: true, force: true });
    quietly(root, ['worktree', 'prune']);
    ok('cleaned up');
  };

  try {
    step(`Checking out the other version into ${dir}`);
    fs.mkdirSync(BASE, { recursive: true });
    // Detached: a branch that is already checked out somewhere cannot be
    // checked out again, and the commit is all this needs.
    git(root, ['worktree', 'add', '--detach', '--quiet', dir, sha]);

    carryOver(cfg, root, dir);

    const env = {
      ...process.env,
      ...(serve.env || {}),
      PORT: String(port),
      UIREPORT: '1',
    };
    runPrepare(cfg, dir, env);

    const command = fill(serve.command, { port, dir });
    step(`Starting the other version on port ${port}`);
    const out = logFile ? fs.openSync(logFile, 'a') : 'ignore';
    child = spawn('/bin/sh', ['-c', command], {
      cwd: dir,
      env,
      detached: true, // own process group, so cleanup can take the children too
      stdio: ['ignore', out, out],
    });
    child.unref();
    child.on('exit', (code) => {
      if (!cleaned && code !== 0) warn(`the other version stopped on its own (exit ${code})${logFile ? ` — see ${logFile}` : ''}`);
    });

    await waitForUp(url, {
      timeout: serve.readyTimeout || 240000,
      path: serve.healthPath,
      label: 'the other version',
      hint: logFile ? `its output is in ${logFile}` : null,
    });
    ok(`the other version is ready on ${url}`);

    return {
      url,
      label: (cfg.before || {}).label || 'Current',
      // Never names a branch or a commit: the report is read by QA and customers.
      how: 'The version currently in use, running against the same records as the version being reviewed.',
      sameData: true,
      cleanup: [cleanup],
    };
  } catch (e) {
    await cleanup();
    throw e;
  }
}

module.exports = { serveRef, sweepAbandoned, BASE };
