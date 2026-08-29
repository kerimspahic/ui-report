'use strict';
const { step, info, ok } = require('./util');

const ID_SEG = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

// /orders/4179/lines/229 and /orders/4180/lines/230 are one screen.
function pattern(pathname, collapseIds) {
  if (!collapseIds) return pathname;
  return pathname.split('/').map((s) => (ID_SEG.test(s) ? ':id' : s)).join('/');
}

function titleFor(pathname) {
  const parts = pathname.split('/').filter(Boolean).filter((p) => !ID_SEG.test(p) && p !== ':id');
  if (!parts.length) return 'Home';
  return parts.map((p) => p.replace(/[-_]/g, ' ')).join(' › ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function matches(list, s) {
  return list.some((r) => { try { return new RegExp(r, 'i').test(s); } catch (e) { return s.includes(r); } });
}

async function crawl(context, baseUrl, cfg) {
  const c = cfg.crawl;
  const origin = new URL(baseUrl).origin;
  const queue = c.start.map((p) => ({ path: p, depth: 0 }));
  const seenPattern = new Map();
  const visited = new Set();
  const page = await context.newPage();

  step(`Discovering screens from ${c.start.join(', ')} (depth ${c.maxDepth}, max ${c.maxScreens})`);

  while (queue.length && seenPattern.size < c.maxScreens) {
    const { path: p, depth } = queue.shift();
    if (visited.has(p)) continue;
    visited.add(p);

    let res;
    try {
      res = await page.goto(new URL(p, origin).toString(), { waitUntil: 'domcontentloaded', timeout: 30000 });
    } catch (e) { continue; }
    if (!res || res.status() >= 400) continue;

    const landed = new URL(page.url());
    if (landed.origin !== origin) continue;
    if (landed.pathname.includes(cfg.auth.loginPath)) continue;

    const pat = pattern(landed.pathname, c.collapseIds);
    if (!seenPattern.has(pat)) {
      seenPattern.set(pat, { path: landed.pathname + landed.search, pattern: pat });
    }

    if (depth >= c.maxDepth) continue;

    const hrefs = await page.$$eval('a[href]', (as) => as.map((a) => a.getAttribute('href')).filter(Boolean))
      .catch(() => []);
    for (const h of hrefs) {
      if (/^(mailto:|tel:|javascript:|#)/i.test(h)) continue;
      let u;
      try { u = new URL(h, landed); } catch (e) { continue; }
      if (u.origin !== origin) continue;
      const full = u.pathname + u.search;
      if (visited.has(full)) continue;
      if (c.exclude.length && matches(c.exclude, full)) continue;
      if (c.include.length && !matches(c.include, full)) continue;
      const pt = pattern(u.pathname, c.collapseIds);
      if (seenPattern.has(pt)) continue;
      queue.push({ path: full, depth: depth + 1 });
    }
  }

  await page.close();

  const screens = [...seenPattern.values()].map((s) => ({
    name: titleFor(s.pattern),
    path: s.path,
    source: 'discovered',
  }));
  ok(`discovered ${screens.length} screen${screens.length === 1 ? '' : 's'}`);
  return screens;
}

module.exports = { crawl, pattern, titleFor };
