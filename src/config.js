'use strict';
const fs = require('fs');
const path = require('path');
const { readJSON, repoRoot, die } = require('./util');

const FILE = 'uireport.config.json';

const DEFAULTS = {
  // Which preset to start from: a file in presets/. Everything shaped by a
  // particular framework lives there, so these defaults suit any web app.
  preset: null,

  // Shown on the cover. Never mention branches, files or commits here — the
  // report is read by QA and customers, not by whoever wrote the code.
  title: 'Interface change report',
  subtitle: 'What changed on screen, and what changed in the steps',
  product: '',

  after: { url: 'http://localhost:3000', label: 'New' },
  // "ref" is the one that keeps both sides on the same records: the other
  // version is served from a throwaway checkout against this same database.
  before: { source: 'ref', ref: 'HEAD', url: null, label: 'Current' },

  // How to run a checkout of another commit. Everything project-specific about
  // the "before" side lives here, so the tool itself stays framework-agnostic.
  serve: {
    command: null,        // how to serve the checkout; {port} and {dir} are filled in
    prepare: [],          // one-off commands run in the checkout first
    copy: ['.env'],       // untracked files the checkout needs in order to boot
    link: ['node_modules'],                // symlinked rather than reinstalled
    env: {},
    port: null,           // null picks a free one
    healthPath: null,     // e.g. '/up'
    readyTimeout: 240000,
  },

  auth: {
    enabled: true,
    loginPath: '/login',
    emailSelector: 'input[type="email"], input[name*="email" i]',
    passwordSelector: 'input[type="password"]',
    submitSelector: 'button[type="submit"], input[type="submit"]',
    email: '',
    password: '',
    // Still on this path after submitting means the sign-in did not take.
    successPathNot: '/login',
  },

  viewports: [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'laptop', width: 1280, height: 800 },
    { name: 'tablet', width: 768, height: 1024 },
    { name: 'mobile', width: 390, height: 844 },
  ],
  // Which viewports every screen gets. A screen can override with its own list.
  defaultViewports: ['desktop'],

  crawl: {
    enabled: true,
    start: ['/'],
    maxScreens: 40,
    maxDepth: 2,
    // A crawler that follows every link ends up in destructive endpoints and in
    // one row of every table. Both lists are matched against the path.
    include: [],
    exclude: [
      'sign_out', 'signout', 'logout', 'log_out',
      '\\.pdf$', '\\.csv$', '\\.xlsx$', '\\.zip$',
      '/delete', '/destroy', '/discard', '/archive', '/remove', '/impersonat',
    ],
    // Collapse /orders/4179 and /orders/4180 into one screen.
    collapseIds: true,
  },

  screens: [],
  flows: [],

  // What counts as a dialog when naming the steps of a path. Add the shape your
  // own app uses — a frame element, a portal root, a named wrapper.
  dialogSelectors: ['[role=dialog]', 'dialog[open]', '.modal'],

  // What names a screen in a path. Guessing which heading is the page's own
  // goes wrong quietly, so a configured selector always wins over the
  // heuristic that follows it.
  titleSelectors: [],

  // Regions whose content changes every run (clocks, "2 minutes ago", live
  // counters). Masked before the pixel comparison so they cannot fake a change.
  volatile: [],

  // Anything that must not leave the building inside a shared report.
  redact: {
    enabled: true,
    selectors: [],
    // Applied to captured text, not to the page.
    // An email address is an email address anywhere. Anything shaped like a
    // national identifier or an account number belongs to the project that has
    // them, so it goes in that project's config.
    patterns: [
      { name: 'email', re: '[\\w.+-]+@[\\w-]+\\.[\\w.]+' },
    ],
  },

  // 'chrome' (already on the machine), 'chromium' (downloaded), 'firefox',
  // 'webkit'. Both sides always use the same one.
  browser: 'chrome',

  // Capture the new build a second time and use the difference between those
  // two captures — same code, so the difference is the screen's own restlessness
  // — both to ignore restless elements and to drop findings that do not repeat.
  // Costs one extra pass over the new build.
  noise: { learn: true },

  // Each screen is narrowed through these widths in both versions, and any
  // width where the new one starts to break — sideways scrolling, a control
  // off the edge, controls on top of each other — is reported.
  widths: { enabled: true, list: [1440, 1280, 1024, 900, 768, 640, 480, 390, 320] },

  // Uses axe-core if the project has it installed; silently does nothing if not.
  a11y: { enabled: true },

  // Any screen or state may override these for itself.
  thresholds: {
    antialias: true, // ignore the blur along letter and border edges
    move: 2,       // px before a shift is worth reporting
    resize: 2,
    pixel: 0.1,    // % of pixels that must differ before a shot is "changed"
    contrast: 4.5, // WCAG AA for normal text
  },

  probe: {
    forms: true,      // submit each form empty to compare validation messages
    contrast: true,
    maxElements: 1200,
  },

  output: {
    dir: 'tmp/ui-report',
    html: true,
    openWhenDone: false,
  },
};

function deepMerge(base, over) {
  if (Array.isArray(over)) return over.slice();
  if (over === null || typeof over !== 'object') return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over)) {
    out[k] = (base && typeof base[k] === 'object' && !Array.isArray(base[k]))
      ? deepMerge(base[k], over[k])
      : deepMerge(base ? base[k] : undefined, over[k]);
  }
  return out;
}

function configPath(cwd = process.cwd()) {
  let dir = path.resolve(cwd);
  for (;;) {
    const p = path.join(dir, FILE);
    if (fs.existsSync(p)) return p;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function preset(name) {
  if (!name) return {};
  const file = path.join(__dirname, '..', 'presets', `${String(name).replace(/[^a-z0-9-]/gi, '')}.json`);
  if (!fs.existsSync(file)) die(`there is no "${name}" preset — look in presets/ for the ones there are`);
  return readJSON(file);
}

function load(cwd = process.cwd(), overrides = {}) {
  const p = configPath(cwd);
  const raw = p ? readJSON(p) : {};
  // Defaults, then the preset, then what the project asked for, then the flags:
  // a preset never overrides something somebody wrote by hand.
  const cfg = deepMerge(deepMerge(deepMerge(DEFAULTS, preset(raw.preset)), raw), overrides);
  cfg.__path = p;
  cfg.__root = p ? path.dirname(p) : repoRoot(cwd);
  if (!cfg.auth.email && process.env.UIREPORT_EMAIL) cfg.auth.email = process.env.UIREPORT_EMAIL;
  if (!cfg.auth.password && process.env.UIREPORT_PASSWORD) cfg.auth.password = process.env.UIREPORT_PASSWORD;
  return cfg;
}

function require_(cwd = process.cwd()) {
  const p = configPath(cwd);
  if (!p) die(`no ${FILE} found — run \`uireport init\` in the project root first`);
  return load(cwd);
}

module.exports = { DEFAULTS, FILE, load, require: require_, configPath, deepMerge, preset };
