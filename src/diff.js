'use strict';
const { lcsDiff, round } = require('./util');
const { diffA11y } = require('./a11y');

// Plain-language names. Nothing in a report ever shows a CSS property, a file
// or a class — the audience is QA and customers.
const STYLE_LABELS = {
  color: 'Text colour', backgroundColor: 'Background',
  fontFamily: 'Typeface', fontSize: 'Text size', fontWeight: 'Text weight', fontStyle: 'Text style',
  lineHeight: 'Line spacing', letterSpacing: 'Letter spacing', textAlign: 'Alignment',
  textTransform: 'Capitalisation', textDecorationLine: 'Underline',
  padding: 'Inner spacing',
  paddingTop: 'Inner spacing, top', paddingRight: 'Inner spacing, right',
  paddingBottom: 'Inner spacing, bottom', paddingLeft: 'Inner spacing, left',
  borderWidth: 'Border thickness',
  borderTopWidth: 'Border thickness, top', borderRightWidth: 'Border thickness, right',
  borderBottomWidth: 'Border thickness, bottom', borderLeftWidth: 'Border thickness, left',
  borderTopColor: 'Border colour', borderTopStyle: 'Border style', borderRadius: 'Corner rounding',
  boxShadow: 'Shadow', opacity: 'Transparency',
};

// Layout mechanics. Their effect on screen is already reported as something
// moving or changing size; "layout mode inline → block" means nothing to the
// people this report is for. Size is likewise reported by the box comparison.
const STYLE_SKIP = new Set([
  'width', 'height', 'minHeight', 'maxWidth',
  'display', 'position', 'zIndex', 'overflowX', 'overflowY',
  'flexDirection', 'justifyContent', 'alignItems', 'gap', 'gridTemplateColumns',
  'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
]);

// What a child takes from its parent unless told otherwise. A colour set on a
// card reaches every line of text inside it, and that is one change, not forty.
const INHERITED = new Set(['color', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle',
  'lineHeight', 'letterSpacing', 'textAlign', 'textTransform']);

const COLOUR_PROPS = new Set(['color', 'backgroundColor', 'borderTopColor']);

// Browsers hand back a colour in whatever space it was written in. One written
// as oklch and its sRGB twin are the same colour on screen, and have to compare
// as such.
function oklchToRgb(L, C, H) {
  const hr = (H * Math.PI) / 180;
  const a = C * Math.cos(hr); const b = C * Math.sin(hr);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
  return lin.map((v) => {
    const c = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, c)) * 255);
  });
}

function rgba(v) {
  let m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(v || '');
  if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
  m = /oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+|none)(?:\s*\/\s*([\d.]+)(%?))?\s*\)/.exec(v || '');
  if (!m) return null;
  const L = m[2] ? +m[1] / 100 : +m[1];
  const [r, g, b] = oklchToRgb(L, +m[3], m[4] === 'none' ? 0 : +m[4]);
  const a = m[5] === undefined ? 1 : (m[6] ? +m[5] / 100 : +m[5]);
  return { r, g, b, a };
}

function hex(v) {
  const c = rgba(v);
  if (!c) return null;
  const h = '#' + [c.r, c.g, c.b].map((n) => Math.round(n).toString(16).padStart(2, '0')).join('');
  return c.a < 1 ? `${h} @ ${Math.round(c.a * 100)}%` : h;
}

// Within a step or two per channel is the same colour, rounded differently.
function sameColour(x, y) {
  const a = rgba(x); const b = rgba(y);
  if (!a || !b) return false;
  return Math.abs(a.r - b.r) <= 2 && Math.abs(a.g - b.g) <= 2 && Math.abs(a.b - b.b) <= 2 && Math.abs(a.a - b.a) < 0.02;
}

function pretty(prop, v) {
  if (v === undefined || v === null || v === '') return '—';
  if (COLOUR_PROPS.has(prop)) return hex(v) || v;
  if (typeof v === 'string' && /^[\d.]+px$/.test(v)) return `${round(parseFloat(v), 1)}px`;
  if (typeof v === 'string' && v.length > 60) return v.slice(0, 60) + '…';
  return String(v);
}

const exact = (s) => (s || '').toLowerCase().replace(/[\s ]+/g, ' ').trim();
const norm = (s) => exact(s).replace(/\d+/g, '#');
// Words only: a title that gained a sort arrow ("Name ↕") is the same title.
const bare = (s) => norm(s).replace(/[^\p{L}\p{N}#]+/gu, ' ').trim();

// A time of day or a relative time is data that changes by the minute. Two
// captures taken a minute apart would otherwise report it as new wording.
const CLOCK = /^\(?\s*(?:\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?(?:\s+[a-z]+)?|\d+\s+(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+ago|just now|yesterday|today)\s*\)?$/i;
const clockish = (e) => CLOCK.test(e.text || '');

const named = (e) => !!ownName(e);

// How many siblings of the same shape make something a list rather than a
// designed element.
const REPEAT_MIN = 3;

// Two things sharing a name are told apart by where they sit. Past this
// distance they are not the same thing in a new place, they are different things.
const DUP_REACH = 240;

// Below this share of named things surviving from one version to the next, a
// screen has been redesigned rather than changed, and element-by-element
// differences stop describing anything a person would recognise.
const REDESIGN_KEPT = 0.5;

// ---------------------------------------------------------------- geometry

// The probe records at most the last twelve steps of an element's place in
// the page, so most paths do not start at the top. An ancestor's path matches
// the start of a descendant's at some offset, not necessarily at zero.
const PATH_CAP = 12;
const segCache = new WeakMap();
const segs = (e) => {
  let s = segCache.get(e);
  if (!s) { s = (e.path || '').split('/'); segCache.set(e, s); }
  return s;
};
function pathAllows(anc, el) {
  const a = segs(anc); const s = segs(el);
  for (let o = 0; o < a.length; o++) {
    if (o > 0 && s.length < PATH_CAP) return false;
    const tail = a.length - o;
    if (tail >= s.length) continue;
    let same = true;
    for (let i = 0; i < tail; i++) if (a[o + i] !== s[i]) { same = false; break; }
    if (same) return true;
  }
  return false;
}

const within = (i, o) => i.x >= o.x - 1 && i.y >= o.y - 1
  && i.x + i.w <= o.x + o.w + 1 && i.y + i.h <= o.y + o.h + 1;

// Sits inside, in the page's structure and on screen. Elements come in document
// order, so an ancestor is always met first.
const contains = (anc, el) => anc !== el && anc.order < el.order && within(el.box, anc.box) && pathAllows(anc, el);

function nearestContainer(el, list) {
  let best = null;
  for (const x of list) if ((!best || x.order > best.order) && contains(x, el)) best = x;
  return best;
}

function iou(p, q) {
  const w = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);
  const h = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
  if (w <= 0 || h <= 0) return 0;
  const i = w * h;
  return i / (p.w * p.h + q.w * q.h - i);
}

const hOverlap = (p, q) => Math.min(p.x + p.w, q.x + q.w) > Math.max(p.x, q.x);
const vOverlap = (p, q) => Math.min(p.y + p.h, q.y + q.h) > Math.max(p.y, q.y);

function union(list) {
  if (!list.length) return null;
  const x = Math.min(...list.map((e) => e.box.x)); const y = Math.min(...list.map((e) => e.box.y));
  const r = Math.max(...list.map((e) => e.box.x + e.box.w)); const b = Math.max(...list.map((e) => e.box.y + e.box.h));
  return { x, y, w: r - x, h: b - y };
}

// -------------------------------------------------------------------- rows

// A table re-sorted by another column puts different records in each row. Pair
// cell by cell and every number reads as reworded. So rows are paired first, by
// what they hold, and cells only within their own row. The probe does not
// record rows, but every cell's place in the page runs through its row.
const ROW_SEG = /^(tr|li):/;
const rowId = (s, i) => s.slice(Math.max(0, i - 3), i + 1).join('/');
const tableOf = (row) => row.slice(0, row.lastIndexOf('/'));

// Which row each element sits in, for one side. A <tr> or <li> says so
// directly. Rows built from <div>s are found the way a reader finds them:
// entries of the same shape repeating, where the outermost step that differs
// between them is the row. Something only counts as rows if each holds a few
// things — a toolbar of three buttons is not a table.
function rowIndex(list) {
  const out = new Map();
  const rest = [];
  for (const e of list) {
    const s = segs(e);
    let i = s.length - 1;
    while (i >= 0 && !ROW_SEG.test(s[i])) i--;
    if (i >= 0) out.set(e, rowId(s, i)); else rest.push(e);
  }
  const byShape = new Map();
  for (const e of rest) { if (!byShape.has(e.shape)) byShape.set(e.shape, []); byShape.get(e.shape).push(e); }
  const found = new Map();
  for (const group of byShape.values()) {
    if (group.length < REPEAT_MIN) continue;
    // The step that varies most is the row: a list has many more rows than the
    // page has sections, and a group of one shape can catch a toolbar too.
    const n = segs(group[0]).length;
    let pos = -1; let most = 1;
    for (let i = 0; i < n; i++) {
      const k = new Set(group.map((e) => segs(e)[i])).size;
      if (k > most) { most = k; pos = i; }
    }
    if (pos < 0) continue;
    for (const e of group) found.set(e, rowId(segs(e), pos));
  }
  const members = new Map();
  for (const [e, r] of found) if (named(e)) members.set(r, (members.get(r) || 0) + 1);
  const tables = new Map();
  for (const [r, c] of members) {
    const t = tableOf(r);
    if (!tables.has(t)) tables.set(t, { rows: 0, items: 0 });
    tables.get(t).rows++; tables.get(t).items += c;
  }
  for (const [e, r] of found) {
    const t = tables.get(tableOf(r));
    if (t && t.rows >= REPEAT_MIN && t.items / t.rows >= 2) out.set(e, r);
  }
  return out;
}
function pairRows(before, after, rowsOfB, rowsOfA) {
  const content = (list, rowsOf) => {
    const m = new Map();
    for (const e of list) {
      const r = rowsOf.get(e);
      if (!r || !named(e)) continue;
      if (!m.has(r)) m.set(r, { row: r, words: [], exact: [], bare: [], y: e.box.y });
      const c = m.get(r);
      c.words.push(norm(ownName(e)));
      c.exact.push(exact(ownName(e)));
      c.bare.push(bare(ownName(e)));
      c.y = Math.min(c.y, e.box.y);
    }
    for (const c of m.values()) { c.key = c.words.join('|'); c.exactKey = c.exact.join('|'); c.set = new Set(c.bare); }
    return [...m.values()];
  };
  const rb = content(before, rowsOfB); const ra = content(after, rowsOfA);
  const pair = new Map(); const taken = new Set();
  // The same contents first, then the closest. Numbers count at first: pager
  // links "2 3 4" that were "1 2 3" are the same pages, not pages renumbered.
  // A row of nothing but numbers is identified by them, or not at all.
  const wordy = (r) => /\p{L}/u.test(r.key);
  for (const keyOf of [(r) => r.exactKey, (r) => (wordy(r) ? r.key : null)]) {
    const byKey = new Map();
    for (const r of ra) { if (!byKey.has(keyOf(r))) byKey.set(keyOf(r), []); byKey.get(keyOf(r)).push(r); }
    for (const r of rb) {
      if (pair.has(r.row) || keyOf(r) === null) continue;
      const c = (byKey.get(keyOf(r)) || []).find((x) => !taken.has(x.row));
      if (c) { pair.set(r.row, c.row); taken.add(c.row); }
    }
  }
  const cand = [];
  for (const b of rb) {
    if (pair.has(b.row) || !wordy(b)) continue;
    for (const a of ra) {
      if (taken.has(a.row) || !wordy(a)) continue;
      let n = 0;
      for (const w of b.set) if (a.set.has(w)) n++;
      const score = n / Math.max(1, Math.min(b.set.size, a.set.size));
      if (score >= 0.5) cand.push({ b: b.row, a: a.row, score });
    }
  }
  cand.sort((x, y) => y.score - x.score);
  for (const c of cand) {
    if (pair.has(c.b) || taken.has(c.a)) continue;
    pair.set(c.b, c.a); taken.add(c.a);
  }
  // A table whose paired rows come in another order was re-sorted.
  const resorted = new Set();
  const yB = new Map(rb.map((r) => [r.row, r.y])); const yA = new Map(ra.map((r) => [r.row, r.y]));
  const byTable = new Map();
  for (const [b, a] of pair) {
    const t = tableOf(a);
    if (!byTable.has(t)) byTable.set(t, []);
    byTable.get(t).push([yB.get(b), yA.get(a)]);
  }
  for (const [t, list] of byTable) {
    list.sort((x, y) => x[0] - y[0]);
    if (list.some((x, i) => i && x[1] < list[i - 1][1])) resorted.add(t);
  }
  return { pair, resorted, rowsB: rb.length, rowsA: ra.length };
}

// ---------------------------------------------------------------- matching

// Whether two pieces of text could be one reworded into the other. A slot that
// said "Phone" and now says "Local time" holds a different field, not a new
// wording; "Unsubscribed · sms" and "SMS unsubscribed" are the same words.
const VALUE = /^[\s\d$€£%.,:/()+\-–·#]+$/;
const words = (s) => new Set(String(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
function related(x, y) {
  if (!x || !y || norm(x) === norm(y)) return true;
  if (VALUE.test(x) && VALUE.test(y)) return true;
  const a = words(x); const b = words(y);
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n / Math.max(1, Math.min(a.size, b.size)) >= 0.5;
}

// Pair elements across the two builds. Identity first — the same name, the
// same words — and structure only where the result sits where it should.
// A pair made on structure alone that lands somewhere else entirely is two
// different things, and reporting it as one produces sentences that are false:
// a phone number "reworded" into a balance.
function matchElements(before, after, fits = () => true, inRow = () => false) {
  const pairs = [];
  const usedB = new Set(); const usedA = new Set();
  const take = (b, a, weak) => { usedB.add(b); usedA.add(a); pairs.push({ before: b, after: a, weak }); };

  const groups = (arr, used, fn) => {
    const m = new Map();
    for (const e of arr) {
      if (used.has(e)) continue;
      const k = fn(e);
      if (!k) continue;
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(e);
    }
    return m;
  };

  // Where an element would be now if it had simply travelled with whatever
  // holds it. A field inside a card that moved up 68px is expected 68px higher.
  const expected = (b) => {
    let best = null;
    for (const p of pairs) {
      if (p.weak) continue;
      if ((!best || p.before.order > best.before.order) && contains(p.before, b)) best = p;
    }
    if (!best) return b.box;
    return { ...b.box, x: b.box.x + best.after.box.x - best.before.box.x, y: b.box.y + best.after.box.y - best.before.box.y };
  };
  // A box named only by its placeholder is the same box with a new hint.
  const said = (e) => (hintOnly(e) ? '' : e.text || e.name);
  const plausible = (b, a) => iou(expected(b), a.box) >= 0.3 && related(said(b), said(a));

  const byIdentity = (fn) => {
    const gb = groups(before, usedB, fn); const ga = groups(after, usedA, fn);
    const several = [];
    for (const [k, as] of ga) {
      const bs = gb.get(k);
      if (!bs) continue;
      if (as.length === 1 && bs.length === 1) { if (fits(bs[0], as[0])) take(bs[0], as[0], false); }
      else several.push([bs, as]);
    }
    // Five "Edit" links are told apart by position, after the unique names
    // have placed the containers they sit in.
    for (const [bs, as] of several) {
      const cand = [];
      for (const b of bs) {
        const e = expected(b);
        for (const a of as) {
          if (!fits(b, a)) continue;
          // Within rows already known to hold the same record, a re-sorted
          // table may have carried it anywhere down the page; the column is
          // what tells two "Active" cells of one row apart.
          if (inRow(b) && inRow(a)) { cand.push({ b, a, d: Math.abs(a.box.x - b.box.x) }); continue; }
          // Reach grows with size: a whole page re-laid out moves further than a button.
          const reach = Math.max(DUP_REACH, Math.max(b.box.w, b.box.h, a.box.w, a.box.h) / 2);
          const dist = Math.hypot(a.box.x - e.x, a.box.y - e.y);
          if (dist <= reach) cand.push({ b, a, d: dist });
        }
      }
      cand.sort((x, y) => x.d - y.d);
      for (const c of cand) {
        if (usedB.has(c.b) || usedA.has(c.a)) continue;
        take(c.b, c.a, false);
      }
    }
  };

  // Numbers as written first. With digits blurred, every number in a row is
  // one name, and the nearest takes it: a price "reworded" into the stock
  // level of a column added beside it.
  byIdentity((e) => (named(e) ? `${e.role}|${exact(ownName(e))}` : null));
  byIdentity((e) => (e.name ? `${e.role}|${norm(e.name)}` : null));
  byIdentity((e) => (e.text ? `${e.role}|${norm(e.text)}` : null));
  // The same words in a different element: a column title that was a span in
  // a header cell and is now the header cell itself.
  byIdentity((e) => (named(e) ? `${e.kind}|${norm(ownName(e))}` : null));
  byIdentity((e) => (named(e) && bare(ownName(e)) ? `${e.role}|${bare(ownName(e))}` : null));
  // A tag name that was text and is now a link to the tag: same words, same
  // record. Only where the rows they sit in are already known to match.
  byIdentity((e) => (named(e) && inRow(e) ? norm(ownName(e)) : null));
  // Words found exactly once on each side are the same thing, whatever it is
  // built from now: a column title that was text and became a sort link.
  const once = (list, used) => {
    const n = new Map();
    for (const e of list) if (!used.has(e) && named(e)) n.set(bare(ownName(e)), (n.get(bare(ownName(e))) || 0) + 1);
    return n;
  };
  const onceB = once(before, usedB); const onceA = once(after, usedA);
  byIdentity((e) => {
    if (!named(e)) return null;
    const k = bare(ownName(e));
    if (!k) return null;
    return onceB.get(k) === 1 && onceA.get(k) === 1 ? `once|${k}` : null;
  });

  // Same place in the page's structure, different content.
  const gb = groups(before, usedB, (e) => e.path); const ga = groups(after, usedA, (e) => e.path);
  for (const [k, as] of ga) {
    const bs = gb.get(k);
    if (!bs) continue;
    for (let n = 0; n < Math.min(as.length, bs.length); n++) {
      if (fits(bs[n], as[n]) && plausible(bs[n], as[n])) take(bs[n], as[n], true);
    }
  }

  // Last resort: same role, in the same spot.
  const bLeft = before.filter((e) => !usedB.has(e));
  for (const a of after) {
    if (usedA.has(a)) continue;
    let best = null; let bestScore = Infinity;
    for (const b of bLeft) {
      if (usedB.has(b) || b.role !== a.role || b.kind !== a.kind || !fits(b, a)) continue;
      const s = Math.hypot(a.box.x - b.box.x, a.box.y - b.box.y) + Math.abs(a.box.w - b.box.w) + Math.abs(a.box.h - b.box.h);
      if (s < bestScore) { bestScore = s; best = b; }
    }
    if (best && plausible(best, a)) take(best, a, true);
  }

  return {
    pairs,
    removed: before.filter((e) => !usedB.has(e)),
    added: after.filter((e) => !usedA.has(e)),
  };
}

// ------------------------------------------------------------------- lists

// A table with twenty rows is one design, not twenty: two copies holding
// different records would otherwise report every row as an addition. But a
// block of labelled fields has the same repeated shape as a list of records,
// and counting it hides every change to the fields inside. The difference
// shows in the words: fields keep their labels from one version to the next,
// records do not.
function findLists(Ball, Aall, inRow = () => false) {
  // Cells of a table whose rows were recognised are compared row by row; only
  // repetition outside rows is a candidate for counting instead.
  const byShape = (list) => {
    const m = new Map();
    for (const e of list) { if (inRow(e)) continue; if (!m.has(e.shape)) m.set(e.shape, []); m.get(e.shape).push(e); }
    return m;
  };
  const gB = byShape(Ball); const gA = byShape(Aall);
  const big = (g) => [...g].filter(([, l]) => l.length >= REPEAT_MIN).map(([s]) => s);
  const words = (l) => new Set(l.map((e) => norm(e.name || e.text)).filter(Boolean));
  const shared = (x, y) => {
    const a = words(x); const b = words(y);
    let n = 0;
    for (const w of a) if (b.has(w)) n++;
    // Against the smaller group: three links that are all still there are the
    // same three links, even if the other side's group also caught four more.
    return n / Math.max(Math.min(x.length, y.length), 1);
  };

  const pairs = [];
  const usedB = new Set();
  for (const s of big(gA)) {
    const a = gA.get(s);
    let bs = gB.has(s) ? s : null;
    if (!bs) {
      // A wrapper change alters the shape without making it a different list.
      bs = big(gB).find((c) => !usedB.has(c) && !gA.has(c)
        && gB.get(c)[0].role === a[0].role && norm(gB.get(c)[0].name) === norm(a[0].name)) || null;
    }
    if (bs) usedB.add(bs);
    pairs.push({ bShape: bs, aShape: s, b: bs ? gB.get(bs) : [], a });
  }
  for (const s of big(gB)) {
    if (usedB.has(s)) continue;
    pairs.push({ bShape: s, aShape: gA.has(s) ? s : null, b: gB.get(s), a: gA.get(s) || [] });
  }

  // Whether a group holds records or controls is read from its words, on each
  // side separately: a group whose entries are named on the other side too —
  // wherever they sit there now — is the same things, restructured, and is
  // compared entry by entry. Only a group of different records is counted.
  const namesB = words(Ball); const namesA = words(Aall);
  const foundIn = (l, names) => l.filter((e) => names.has(norm(e.name || e.text))).length / Math.max(l.length, 1);

  const listB = new Set(); const listA = new Set(); const lists = [];
  for (const p of pairs) {
    const keepB = p.b.length && foundIn(p.b, namesA) < 0.5;
    const keepA = p.a.length && foundIn(p.a, namesB) < 0.5;
    if (keepB) listB.add(p.bShape);
    if (keepA) listA.add(p.aShape);
    if ((keepA || !p.a.length) && (keepB || !p.b.length)) {
      lists.push({ first: p.a[0] || p.b[0], from: p.b.length, to: p.a.length, boxB: union(p.b), boxA: union(p.a) });
    }
  }
  return { listB, listA, lists };
}

// ---------------------------------------------------------------- describing

// A dropdown is named by its label, and the probe reads the label's whole
// text, which includes every option — on the dropdown and on whatever wraps it.
// "Rows per page 10 15 25 50" is "Rows per page".
const cleanNames = new WeakMap();
function stripOptions(list) {
  const tails = [...new Set(list.filter((e) => e.control && e.control.options && e.control.options.length)
    .map((e) => ` ${e.control.options.join(' ')}`))];
  if (!tails.length) return;
  for (const e of list) {
    const n = e.name || e.text || '';
    const t = tails.find((x) => n.endsWith(x) && n.length > x.length);
    if (t) cleanNames.set(e, n.slice(0, -t.length));
  }
}
// An inline SVG is named by its text, which can be its own stylesheet.
const STYLESHEET = /[.#]?[\w-]+\s*\{\s*[a-z-]+\s*:/i;
const ownName = (el) => {
  const n = cleanNames.get(el) || el.name || el.text || '';
  // "·" and "›" are decoration; something is called by words or numbers.
  return STYLESHEET.test(n) || !/[\p{L}\p{N}]/u.test(n) ? '' : n;
};

// An unlabelled text box is named by its placeholder, which is a hint, not a name.
const hintOnly = (e) => !!(e.control && e.control.placeholder && exact(e.name) === exact(e.control.placeholder));

// A sortable column's title is a link inside the header cell.
const isHead = (h) => h.role === 'columnheader' || /(^|\/)th:\d+(\/|$)/.test(h.path);

// The column title over a cell: in the nearest header row above it, the title
// closest across. A sortable title is a link only as wide as its words,
// narrower than the column under it.
function headOver(cell, side, reach = 160) {
  const cx = cell.box.x + cell.box.w / 2;
  const heads = side.filter((h) => isHead(h) && named(h) && h !== cell && h.box.y < cell.box.y
    && Math.abs(h.box.x + h.box.w / 2 - cx) < reach);
  if (!heads.length) return null;
  const rowY = Math.max(...heads.map((h) => h.box.y));
  let head = null; let best = Infinity;
  for (const h of heads) {
    const d = Math.abs(h.box.x + h.box.w / 2 - cx);
    if (h.box.y > rowY - 20 && d < best) { best = d; head = h; }
  }
  return head;
}

function describe(el, label) {
  const raw = label || ownName(el) || `(${el.role})`;
  return {
    // `key` carries the element's name, so it changes whenever the text does —
    // which is exactly the element a noise filter has to be able to name. The
    // dom path is the identity that survives its own content changing.
    key: el.key, path: el.path, role: el.role, kind: el.kind,
    label: raw.length > 90 ? raw.slice(0, 90) + '…' : raw,
    named: named(el) || undefined,
    box: el.box,
    inList: el.isRepresentative || undefined,
  };
}

// A container is named by everything written inside it, which makes a poor
// label. Its heading, where it has one, is what a person would call it.
function containerLabel(el, side) {
  const raw = el.name || el.text || '';
  const h = raw.length > 50 && side.find((x) => x.kind === 'heading' && named(x) && contains(el, x));
  if (h) return `“${(h.name || h.text).slice(0, 60)}” section`;
  // A table's header row reads as its column names run together: "TAG SLUG
  // APPLIES TO". Say what it is.
  const cols = side.filter((x) => x.role === 'columnheader' && named(x) && contains(el, x));
  if (cols.length >= 2) {
    const head = (x) => { const t = ownName(x).trim().toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };
    const shown = cols.slice(0, 4).map(head).join(', ');
    return `Table with columns ${shown}${cols.length > 4 ? ` and ${cols.length - 4} more` : ''}`;
  }
  return null;
}

// The element lists are the finding lists; counts, total and severity are
// derived from them. Anything that edits the lists — the noise filter, the
// second-look confirmation — has to come back through here.
const FINDING_LISTS = ['moved', 'resized', 'restyled', 'textChanged', 'reordered',
  'added', 'removed', 'controlState', 'contrast', 'options', 'repeats', 'fit'];

const cap = (n, m) => Math.min(n, m);

function finalise(out) {
  out.counts = {
    moved: out.moved.length, resized: out.resized.length, restyled: out.restyled.length,
    text: out.textChanged.length, added: out.added.length, removed: out.removed.length,
    controls: out.controlState.length + out.options.length, reordered: out.reordered.length,
    contrast: out.contrast.filter((c) => c.regressed).length, forms: out.forms.length,
    lists: out.repeats.length, resorted: out.resorted || 0,
    fit: out.fit.filter((f) => !f.better).length, reach: out.reach ? 1 : 0,
    barriers: out.a11y ? out.a11y.count : 0,
  };
  out.total = Object.values(out.counts).reduce((a, b) => a + b, 0);
  // Ordered by what a person needs to look at, not by how much the screen
  // moved: a removed button outranks a hundred things nudged by a pixel, and
  // a screen that changed everywhere is not forty times more important than
  // one that lost a control. Bulk categories are capped for that reason.
  const controls = (l) => l.filter((e) => e.kind === 'control').length;
  const rC = controls(out.removed); const aC = controls(out.added);
  out.severity = (out.a11y ? out.a11y.count * 4 : 0)
    + rC * 5 + cap(out.removed.length - rC, 6)
    + aC * 2 + cap(out.added.length - aC, 6) * 0.5
    + out.controlState.length * 4 + out.options.length * 3 + out.forms.length * 4
    + out.counts.fit * 3 + out.counts.contrast * 3 + out.reordered.length * 2
    + cap(out.textChanged.length, 8) * 1.5
    + cap(out.moved.length, 6) * 0.75 + cap(out.resized.length, 6) * 0.5 + cap(out.restyled.length, 6) * 0.5
    + cap(out.repeats.length, 4) * 0.25
    + (out.reach && out.reach.nowScrolls ? 3 : 0)
    + (out.redesigned ? 12 : 0);
  return out;
}

// What a finding is "about", so the same finding can be recognised in a second
// comparison. Two findings of different kinds about one element are different
// findings — a button that both moved and changed colour is two facts.
const fingerprint = (list, f) => `${list}|${f.path || f.key || f.label || ''}|${f.property || f.prop || ''}`;

function fingerprints(diff) {
  const out = new Set();
  if (!diff) return out;
  for (const list of FINDING_LISTS) for (const f of diff[list] || []) out.add(fingerprint(list, f));
  return out;
}

// Everything the two runs of one build disagreed about is noise, whatever it
// looks like. Elements are identified the way the probe identifies them.
function noisyKeys(diff) {
  const out = new Set();
  if (!diff) return out;
  for (const list of FINDING_LISTS) for (const f of diff[list] || []) if (f.path) out.add(f.path);
  return out;
}

// A finding that did not show up the second time did not happen. Keeps the
// report to changes that reproduce.
function confirmAgainst(diff, secondLook) {
  if (!diff || !secondLook) return diff;
  const seen = fingerprints(secondLook);
  let dropped = 0;
  for (const list of FINDING_LISTS) {
    if (!Array.isArray(diff[list])) continue;
    const kept = diff[list].filter((f) => seen.has(fingerprint(list, f)));
    dropped += diff[list].length - kept.length;
    diff[list] = kept;
  }
  diff.unconfirmed = dropped;
  return finalise(diff);
}

// ------------------------------------------------------------------ styles

function styleChanges(b, a) {
  const bs = b.styles || {}; const as = a.styles || {};
  const props = [];
  const px = (v) => parseFloat(v) || 0;
  const bordered = px(bs.borderTopWidth) > 0 || px(as.borderTopWidth) > 0;
  for (const p of Object.keys(as)) {
    if (STYLE_SKIP.has(p)) continue;
    const bv = bs[p]; const av = as[p];
    if (bv === av) continue;
    if (/px$/.test(bv || '') && /px$/.test(av || '') && Math.abs(px(av) - px(bv)) < 0.5) continue;
    if (COLOUR_PROPS.has(p) && sameColour(bv, av)) continue;
    // A border nobody can see has no colour worth reporting.
    if ((p === 'borderTopColor' || p === 'borderTopStyle') && !bordered) continue;
    props.push({ prop: p, label: STYLE_LABELS[p] || p, from: pretty(p, bv), to: pretty(p, av),
      colour: COLOUR_PROPS.has(p) ? { from: hex(bv), to: hex(av) } : null });
  }
  // Line spacing that kept its proportion to the text size is the text size
  // changing, said twice.
  const fs = props.find((x) => x.prop === 'fontSize');
  if (fs) {
    const ratio = (s) => (px(s.lineHeight) && px(s.fontSize) ? px(s.lineHeight) / px(s.fontSize) : null);
    const rb = ratio(bs); const ra = ratio(as);
    if (rb && ra && Math.abs(rb - ra) < 0.04) {
      const i = props.findIndex((x) => x.prop === 'lineHeight');
      if (i > -1) props.splice(i, 1);
    }
  }
  // Four sides changed alike are one change.
  for (const [whole, sides] of [['padding', ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft']],
    ['borderWidth', ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth']]]) {
    const hit = sides.map((s) => props.find((x) => x.prop === s));
    if (hit.every(Boolean) && hit.every((h) => h.from === hit[0].from && h.to === hit[0].to)) {
      for (const h of hit) props.splice(props.indexOf(h), 1);
      props.push({ prop: whole, label: STYLE_LABELS[whole], from: hit[0].from, to: hit[0].to, colour: null });
    }
  }
  return props;
}

// ------------------------------------------------------------------ screens

function diffShot(beforeShot, afterShot, cfg, thresholds, noise) {
  const t = thresholds || cfg.thresholds;
  const out = {
    id: afterShot.id || beforeShot.id,
    screen: (afterShot || beforeShot).screen,
    state: (afterShot || beforeShot).state,
    viewport: (afterShot || beforeShot).viewport,
    moved: [], resized: [], restyled: [], textChanged: [], reordered: [],
    added: [], removed: [], controlState: [], contrast: [], options: [], repeats: [], fit: [],
    shifted: null, redesigned: false,
    reach: null,
    availability: null, forms: [], counts: {},
  };

  const bOk = beforeShot && beforeShot.ok && beforeShot.probe && beforeShot.probe.elements;
  const aOk = afterShot && afterShot.ok && afterShot.probe && afterShot.probe.elements;

  if (!bOk || !aOk) {
    out.availability = {
      before: bOk ? 'loaded' : (beforeShot ? (beforeShot.error || 'did not load') : 'not captured'),
      after: aOk ? 'loaded' : (afterShot ? (afterShot.error || 'did not load') : 'not captured'),
    };
    if (bOk !== aOk) {
      const failed = aOk ? beforeShot : afterShot;
      const errored = failed && /^the server answered/.test(failed.error || '');
      out.headline = aOk
        ? (errored ? 'This screen used to fail, and now works.' : 'This screen did not load before, and now does.')
        : (errored ? 'This screen now fails to open — the server answers with an error where it used to return the page.'
                   : 'This screen loaded before, and now does not.');
      out.errored = !aOk && errored;
      out.severity = 100;
    } else {
      // Neither side opened. Worth saying so plainly rather than showing a
      // picture comparison of two error pages.
      out.headline = 'This screen could not be opened in either version, so there is nothing to compare.';
      out.unreadable = true;
      out.severity = 1;
    }
    return out;
  }

  // Elements that differed between two runs of the *same* build cannot be
  // evidence of a change between two different ones.
  const keep = (e) => !e.volatile && !clockish(e) && !(noise && noise.has(e.path));
  const Ball = beforeShot.probe.elements.filter(keep);
  const Aall = afterShot.probe.elements.filter(keep);
  stripOptions(Ball);
  stripOptions(Aall);

  // Lists are compared once, as a representative row plus a count.
  const rowsOfB = rowIndex(Ball); const rowsOfA = rowIndex(Aall);
  const { listB, listA, lists } = findLists(Ball, Aall, (e) => rowsOfB.has(e) || rowsOfA.has(e));
  // A list on one side only is new or gone content, and is reported as such by
  // its first row; "0 rows → 166 rows" says less than "a new table".
  for (const l of lists) {
    if (l.from && l.to && l.from !== l.to && named(l.first)) out.repeats.push({ ...describe(l.first), from: l.from, to: l.to });
  }
  const collapse = (list, shapes) => {
    const single = []; const reps = new Map();
    for (const e of list) {
      if (!shapes.has(e.shape)) single.push(e);
      else if (!reps.has(e.shape)) reps.set(e.shape, { ...e, isRepresentative: true });
    }
    return [...single, ...reps.values()].sort((x, y) => x.order - y.order);
  };
  const B = collapse(Ball, listB);
  const A = collapse(Aall, listA);

  const rows = pairRows(B, A, rowsOfB, rowsOfA);
  // Which column a cell is in, by its title. A column added or dropped puts
  // every cell after it somewhere else across, so position alone pairs a price
  // with whatever column now sits where prices used to be.
  const columnOf = (side, rowsOf) => {
    const m = new Map();
    for (const e of side) {
      if (!rowsOf.has(e) || isHead(e)) continue;
      const h = headOver(e, side);
      if (h) m.set(e, bare(ownName(h)));
    }
    return { of: m, titles: new Set(m.values()) };
  };
  const colB = columnOf(Ball, rowsOfB); const colA = columnOf(Aall, rowsOfA);
  // Inside a table, a cell pairs only with a cell of the row holding the same
  // record, under the same column. A title found on one side only may be the
  // same column renamed. Outside tables, anything goes.
  const fits = (b, a) => {
    const rb = rowsOfB.get(b); const ra = rowsOfA.get(a);
    if (!rb || !ra) return true;
    if (rows.pair.get(rb) !== ra) return false;
    const cb = colB.of.get(b); const ca = colA.of.get(a);
    return !cb || !ca || cb === ca || (!colA.titles.has(cb) && !colB.titles.has(ca));
  };
  const { pairs, added, removed } = matchElements(B, A, fits, (e) => rowsOfB.has(e) || rowsOfA.has(e));
  out.resorted = rows.resorted.size || 0;

  const candidatesMoved = [];
  const resizedPairs = [];
  const restyledPairs = [];
  // Words that became a link or a button: a column title made sortable. A
  // header cell measured against the button inside it moved and shrank only
  // on paper.
  const madeClickable = [];
  for (const p of pairs) {
    const { before: b, after: a } = p;
    const w = bare(ownName(b));
    if (b.kind !== 'control' && a.kind === 'control' && w && w === bare(ownName(a))) { madeClickable.push(a); continue; }
    const d = describe(a, containerLabel(a, Aall));

    const dx = a.box.x - b.box.x;
    const dy = a.box.y - b.box.y;
    if (Math.abs(dx) >= t.move || Math.abs(dy) >= t.move) candidatesMoved.push({ p, d, dx, dy });

    const dw = a.box.w - b.box.w;
    const dh = a.box.h - b.box.h;
    if (Math.abs(dw) >= t.resize || Math.abs(dh) >= t.resize) {
      resizedPairs.push({ p, d, dw, dh });
    }

    const props = styleChanges(b, a);
    if (props.length) { restyledPairs.push({ el: a, props, d }); }

    // The first row of a list carries whatever record happens to be first, so
    // its wording is data. Its size and styling are still design.
    // Words that moved into or out of a child element read the same on screen.
    const rehoused = !(b.text && a.text) && bare(b.name) === bare(a.name);
    // "Options Source" → "Options source" under a style that shows both in
    // capitals reads the same on screen.
    const tt = (e) => (e.styles && e.styles.textTransform) || 'none';
    const sameShown = tt(b) !== 'none' && tt(b) === tt(a) && (b.text || '').toLowerCase() === (a.text || '').toLowerCase();
    if (!a.isRepresentative && !rehoused && !sameShown && (b.text || '') !== (a.text || '') && (b.text || a.text)) {
      out.textChanged.push({ ...d, from: b.text || '—', to: a.text || '—' });
    }

    if (b.control && a.control) {
      // The grey hint in an empty box is wording a person reads.
      const hb = b.control.placeholder || ''; const ha = a.control.placeholder || '';
      if (exact(hb) !== exact(ha)) out.textChanged.push({ ...d, from: hb || '—', to: ha || '—' });
      for (const k of ['disabled', 'required', 'readOnly', 'checked']) {
        // "Checked" exists only for things that can be ticked; an input turned
        // into a button goes from false to nothing, which is not a change.
        if (typeof b.control[k] !== 'boolean' || typeof a.control[k] !== 'boolean') continue;
        if (b.control[k] !== a.control[k]) {
          out.controlState.push({ ...d, property: k, from: b.control[k], to: a.control[k] });
        }
      }
      if (b.control.href !== a.control.href && (b.control.href || a.control.href)) {
        out.controlState.push({ ...d, property: 'destination', from: b.control.href || '—', to: a.control.href || '—' });
      }
      const bo = (b.control.options || []).join('|');
      const ao = (a.control.options || []).join('|');
      if (bo !== ao) {
        out.options.push({
          ...d,
          added: (a.control.options || []).filter((o) => !(b.control.options || []).includes(o)),
          removed: (b.control.options || []).filter((o) => !(a.control.options || []).includes(o)),
        });
      }
    }

    // Text that used to fit and no longer does, or the reverse. Reported in the
    // words a person would use, not in scroll widths.
    // Lines from the height inside the padding: a header cell with generous
    // padding is one line tall, not two.
    const linesOf = (e) => {
      const st = e.styles || {}; const lh = parseFloat(st.lineHeight);
      if (!e.fit || !e.fit.lines || !lh) return e.fit && e.fit.lines;
      const inner = e.box.h - (parseFloat(st.paddingTop) || 0) - (parseFloat(st.paddingBottom) || 0)
        - (parseFloat(st.borderTopWidth) || 0) - (parseFloat(st.borderBottomWidth) || 0);
      // Rounded down: a button of fixed height taller than its words is one line.
      return Math.max(1, Math.floor((inner + 2) / lh));
    };
    const bf = b.fit ? { ...b.fit, lines: linesOf(b) } : {}; const af = a.fit ? { ...a.fit, lines: linesOf(a) } : {};
    if (!a.isRepresentative) {
      const says = [];
      if (!bf.clipped && af.clipped) says.push(af.overflowY > af.overflowX ? 'is cut off at the bottom' : 'no longer fits across');
      else if (bf.clipped && !af.clipped) says.push('now fits, where it used to be cut off');
      if (!bf.ellipsis && af.ellipsis) says.push('is shortened with an ellipsis');
      else if (bf.ellipsis && !af.ellipsis) says.push('is no longer shortened');
      // A paragraph re-wrapping is a paragraph in a different width. A button
      // or a heading breaking onto a second line is something a person notices.
      const short = (a.text || '').length <= 40 || a.kind === 'control' || a.kind === 'heading';
      if (short && bf.lines && af.lines && bf.lines !== af.lines) {
        says.push(`wraps onto ${af.lines} line${af.lines === 1 ? '' : 's'} instead of ${bf.lines}`);
      }
      if (says.length) {
        const fewer = af.lines && bf.lines && af.lines < bf.lines;
        const better = says.every((x) => /^now fits|^is no longer/.test(x) || (fewer && /^wraps/.test(x)));
        out.fit.push({ ...d, says, from: bf, to: af, better: better || undefined });
      }
    }

    if (b.contrast !== undefined && a.contrast !== undefined && Math.abs(a.contrast - b.contrast) > 0.05) {
      out.contrast.push({
        ...d, from: b.contrast, to: a.contrast,
        passesBefore: b.contrast >= t.contrast, passesAfter: a.contrast >= t.contrast,
        regressed: b.contrast >= t.contrast && a.contrast < t.contrast,
      });
    }
  }

  // --- movement
  // Something that moved with whatever holds it did not move; its container
  // did. And something pushed down because the thing above it grew did not
  // move either — the thing above changed, and that is the finding.
  const pairByAfter = new Map(pairs.map((p) => [p.after, p]));
  const pairedAfter = pairs.map((p) => p.after);
  const causesB = [...resizedPairs.map((r) => r.p.before.box), ...removed.map((e) => e.box),
    ...lists.filter((l) => l.from !== l.to && l.boxB).map((l) => l.boxB)];
  const causesA = [...added.map((e) => e.box),
    ...lists.filter((l) => l.from !== l.to && l.boxA).map((l) => l.boxA)];
  const pushed = (b, a, dx, dy) => {
    if (Math.abs(dx) < t.move) {
      return causesB.some((c) => c.y + c.h <= b.y + 2 && hOverlap(c, b))
        || causesA.some((c) => c.y + c.h <= a.y + 2 && hOverlap(c, a));
    }
    if (Math.abs(dy) < t.move) {
      return causesB.some((c) => c.x + c.w <= b.x + 2 && vOverlap(c, b))
        || causesA.some((c) => c.x + c.w <= a.x + 2 && vOverlap(c, a));
    }
    return false;
  };
  const shifted = { count: 0, up: 0, down: 0, left: 0, right: 0 };
  const along = new Set();
  const holderOf = (p) => {
    const h = nearestContainer(p.after, pairedAfter);
    return h ? pairByAfter.get(h) : null;
  };
  const widthChange = (p) => p.after.box.w - p.before.box.w;
  // A cell that moved with the rest of its row moved because the row did —
  // the table was re-laid out, or something above it grew.
  const rowShift = new Map();
  for (const { p, dx, dy } of candidatesMoved) {
    const r = rowsOfA.get(p.after);
    if (!r) continue;
    if (!rowShift.has(r)) rowShift.set(r, []);
    rowShift.get(r).push([dx, dy]);
  }
  const median = (xs) => { const v = [...xs].sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };
  for (const [r, list] of rowShift) rowShift.set(r, [median(list.map((x) => x[0])), median(list.map((x) => x[1]))]);
  const withRow = (p, dx, dy) => {
    const r = rowsOfA.get(p.after); const sh = r && rowShift.get(r);
    return sh && Math.abs(dx - sh[0]) < t.move && Math.abs(dy - sh[1]) < t.move;
  };
  // In a re-sorted table every record changed place; that is one finding,
  // not one per cell.
  const sortedAway = (p) => { const r = rowsOfA.get(p.after); return r && rows.resorted.has(tableOf(r)); };
  for (const { p, d, dx, dy } of candidatesMoved) {
    if (sortedAway(p) || withRow(p, dx, dy)) { shifted.count++; continue; }
    const hp = holderOf(p);
    if (hp) {
      const rx = dx - (hp.after.box.x - hp.before.box.x);
      const ry = dy - (hp.after.box.y - hp.before.box.y);
      if (Math.abs(rx) < t.move && Math.abs(ry) < t.move) continue;
      // Text re-flowing in a container that changed width moves and changes
      // size because the container did.
      if (Math.abs(widthChange(hp)) >= t.resize && Math.abs(widthChange(p)) >= t.resize) { along.add(p); continue; }
    }
    if (pushed(p.before.box, p.after.box, dx, dy)) {
      shifted.count++;
      if (dy < 0) shifted.up++; else if (dy > 0) shifted.down++;
      if (dx < 0) shifted.left++; else if (dx > 0) shifted.right++;
      continue;
    }
    out.moved.push({ ...d, from: p.before.box, to: p.after.box, dx, dy, distance: round(Math.hypot(dx, dy), 1) });
  }
  for (const { p, d, dw, dh } of resizedPairs) {
    const hp = holderOf(p);
    const hdw = hp ? widthChange(hp) : 0;
    if (along.has(p) || (Math.abs(hdw) >= t.resize && Math.sign(dw) === Math.sign(hdw))) { along.add(p); continue; }
    out.resized.push({ ...d, from: p.before.box, to: p.after.box, dw, dh });
  }
  shifted.along = along.size;
  if (shifted.count || shifted.along) out.shifted = shifted;

  // --- appearance
  // A child inheriting its parent's new colour is the parent's change.
  const restyledEls = restyledPairs.map((r) => r.el);
  const byEl = new Map(restyledPairs.map((r) => [r.el, r]));
  for (const r of restyledPairs) {
    const holder = nearestContainer(r.el, restyledEls);
    if (holder) {
      const hp = byEl.get(holder).props;
      const inherited = r.props.every((x) => INHERITED.has(x.prop)
        && hp.some((y) => y.prop === x.prop && y.from === x.from && y.to === x.to));
      if (inherited) continue;
    }
    if (r.d.named) out.restyled.push({ ...r.d, props: r.props });
  }

  out.resized = out.resized.filter((e) => e.named).sort((x, y) => (Math.abs(y.dw) + Math.abs(y.dh)) - (Math.abs(x.dw) + Math.abs(x.dh)));

  // Things that travelled the same distance in the same direction travelled
  // together — a letter re-centred, a column nudged. One line, not twelve.
  const travelled = new Map();
  for (const e of out.moved.filter((x) => x.named)) {
    const k = `${e.dx}|${e.dy}`;
    if (!travelled.has(k)) travelled.set(k, []);
    travelled.get(k).push(e);
  }
  out.moved = [...travelled.values()]
    .map((g) => (g.length >= REPEAT_MIN ? { ...g[0], together: g.length - 1 } : g))
    .flat()
    .sort((x, y) => y.distance - x.distance);

  // Reading order, restricted to named controls that appear exactly once on
  // each side. Two unlabelled buttons are indistinguishable, and pretending
  // otherwise reports a reorder on every screen that has a few of them.
  const ctlKey = (e) => `${e.role}|${norm(e.name)}`;
  const uniq = (list) => {
    const n = new Map();
    const ctl = list.filter((e) => e.kind === 'control' && e.name);
    for (const e of ctl) n.set(ctlKey(e), (n.get(ctlKey(e)) || 0) + 1);
    return { ctl, only: new Set([...n].filter(([, c]) => c === 1).map(([k]) => k)) };
  };
  const bU = uniq(B); const aU = uniq(A);
  const sharedCtl = [...aU.only].filter((k) => bU.only.has(k));
  const bOrder = bU.ctl.filter((e) => sharedCtl.includes(ctlKey(e)));
  const aOrder = aU.ctl.filter((e) => sharedCtl.includes(ctlKey(e)));
  const bPos = new Map(bOrder.map((e, i) => [ctlKey(e), i]));
  aOrder.forEach((e, i) => {
    // Links in a re-sorted table come in the new order of their rows; that is
    // the sort, said once, not a keyboard change.
    const r = rowsOfA.get(e);
    if (r && rows.resorted.has(tableOf(r))) return;
    const was = bPos.get(ctlKey(e));
    if (was !== undefined && was !== i) {
      out.reordered.push({ ...describe(e), fromIndex: was + 1, toIndex: i + 1 });
    }
  });

  // Text running over other text. Each piece can fit its own box and still
  // spill across the next column — a long tag name over the cell beside it —
  // which no measurement of a single element shows. Compared with the old
  // version by the words involved, so overlaps it already had are not news.
  const overlaps = (list) => {
    // One line of words spilling sideways into the next. Buttons and links are
    // left out — a sticky footer sits over the page by design — and so is
    // anything taller than a line, which is how text hidden inside a collapsed
    // panel still takes up space.
    const texts = list.filter((e) => e.text && named(e) && e.kind === 'text' && e.box.w > 0 && e.box.h > 0 && e.box.h <= 40);
    const found = new Map();
    for (let i = 0; i < texts.length; i++) {
      const x = texts[i];
      for (let j = i + 1; j < texts.length; j++) {
        const y = texts[j];
        const w = Math.min(x.box.x + x.box.w, y.box.x + y.box.w) - Math.max(x.box.x, y.box.x);
        const h = Math.min(x.box.y + x.box.h, y.box.y + y.box.h) - Math.max(x.box.y, y.box.y);
        if (w < 4 || h < 0.5 * Math.min(x.box.h, y.box.h)) continue;
        if (contains(x, y) || contains(y, x) || within(x.box, y.box) || within(y.box, x.box)) continue;
        if (w * h < 0.15 * Math.min(x.box.w * x.box.h, y.box.w * y.box.h)) continue;
        const k = [norm(ownName(x)), norm(ownName(y))].sort().join('|');
        if (!found.has(k)) found.set(k, [x, y]);
      }
    }
    return found;
  };
  const overB = overlaps(Ball);
  const spills = [];
  for (const [k, [x, y]] of overlaps(Aall)) {
    if (overB.has(k)) continue;
    spills.push({ ...describe(x), says: [`runs into “${ownName(y).slice(0, 40)}”`], overlap: true });
  }
  // Text over text is the most visible of the fitting problems; it goes first.
  out.fit.unshift(...spills);

  // Accessibility, differentially: what this change introduced, not the
  // backlog it inherited.
  out.a11y = diffA11y(beforeShot.a11y, afterShot.a11y);

  // --- arrivals and departures
  // A new section is one new thing, however many lines of text are in it.
  // A wrapper rebuilt around things that were already there — a header row
  // that became a <thead>, a search box redrawn — is not new content.
  const pairedSide = new Set([...pairs.map((p) => p.after), ...pairs.map((p) => p.before)]);
  // Judged by the words and controls inside, not the wrappers between them: a
  // rebuilt header row holds rebuilt header cells, new themselves.
  const rebuilt = (e, side) => {
    const share = (l) => l.filter((x) => pairedSide.has(x)).length / l.length >= 0.6;
    const inner = side.filter((x) => x !== e && named(x) && contains(e, x));
    // A table whose column titles were all there before is not a new table,
    // whatever was added to its header.
    const titles = inner.filter((x) => isHead(x) || x.kind === 'heading');
    if (titles.length && share(titles)) return true;
    const content = inner.filter((x) => x.kind !== 'box');
    return content.length > 0 && share(content);
  };
  // A link or a button new inside something that already said the same words
  // is those words made clickable too.
  const nowClickable = (list) => list.filter((e) => {
    const h = e.kind === 'control' && nearestContainer(e, pairedAfter);
    const w = bare(ownName(e));
    const same = h && w && bare(ownName(h)) === w && bare(ownName(pairByAfter.get(h).before)) === w;
    if (same) madeClickable.push(e);
    return !same;
  });
  // One finding for the lot, not each title as new content.
  const clickable = () => {
    if (!madeClickable.length) return [];
    const t = [...new Set(madeClickable.map((e) => `“${short(ownName(e).replace(/[^\p{L}\p{N}]+$/u, ''))}”`))];
    const shown = t.length > 2 ? `${t.slice(0, 2).join(', ')} and ${t.length - 2} more` : t.join(' and ');
    const what = madeClickable[0].role === 'button' ? 'button' : 'link';
    return [{ ...describe(madeClickable[0], `${shown}, now ${t.length > 1 ? `${what}s` : `a ${what}`}`), inside: 0 }];
  };
  const fold = (list, side) => {
    const top = [];
    const inside = new Map();
    // A container covering most of the screen is the screen, not a section of
    // it: folding a rebuilt dialog into one "new" entry hides the new Delete
    // button inside it.
    const span = union(side.filter((e) => e.box.w > 0 && e.box.h > 0));
    const screenArea = span ? span.w * span.h : Infinity;
    const canHold = (x) => x.box.w * x.box.h < 0.4 * screenArea;
    for (const e of [...list].sort((x, y) => x.order - y.order).filter((x) => !rebuilt(x, side))) {
      const holder = top.find((x) => canHold(x) && contains(x, e));
      if (holder) inside.set(holder, (inside.get(holder) || 0) + 1);
      else top.push(e);
    }
    // Something with nothing to call it by — an icon, an empty wrapper — is
    // in the picture, and a "(link)" in a sentence tells nobody anything.
    // A small unheaded group — a footer of three buttons — is its buttons.
    const opened = [];
    for (const e of top) {
      const n = inside.get(e) || 0;
      if (n && n <= 4 && !containerLabel(e, side)) {
        opened.push(...list.filter((x) => x !== e && contains(e, x) && named(x) && x.kind === 'control'));
        inside.delete(e);
        if (!opened.length || e.kind === 'box') continue;
      }
      opened.push(e);
    }
    top.length = 0; top.push(...new Set(opened));
    return top
      .filter((e) => canHold(e) || e.kind !== 'box')
      .filter((e) => named(e) && (e.kind !== 'box' || inside.get(e)))
      .map((e) => ({ ...describe(e, containerLabel(e, side)), inside: inside.get(e) || 0 }));
  };
  // Cells of a table say little one by one. A row present on one side only is
  // a record more or fewer, counted per table. A cell new (or gone) in most
  // rows at the same place across is a column, named by its heading.
  const pairedA = new Set(rows.pair.values()); const pairedB = new Set(rows.pair.keys());
  const byCells = (list, rowsOf, paired, side) => {
    const loose = []; const extra = new Map(); const columns = new Map();
    // A row count means something only for a table on both sides; a table
    // with no row in common was rebuilt or is new, and is reported as content.
    const shared = new Set([...paired].map(tableOf));
    for (const e of list) {
      const r = rowsOf.get(e);
      if (!r || !shared.has(tableOf(r))) { loose.push(e); continue; }
      const t = tableOf(r);
      if (!paired.has(r)) {
        if (!extra.has(t)) extra.set(t, { rows: new Set(), first: null });
        const x = extra.get(t); x.rows.add(r); if (!x.first && named(e)) x.first = e;
        continue;
      }
      const k = `${t}|${Math.round((e.box.x + e.box.w / 2) / 24)}`;
      if (!columns.has(k)) columns.set(k, []);
      columns.get(k).push(e);
    }
    const cols = [];
    for (const cells of columns.values()) {
      const rowsHit = new Set(cells.map((e) => rowsOf.get(e))).size;
      if (rowsHit < REPEAT_MIN) { loose.push(...cells); continue; }
      const head = headOver(cells[0], side);
      const title = head ? ownName(head).trim().toLowerCase().replace(/^./, (c) => c.toUpperCase()) : null;
      const first = cells.find(named);
      if (!first) continue;
      // Links whose words were already there: the entries became links.
      const wrapped = first.kind === 'control' && cells.filter((e) => linked.has(`${rowsOf.get(e)}|${norm(ownName(e))}`)).length >= cells.length / 2;
      const label = wrapped
        ? `${title ? `“${title}”` : 'A column’s'} entries, now links`
        : (title ? `“${title}” column` : `A column of “${short(ownName(first))}”…`);
      cols.push({ ...describe(first, label), inside: rowsHit, column: true, title, sample: ownName(first), wrapped });
    }
    return { loose, extra, cols };
  };
  const short = (t) => (t.length > 30 ? `${t.slice(0, 30)}…` : t);
  const linked = new Set(pairs.map((p) => `${rowsOfA.get(p.after)}|${norm(ownName(p.after))}`));
  const cellsA = byCells(added, rowsOfA, pairedA, Aall);
  const cellsB = byCells(removed, rowsOfB, pairedB, Ball);
  // A column whose title is on both sides was there all along. If its entries
  // read differently, that is a wording change; if they read the same, the
  // cells were only rebuilt.
  // A list built from <div>s has no header cells, only its titles as text.
  const titles = (side) => new Set(side.filter((h) => named(h) && h.kind !== 'box').map((h) => norm(ownName(h))));
  const titlesB = titles(Ball); const titlesA = titles(Aall);
  const colsB = [...cellsB.cols]; const colsA = [];
  const centre = (x) => x.box.x + x.box.w / 2;
  for (const c of cellsA.cols) {
    if (c.wrapped || !c.title || !titlesB.has(norm(c.title))) { colsA.push(c); continue; }
    // The old column under the same title, or failing a title, in the same
    // place across.
    const r = colsB.find((x) => x.title && norm(x.title) === norm(c.title))
      || colsB.find((x) => !x.title && Math.abs(centre(x) - centre(c)) < 60);
    if (!r) continue;
    colsB.splice(colsB.indexOf(r), 1);
    // "11/09/2026 05:37 AM" that became "11/09/2026" over "05:37 AM" was split
    // across two lines, not shortened: the rest is still on screen.
    const split = (long, part, names) => {
      const L = norm(long); const P = norm(part);
      return L.startsWith(P) && names.has(L.slice(P.length).trim());
    };
    // Unfiltered: a time of day is left out of the comparison but is still on screen.
    const namesNow = new Set(afterShot.probe.elements.filter(named).map((e) => norm(ownName(e))));
    if (norm(r.sample) !== norm(c.sample) && !split(r.sample, c.sample, namesNow)) {
      out.textChanged.push({ ...c, label: `“${c.title}” column`, from: r.sample, to: c.sample });
    }
  }
  // An untitled old column beside one that stayed is part of it: two pills
  // ("Email", "Phone") that became one line of text ("Email · Phone").
  const stayed = cellsA.cols.filter((c) => !colsA.includes(c)).map(centre);
  const goneB = colsB.filter((c) => (c.title ? !titlesA.has(norm(c.title)) : !stayed.some((x) => Math.abs(x - centre(c)) < 150)));
  // A column's own title is part of the column finding.
  const titled = (cols) => new Set(cols.filter((c) => c.title).map((c) => norm(c.title)));
  const tA = titled(colsA); const tB = titled(goneB);
  out.added = [...colsA, ...fold(nowClickable(cellsA.loose), Aall).filter((e) => !tA.has(norm(e.label))), ...clickable()];
  out.removed = [...goneB, ...fold(cellsB.loose, Ball).filter((e) => !tB.has(norm(e.label)))];
  // Rows in one version only: how many, per table, like any other list. The
  // two versions name a table differently; its paired rows say which is which.
  const tableAOf = new Map();
  for (const [rb, ra] of rows.pair) tableAOf.set(tableOf(rb), tableOf(ra));
  const tableBOf = new Map([...tableAOf].map(([b, a]) => [a, b]));
  const countRows = (rowsOf, t) => new Set([...rowsOf.values()].filter((r) => tableOf(r) === t)).size;
  const seenTables = new Set();
  for (const [t, side] of [...[...cellsB.extra.keys()].map((t) => [t, 'b']), ...[...cellsA.extra.keys()].map((t) => [t, 'a'])]) {
    const tb = side === 'b' ? t : tableBOf.get(t); const ta = side === 'a' ? t : tableAOf.get(t);
    if (!tb || !ta || seenTables.has(tb)) continue;
    seenTables.add(tb);
    const x = cellsA.extra.get(ta) || cellsB.extra.get(tb);
    const nB = countRows(rowsOfB, tb); const nA = countRows(rowsOfA, ta);
    // A "table" of one or two rows is a header or a toolbar, not a list.
    if (x && x.first && nA !== nB && Math.min(nA, nB) >= REPEAT_MIN) out.repeats.push({ ...describe(x.first), from: nB, to: nA });
  }

  // The same thing on both sides, too far apart to have been paired as one,
  // is something that moved, not something that left and something that came.
  for (const a of [...out.added]) {
    const r = out.removed.find((x) => norm(x.label) === norm(a.label));
    if (!r) continue;
    out.added.splice(out.added.indexOf(a), 1);
    out.removed.splice(out.removed.indexOf(r), 1);
    const dx = a.box.x - r.box.x; const dy = a.box.y - r.box.y;
    if (Math.abs(dx) >= t.move || Math.abs(dy) >= t.move) {
      out.moved.push({ ...a, from: r.box, to: a.box, dx, dy, distance: round(Math.hypot(dx, dy), 1) });
    }
  }
  out.moved.sort((x, y) => y.distance - x.distance);

  // "Filter" gone and "Filters" new, both buttons, is one button renamed.
  const renamed = (x, y) => {
    const a = norm(x); const b = norm(y);
    if (!a || !b || a === b) return false;
    const [s, l] = a.length < b.length ? [a, b] : [b, a];
    return (l.startsWith(s) || l.endsWith(s)) && l.length - s.length <= 3;
  };
  for (const a of [...out.added]) {
    if (a.inside > 2) continue;
    // "Add New" → "New invoice": a control of the same kind, sharing a word,
    // in about the same place.
    const near = (x) => Math.abs(x.box.x - a.box.x) + Math.abs(x.box.y - a.box.y) < 400;
    const r = out.removed.find((x) => x.inside <= 2 && x.role === a.role && renamed(x.label, a.label))
      || out.removed.find((x) => x.inside <= 2 && x.role === a.role && a.kind === 'control' && x.kind === 'control'
        && near(x) && related(x.label, a.label));
    if (!r) continue;
    out.added.splice(out.added.indexOf(a), 1);
    out.removed.splice(out.removed.indexOf(r), 1);
    out.textChanged.push({ ...a, from: r.label, to: a.label });
  }

  // How much of what was there is still there. Past a point the screen was
  // rebuilt, and the element lists describe the rebuild, not a change to it.
  const isNamed = (e) => named(e) && e.kind !== 'box';
  const nB = B.filter(isNamed).length; const nA = A.filter(isNamed).length;
  // Measured against what was there: the sentence it feeds says how much of
  // the old screen is gone. The new side's count is inflated by wrappers — a
  // name that became a link inside a span is three elements where it was one.
  const kept = pairs.filter((p) => isNamed(p.before)).length / Math.max(nB, 1);
  out.kept = round(kept, 2);
  out.redesigned = Math.max(nB, nA) >= 12 && kept < REDESIGN_KEPT;

  // How much of the card a person actually sees at this size. Captured in full,
  // but the fact that it scrolls — and by how much more than before — is a
  // finding the picture deliberately hides.
  if (beforeShot.scroll && afterShot.scroll) {
    const b = beforeShot.scroll; const a = afterShot.scroll;
    if (b.full !== a.full || b.scrolled !== a.scrolled) {
      out.reach = {
        before: b, after: a,
        grew: a.full - b.full,
        nowScrolls: !b.scrolled && a.scrolled,
        noLongerScrolls: b.scrolled && !a.scrolled,
      };
    }
  }

  // Validation behaviour, as a user would meet it.
  const fkey = (f) => `${f.form}`;
  const bF = new Map((beforeShot.forms || []).map((f) => [fkey(f), f]));
  for (const f of (afterShot.forms || [])) {
    const p = bF.get(fkey(f));
    if (!p) continue;
    const bm = p.messages.map((m) => `${m.field}: ${m.message}`);
    const am = f.messages.map((m) => `${m.field}: ${m.message}`);
    if (p.blocksEmptySubmit !== f.blocksEmptySubmit || bm.join('|') !== am.join('|')) {
      out.forms.push({
        form: f.form,
        blocksBefore: p.blocksEmptySubmit, blocksAfter: f.blocksEmptySubmit,
        added: am.filter((m) => !bm.includes(m)), removed: bm.filter((m) => !am.includes(m)),
      });
    }
  }

  return finalise(out);
}

// A flow is a named sequence of screens. Comparing the two sequences is what
// turns "A to B" into "A to C to B".
function diffFlow(beforeRun, afterRun) {
  const base = {
    name: afterRun.name,
    description: afterRun.description || beforeRun.description || '',
    beforeSteps: beforeRun.steps, afterSteps: afterRun.steps,
    beforeFailed: beforeRun.failedAt, afterFailed: afterRun.failedAt,
  };

  // A walk that stopped early only saw part of the path, so its step list is
  // truncated rather than complete. Comparing two truncated lists — or a
  // truncated one against a whole one — produces a confident wrong answer:
  // two walks that both died on step one look identical, and "identical"
  // reads as "unchanged".
  const bStop = beforeRun.failedAt;
  const aStop = afterRun.failedAt;

  if (bStop && aStop) {
    const together = bStop.index === aStop.index;
    return {
      ...base,
      headline: together
        ? `Neither version could get past step ${aStop.index} of this path, so it was not compared. Both stopped at: ${aStop.reason}`
        : `Neither version could walk this path to the end — the current one stopped at step ${bStop.index}, the new one at step ${aStop.index} — so it was not compared.`,
      changed: false,
      inconclusive: true,
      diff: [],
    };
  }

  // Exactly one side stopped. That is not an inconclusive result: the path
  // works in one version and breaks in the other, which is the strongest
  // finding this comparison can produce.
  if (bStop || aStop) {
    const broken = aStop ? 'new' : 'current';
    const stop = aStop || bStop;
    return {
      ...base,
      headline: aStop
        ? `This path no longer completes. It stops at step ${stop.index}, where the previous version carried on.`
        : `This path now completes. The previous version stopped at step ${stop.index}.`,
      changed: true,
      brokenIn: broken,
      diff: [],
    };
  }

  if (!beforeRun.steps.length || !afterRun.steps.length) {
    return {
      ...base,
      headline: 'This path produced no steps in one of the two versions, so it was not compared.',
      changed: false,
      inconclusive: true,
      diff: [],
    };
  }

  const same = (x, y) => x.signature === y.signature;
  const steps = lcsDiff(beforeRun.steps, afterRun.steps, same);
  const inserted = steps.filter((s) => s.type === 'add');
  const dropped = steps.filter((s) => s.type === 'remove');
  let headline = 'The steps are unchanged.';
  if (inserted.length && dropped.length) headline = 'The path changed.';
  else if (inserted.length) {
    headline = inserted.length === 1
      ? `One extra step now appears: ${inserted[0].b.title}.`
      : `${inserted.length} extra steps now appear.`;
  } else if (dropped.length) {
    headline = dropped.length === 1
      ? `One step no longer appears: ${dropped[0].a.title}.`
      : `${dropped.length} steps no longer appear.`;
  }
  return {
    name: afterRun.name,
    description: afterRun.description || beforeRun.description || '',
    headline,
    changed: inserted.length + dropped.length > 0,
    beforeSteps: beforeRun.steps, afterSteps: afterRun.steps,
    diff: steps,
    beforeFailed: beforeRun.failedAt, afterFailed: afterRun.failedAt,
  };
}

module.exports = { diffShot, diffFlow, matchElements, confirmAgainst, noisyKeys, finalise, norm, STYLE_LABELS, hex, pretty, CLOCK };
