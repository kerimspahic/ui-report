'use strict';
const fs = require('fs');
const path = require('path');
const { die, step, info } = require('./util');

// The tool carries its own Playwright, so running a report never depends on
// what the project under test happens to have installed, and never disturbs it.
// The project's own copy is still accepted as a fallback, for a checkout that
// has not had `npm install` run in it yet.
function loadPlaywright(root) {
  const tried = [];
  const candidates = [
    path.join(__dirname, '..', 'node_modules', 'playwright'),
    path.join(root, 'playwright', 'node_modules', 'playwright'),
    path.join(root, 'node_modules', 'playwright'),
    path.join(root, 'playwright', 'node_modules', '@playwright', 'test'),
  ];
  for (const c of candidates) {
    tried.push(c);
    try { if (fs.existsSync(c)) return require(c); } catch (e) { /* next */ }
  }
  try { return require('playwright'); } catch (e) { /* fall through */ }
  die(`playwright not found. Looked in:\n  ${tried.join('\n  ')}\nInstall it in one of those, e.g.  (cd playwright && npm install)`);
}

// The machine drives system Chrome; no browser downloads.
// Playwright exits the process on SIGINT by default, which would cut a run's
// own cleanup short and leave a checkout and a server behind. We handle the
// signals ourselves instead.
const LAUNCH = {
  channel: 'chrome',
  args: ['--force-color-profile=srgb', '--font-render-hinting=none', '--disable-lcd-text'],
  handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
};

// Everything that makes two runs of the same page differ for reasons that have
// nothing to do with the change being reported.
const DETERMINISM_CSS = `
  *, *::before, *::after {
    animation-duration: 0s !important;
    animation-delay: 0s !important;
    transition-duration: 0s !important;
    transition-delay: 0s !important;
    scroll-behavior: auto !important;
    caret-color: transparent !important;
  }
  html { -webkit-font-smoothing: antialiased; }
  ::-webkit-scrollbar { width: 0 !important; height: 0 !important; }
`;

// Compare like with like: Chrome-before against Chrome-after. Two engines on
// the two sides is not a comparison, it is a rendering difference.
async function launch(root, { headless = true, browser = 'chrome' } = {}) {
  const pw = loadPlaywright(root);
  const signals = { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };
  if (browser === 'firefox' || browser === 'webkit') {
    return pw[browser].launch({ headless, ...signals });
  }
  // 'chrome' uses the browser already on the machine; 'chromium' the one
  // Playwright downloads, which is what a machine without Chrome has.
  const { channel, ...rest } = LAUNCH;
  return pw.chromium.launch({ headless, ...rest, ...(browser === 'chrome' ? { channel } : {}) });
}

async function newContext(browser, cfg, viewport, storageState) {
  const ctx = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
    colorScheme: 'light',
    locale: 'en-US',
    timezoneId: 'America/New_York',
    storageState: storageState || undefined,
  });
  await ctx.addInitScript(() => {
    // Freeze the sources of client-side drift. Server-rendered timestamps are
    // handled separately, by masking, since the clock lives on the other side.
    const fixed = new Date('2024-01-15T12:00:00Z').getTime();
    let seed = 42;
    Math.random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const RealDate = Date;
    // eslint-disable-next-line no-global-assign
    Date = class extends RealDate {
      constructor(...a) { return a.length ? new RealDate(...a) : new RealDate(fixed); }
      static now() { return fixed; }
    };
    Date.UTC = RealDate.UTC; Date.parse = RealDate.parse;
  });
  return ctx;
}

async function preparePage(page, { blur = true } = {}) {
  await page.addStyleTag({ content: DETERMINISM_CSS }).catch(() => {});
  if (!blur) return;
  await page.evaluate(() => {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  }).catch(() => {});
}

// Log in once per target and reuse the cookie jar for every shot.
async function signIn(browser, cfg, baseUrl) {
  if (!cfg.auth.enabled) return null;
  if (!cfg.auth.email) die('auth.email is not set (or UIREPORT_EMAIL) — set it in uireport.config.json');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const url = new URL(cfg.auth.loginPath, baseUrl).toString();
  step(`Signing in at ${url}`);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator(cfg.auth.emailSelector).first().fill(cfg.auth.email);
  await page.locator(cfg.auth.passwordSelector).first().fill(cfg.auth.password);
  // A dev server can take a while to answer the first request of a run, so the
  // click must not be the thing that times out — the URL change is.
  await page.locator(cfg.auth.submitSelector).first().click({ noWaitAfter: true, timeout: 30000 });
  await page.waitForURL((u) => !u.pathname.includes(cfg.auth.successPathNot), { timeout: 120000 }).catch(() => {});
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  if (page.url().includes(cfg.auth.successPathNot)) {
    const msg = await page.locator('body').innerText().catch(() => '');
    die(`sign-in failed at ${baseUrl}${/invalid|incorrect/i.test(msg) ? ' — credentials rejected' : ''}`);
  }
  const state = await ctx.storageState();
  await ctx.close();
  info(`signed in as ${cfg.auth.email}`);
  return state;
}

module.exports = { loadPlaywright, launch, newContext, preparePage, signIn, DETERMINISM_CSS };
