'use strict';
const fs = require('fs');
const path = require('path');
const { mkdirp, warn } = require('./util');
const { finalise, norm } = require('./diff');
const { smallerCopy } = require('./encode');

const esc = (s) => String(s === undefined || s === null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const MIME = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png' };
const dataUri = (file) => {
  const f = smallerCopy(file) || file;
  try { return `data:${MIME[path.extname(f).slice(1).toLowerCase()] || 'image/png'};base64,${fs.readFileSync(f).toString('base64')}`; }
  catch (e) { return null; }
};

// Every picture is embedded once, in a store at the foot of the page, and
// referred to by id. The same screenshot appears in the side-by-side view, the
// slider, the overview and the zoomed view; inlining it four times was most of
// the file. The page fills an <img> in only when it scrolls near, so a report
// of a hundred screens opens at once.
function imageStore() {
  const ids = new Map(); const blobs = []; let bytes = 0;
  const id = (file) => {
    if (!file) return null;
    if (ids.has(file)) return ids.get(file);
    const u = dataUri(file);
    const key = u ? `i${blobs.length}` : null;
    if (u) { blobs.push([key, u]); bytes += u.length; }
    ids.set(file, key);
    return key;
  };
  return { id, bytes: () => bytes, json: () => JSON.stringify(Object.fromEntries(blobs)) };
}

const img = (key, { cls = '', size = null, side = '', alt = '' } = {}) => (key
  ? `<img data-src="${key}"${cls ? ` class="${cls}"` : ''}${side ? ` data-side="${side}"` : ''}`
    + `${size && size.w ? ` width="${size.w}" height="${size.h}"` : ''} alt="${esc(alt)}">`
  : '');

function imageFiles(model) {
  const out = [];
  for (const s of model.shots) out.push(s.before && s.before.file, s.after && s.after.file, s.diff.pixels && s.diff.pixels.file);
  for (const f of model.flows) for (const s of [...f.beforeSteps, ...f.afterSteps]) out.push(s.shot);
  for (const r of model.widths || []) for (const side of ['before', 'after']) for (const sh of Object.values(r.shots[side] || {})) out.push(sh.file);
  return out.filter(Boolean);
}

// How much a screen's change matters to someone using it, in four steps. Read
// off the same sentences the reader sees, so the label and the bullets can
// never disagree.
const LEVELS = {
  broken: { name: 'Broken', note: 'stopped working' },
  attention: { name: 'Needs attention', note: 'lost something or got harder to use' },
  behaviour: { name: 'Works differently', note: 'controls, forms, order or fit changed' },
  look: { name: 'Looks different', note: 'appearance, wording or layout only' },
  unknown: { name: 'Not compared', note: 'could not be opened on either side' },
};
const LEVEL_ORDER = ['broken', 'attention', 'behaviour', 'look', 'unknown'];

function levelOf(items, points) {
  const ds = items.map((s) => s.diff);
  if (ds.some((d) => d.headline && !d.unreadable && d.availability && d.availability.after !== 'loaded')) return 'broken';
  if (ds.length && ds.every((d) => d.unreadable)) return 'unknown';
  if (points.some((p) => p.tone === 'bad')) return 'attention';
  if (points.some((p) => p.tone === 'warn')) return 'behaviour';
  return 'look';
}
const badge = (lvl) => `<span class="badge lvl-${lvl}">${esc(LEVELS[lvl].name)}</span>`;

const plural = (n, s, p) => `${n} ${n === 1 ? s : (p || s + 's')}`;

// What a person would call each kind of element.
const ROLE = {
  generic: 'text', link: 'link', button: 'button', heading: 'heading', cell: 'table cell',
  columnheader: 'column heading', row: 'table row', textbox: 'text field', checkbox: 'checkbox',
  radio: 'option', combobox: 'dropdown', image: 'image', listitem: 'list item', list: 'list',
  tab: 'tab', menuitem: 'menu item', switch: 'switch', disclosure: 'expander', dialog: 'dialog',
  navigation: 'navigation', form: 'form', table: 'table', banner: 'header', contentinfo: 'footer',
  main: 'main area',
};
const kindOf = (e) => (e.inside ? 'section' : (ROLE[e.role] || e.role));

// Section labels arrive already quoted.
const q = (s) => (/^“/.test(s) ? s : `“${s}”`);
const short = (s, n = 48) => (s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, '')}…` : s);
const names = (items, n = 4) => {
  const all = [...new Set(items.map((e) => short(e.label)))];
  const shown = all.slice(0, n).map(q).join(', ');
  return all.length > n ? `${shown} and ${all.length - n} more` : shown;
};
const px = (n) => `${Math.abs(n)}px`;
// A 2px remainder beside a 300px change is rounding, not news.
const minor = (n, other) => Math.abs(n) < 4 && Math.abs(other) >= 4;
const direction = (dx, dy) => [dx && !minor(dx, dy) ? `${dx > 0 ? 'right' : 'left'} ${px(dx)}` : '', dy && !minor(dy, dx) ? `${dy > 0 ? 'down' : 'up'} ${px(dy)}` : '']
  .filter(Boolean).join(' and ');
const sizeWords = (dw, dh) => [dw && !minor(dw, dh) ? `${px(dw)} ${dw > 0 ? 'wider' : 'narrower'}` : '', dh && !minor(dh, dw) ? `${px(dh)} ${dh > 0 ? 'taller' : 'shorter'}` : '']
  .filter(Boolean).join(' and ');
// Forms without a name are known by their address, which is not for this audience.
const formName = (f) => (!f || /^\//.test(f) ? 'the form' : q(f));

function swatch(hexish) {
  if (!hexish) return '';
  const c = String(hexish).split(' ')[0];
  if (!/^#[0-9a-f]{6}$/i.test(c)) return '';
  return `<span class="sw" style="background:${c}"></span>`;
}

function valueCell(from, to, colour) {
  return `<td class="val"><span class="was">${swatch(colour && colour.from)}${esc(from)}</span>`
    + `<span class="arrow">→</span><span class="now">${swatch(colour && colour.to)}${esc(to)}</span></td>`;
}

function table(headers, rows, cls = '') {
  if (!rows.length) return '';
  return `<table class="t ${cls}"><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>`
    + `<tbody>${rows.join('')}</tbody></table>`;
}

const important = (e) => e.kind === 'control' || e.kind === 'heading' || e.inside;
const byImportance = (list) => [...list].sort((x, y) => (important(y) ? 1 : 0) - (important(x) ? 1 : 0));

// What a person would call each family of style change.
const FAMILY = {
  color: 'text colour', backgroundColor: 'background', fontFamily: 'typeface', fontSize: 'text size',
  fontWeight: 'text weight', fontStyle: 'text style', lineHeight: 'text spacing', letterSpacing: 'text spacing',
  textAlign: 'alignment', textTransform: 'capitalisation', textDecorationLine: 'underline',
  borderRadius: 'corner rounding', boxShadow: 'shadow', opacity: 'transparency',
};
const family = (prop) => FAMILY[prop] || (/^padding/.test(prop) ? 'spacing' : (/^border/.test(prop) ? 'border' : prop));

function topFamilies(restyled, n = 2) {
  const count = new Map();
  for (const e of restyled) for (const f of new Set(e.props.map((p) => family(p.prop)))) count.set(f, (count.get(f) || 0) + 1);
  const top = [...count].sort((a, b) => b[1] - a[1]).slice(0, n).map(([f]) => f);
  return top.length > 1 ? `${top.slice(0, -1).join(', ')} and ${top[top.length - 1]}` : top[0];
}

// axe's rule descriptions are written for developers; these are the same
// rules in the words of someone using the screen.
const A11Y = {
  'color-contrast': 'text without enough contrast against its background',
  'aria-allowed-attr': 'a control carries an accessibility attribute it is not allowed to have',
  'aria-prohibited-attr': 'a control carries an accessibility attribute it is not allowed to have',
  'definition-list': 'a list of labels and values is built so that screen readers misread it',
  dlitem: 'a list of labels and values is built so that screen readers misread it',
  list: 'a list is built so that screen readers misread it',
  listitem: 'a list is built so that screen readers misread it',
  label: 'a form field has no label',
  'select-name': 'a dropdown has no label',
  'button-name': 'a button has no name a screen reader can announce',
  'link-name': 'a link has no name a screen reader can announce',
  'image-alt': 'an image has no text alternative',
  'nested-interactive': 'a control sits inside another control',
  'aria-required-children': 'an element is missing parts its role requires',
  'aria-required-parent': 'an element is outside the container its role requires',
  'aria-hidden-focus': 'something hidden from screen readers can still be reached with the keyboard',
  'scrollable-region-focusable': 'a scrolling area cannot be reached with the keyboard',
  'heading-order': 'headings skip a level',
  'duplicate-id-aria': 'two elements share an id that a label depends on',
  'landmark-unique': 'two page regions cannot be told apart by screen readers',
  region: 'some content sits outside the page’s marked regions',
  'frame-title': 'an embedded frame has no title',
  'document-title': 'the page has no title',
};
const a11yText = (v) => A11Y[v.id] || v.help.replace(/\.$/, '');

// The part of a rewording that changed. Two long sentences cut to the same
// first forty characters say nothing; the words that differ do.
function wordChange(from, to) {
  if (from.length <= 44 && to.length <= 44) return `${q(from)} → ${q(to)}`;
  const a = from.split(' '); const b = to.split(' ');
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const part = (w) => {
    const mid = w.slice(i, w.length - j).join(' ') || '—';
    return `${i ? '…' : ''}${short(mid, 40)}${j ? '…' : ''}`;
  };
  return `${q(part(a))} → ${q(part(b))}`;
}

function controlSentence(c) {
  const l = q(short(c.label));
  switch (c.property) {
    case 'disabled': return c.to ? `${l} can no longer be used.` : `${l} can now be used, where it was unavailable.`;
    case 'required': return c.to ? `${l} is now required.` : `${l} is no longer required.`;
    case 'readOnly': return c.to ? `${l} can no longer be edited.` : `${l} can now be edited.`;
    case 'checked': return c.to ? `${l} now starts selected.` : `${l} no longer starts selected.`;
    case 'destination': return `${l} now goes somewhere else.`;
    default: return `${l} changed.`;
  }
}

const andList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0]);

// Below this a move or a resize is in the pictures and the tables, not in the
// sentences.
const NOTICEABLE = 8;

// --------------------------------------------------------------- findings

// The handful of sentences a person reads before deciding whether to look
// closer. Ordered by what matters: what broke, what left, what changed how it
// behaves, and only then how things look. Measurements stay in the tables.
function keyPoints(d) {
  const P = [];
  const add = (key, text, tone = '') => P.push({ key, text, tone, idx: P.length });

  if (d.headline) {
    const fixed = d.availability && d.availability.after === 'loaded';
    add('headline', d.headline, d.unreadable ? '' : (fixed ? 'warn' : 'bad'));
    return P;
  }

  if (d.redesigned) {
    add('redesigned', d.sharedRedesign
      ? 'Redesigned the same way on each of these screens. The pictures are the comparison.'
      : `Redesigned: ${Math.round((1 - d.kept) * 100)}% of what was on this screen is gone or replaced, so the pictures are the comparison.`, 'info');
  }
  for (const v of ((d.a11y && d.a11y.introduced) || []).slice(0, 3)) {
    add(`a11y|${v.id}`, `New accessibility problem: ${a11yText(v)} (${plural(v.added, 'element')}).`, 'bad');
  }
  // A control that left an otherwise unchanged screen may have taken a feature
  // with it. On a redesign controls are expected to come and go; it is worth
  // checking each is still somewhere, not an alarm.
  const lostControl = d.removed.some((e) => e.kind === 'control');
  if (d.removed.length) add('removed', `No longer on screen: ${names(byImportance(d.removed))}.`, lostControl ? (d.redesigned ? 'warn' : 'bad') : '');
  if (d.added.length) add('added', `New on screen: ${names(byImportance(d.added))}.`);
  for (const c of d.controlState.slice(0, 3)) add(`ctl|${c.label}|${c.property}`, controlSentence(c), 'warn');
  for (const o of d.options.slice(0, 2)) {
    const bits = [o.added.length ? `adds ${o.added.slice(0, 3).map(q).join(', ')}` : '', o.removed.length ? `drops ${o.removed.slice(0, 3).map(q).join(', ')}` : ''].filter(Boolean);
    add(`opt|${o.label}`, `${q(short(o.label))} offers different choices${bits.length ? `: ${bits.join('; ')}` : ''}.`, 'warn');
  }
  for (const f of d.forms) {
    const how = f.blocksBefore !== f.blocksAfter
      ? (f.blocksAfter ? 'it now blocks an empty submit' : 'it no longer blocks an empty submit')
      : 'its messages changed';
    add(`form|${f.form}`, `Submitting ${formName(f.form)} behaves differently: ${how}.`, 'warn');
  }
  for (const c of d.contrast.filter((x) => x.regressed).slice(0, 3)) {
    add(`contrast|${c.label}`, `${q(short(c.label))} is harder to read: contrast fell from ${c.from}:1 to ${c.to}:1, below the readable minimum.`, 'bad');
  }
  if (d.reordered.length) add('order', `The keyboard now reaches ${plural(d.reordered.length, 'control')} in a different order.`, 'warn');
  // Said once: the cells of a re-sorted table are left out of every other
  // finding, so without this nothing tells the reader the order changed.
  if (d.resorted) add('resorted', d.resorted === 1 ? 'The table lists its rows in a different order.' : `${d.resorted} tables list their rows in a different order.`);
  if (d.reach && d.reach.nowScrolls) add('reach', 'This screen now has to be scrolled to reach the bottom.');

  // Everything that happened to one element, in one sentence: it moved, grew
  // and now wraps is one finding about one thing, not three.
  const facts = new Map();
  // A label and the field it names share a name and usually move together;
  // one of each kind of fact per name.
  const fact = (e, kind, text, tone) => {
    if (!facts.has(e.label)) facts.set(e.label, { label: e.label, bits: [], kinds: new Set(), tone: '' });
    const f = facts.get(e.label);
    if (f.kinds.has(kind)) return;
    f.kinds.add(kind);
    f.bits.push(text);
    if (tone) f.tone = tone;
  };
  const fitBad = d.fit.filter((f) => !f.better);
  for (const f of fitBad.slice(0, 3)) fact(f, 'fit', f.says[0], f.overlap ? 'bad' : 'warn');

  // On a redesigned screen these describe the rebuild, not a change to it.
  if (!d.redesigned) {
    if (d.textChanged.length) {
      const shown = d.textChanged.slice(0, 3).map((e) => wordChange(e.from, e.to)).join('; ');
      add('text', `Wording: ${shown}${d.textChanged.length > 3 ? `; and ${d.textChanged.length - 3} more` : ''}.`);
    }
    for (const e of d.moved.filter((x) => x.distance >= NOTICEABLE).slice(0, 2)) {
      fact(e, 'moved', `${e.together ? `moved ${direction(e.dx, e.dy)}, with ${plural(e.together, 'other thing')}` : `moved ${direction(e.dx, e.dy)}`}`);
    }
    for (const e of d.resized.filter((x) => Math.abs(x.dw) >= NOTICEABLE || Math.abs(x.dh) >= NOTICEABLE).slice(0, 2)) {
      fact(e, 'resized', `is ${sizeWords(e.dw, e.dh)}`);
    }
  }
  for (const f of facts.values()) add(`el|${f.label}`, `${q(short(f.label))} ${andList(f.bits)}.`, f.tone);
  if (fitBad.length > 3) add('fit-more', `${plural(fitBad.length - 3, 'more piece')} of text no longer fit as they did.`, 'warn');

  if (!d.redesigned) {
    if (d.restyled.length === 1) add('restyled', `${q(short(d.restyled[0].label))} looks different: ${topFamilies(d.restyled, 3)}.`);
    else if (d.restyled.length) add('restyled', `Appearance changed on ${plural(d.restyled.length, 'thing')}, mostly ${topFamilies(d.restyled)}.`);
    if (d.reach && !d.reach.nowScrolls && Math.abs(d.reach.grew) >= 40) {
      add('length', `The screen is ${px(d.reach.grew)} ${d.reach.grew > 0 ? 'longer' : 'shorter'} overall.`);
    }
    if (d.repeats.length) {
      const r = d.repeats[0];
      add('lists', `The list starting ${q(short(r.label, 32))} shows ${r.to} rows instead of ${r.from}${d.repeats.length > 1 ? `, and ${plural(d.repeats.length - 1, 'other list')} changed length` : ''}. That can be different records rather than a design change.`);
    }
  }
  if (!P.length) add('picture', 'Only the picture differs; nothing that could be named changed.');
  return P;
}

// One list for a screen captured at several sizes. A finding true at every
// size is said once; one true at some is labelled with where.
function mergePoints(perVp) {
  const all = perVp.map((x) => x.vp);
  const by = new Map();
  for (const { vp, points } of perVp) {
    for (const p of points) {
      if (!by.has(p.key)) by.set(p.key, { ...p, vps: [vp], texts: new Set([p.text]) });
      else {
        const m = by.get(p.key);
        m.vps.push(vp); m.texts.add(p.text); m.idx = Math.min(m.idx, p.idx);
      }
    }
  }
  return [...by.values()].sort((a, b) => a.idx - b.idx).map((m) => {
    let text = m.text;
    if (all.length > 1 && m.vps.length < all.length) text += ` (${m.vps.join(', ')} only)`;
    // A distance differs by size; say whose it is. A list of names differing a
    // little between sizes is the same finding.
    else if (m.texts.size > 1 && /^(el|length)\|?/.test(m.key)) text += ` (on ${m.vps[0]})`;
    return { ...m, text };
  });
}

// --------------------------------------------------------------- markers

// Only what the sentences talk about. A box around everything that shifted a
// pixel turns the picture into the noise it was meant to explain.
const MAX_MOVE_MARKERS = 8;

function markerSvg(d, side, size) {
  if (!size || !size.w || d.redesigned) return '';
  const parts = [];
  const box = (b, cls, label) => {
    if (!b || b.w < 1) return;
    parts.push(`<g class="mk ${cls}"><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="2"></rect>`
      + (label ? `<text x="${b.x + 3}" y="${Math.max(10, b.y - 3)}">${esc(label)}</text>` : '') + '</g>');
  };
  const moved = d.moved.slice(0, MAX_MOVE_MARKERS);

  if (side === 'after') {
    d.added.forEach((e) => box(e.box, 'added', 'new'));
    moved.forEach((e) => {
      box(e.to, 'moved', '');
      // Ghost of where it used to sit, plus the line between the two.
      parts.push(`<g class="mk ghost"><rect x="${e.from.x}" y="${e.from.y}" width="${e.from.w}" height="${e.from.h}" rx="2"></rect></g>`);
      const x1 = e.from.x + e.from.w / 2, y1 = e.from.y + e.from.h / 2;
      const x2 = e.to.x + e.to.w / 2, y2 = e.to.y + e.to.h / 2;
      parts.push(`<g class="mk lead"><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" marker-end="url(#ar)"></line></g>`);
    });
  } else {
    d.removed.forEach((e) => box(e.box, 'removed', 'gone'));
    moved.forEach((e) => box(e.from, 'ghost', ''));
  }

  if (!parts.length) return '';
  return `<svg class="markers" viewBox="0 0 ${size.w} ${size.h}" preserveAspectRatio="none" aria-hidden="true">`
    + `<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`
    + `<path d="M0,0 L10,5 L0,10 z" fill="#B45309"></path></marker></defs>${parts.join('')}</svg>`;
}

// --------------------------------------------------------------- pictures

// Where on the screen the findings are. When they sit together — a pager at
// the foot of a long list — the pictures open on that band, at full width so
// what surrounds it is still recognisable, instead of on a page of unchanged
// rows. Changes spread over most of the screen get the whole screen.
function focusBand(d, sizes) {
  if (d.redesigned || d.headline) return null;
  const W = Math.max(...sizes.map((z) => (z && z.w) || 0));
  const H = Math.max(...sizes.map((z) => (z && z.h) || 0));
  if (!W || !H) return null;
  const boxes = [];
  const push = (x) => { if (x && x.w > 0 && x.h > 0) boxes.push(x); };
  for (const e of [...d.added, ...d.removed]) push(e.box);
  for (const e of [...d.moved, ...d.resized]) { push(e.from); push(e.to); }
  for (const l of ['textChanged', 'fit', 'controlState', 'options', 'restyled', 'reordered']) for (const e of d[l] || []) push(e.box);
  for (const e of d.contrast.filter((c) => c.regressed)) push(e.box);
  if (!boxes.length) return null;
  const PAD = 72; const MIN = 360;
  let y0 = Math.max(0, Math.min(...boxes.map((x) => x.y)) - PAD);
  let y1 = Math.min(H, Math.max(...boxes.map((x) => x.y + x.h)) + PAD);
  if (y1 - y0 < MIN) {
    const mid = (y0 + y1) / 2;
    y0 = Math.max(0, Math.min(mid - MIN / 2, H - MIN));
    y1 = Math.min(H, y0 + MIN);
  }
  // A band taller than it is wide is not a close-up; a phone screen gets one
  // only when the change sits in about a screen's height of it.
  if (y1 - y0 > H * 0.6 || y1 - y0 > W * 1.2) return null;
  return { y: Math.round(y0), h: Math.round(y1 - y0), w: W, of: H };
}

// The same band on both sides, so the two pictures line up. Never wider than
// it was captured — a phone screenshot blown up to a desktop column is twice
// life size — and never taller than --shot-cap.
function framed(inner, band, size) {
  if (!size || !size.w) return inner;
  if (!band) return inner.replace('<div class="shotwrap">', `<div class="shotwrap" style="max-width:${size.w}px;margin:0 auto">`);
  const pct = (n) => `${Math.round((n / size.w) * 10000) / 100}%`;
  const ratio = Math.round((size.w / band.h) * 1000) / 1000;
  return `<div class="crop" style="aspect-ratio:${size.w}/${band.h};max-width:min(${size.w}px, calc(var(--shot-cap) * ${ratio}))">`
    + inner.replace('<div class="shotwrap">', `<div class="shotwrap" style="margin-top:-${pct(band.y)}">`) + '</div>';
}

function viewer(d, shots, images, cfg, title) {
  const b = shots.before, a = shots.after;
  const bImg = b && b.file ? images.id(b.file) : null;
  const aImg = a && a.file ? images.id(a.file) : null;
  const oImg = d.pixels && d.pixels.file ? images.id(d.pixels.file) : null;
  const size = (a && a.size) || (b && b.size) || null;

  const shown = (a && a.scroll) || (b && b.scroll);
  const reachNote = shown && shown.scrolled
    ? `<p class="fine">Shown in full. On a ${esc(d.viewport)} screen a person sees the top `
      + `${b && b.scroll ? b.scroll.visible : shown.visible}px of `
      + `${b && b.scroll ? b.scroll.full : shown.full}px before scrolling`
      + (a && a.scroll ? `, and ${a.scroll.visible}px of ${a.scroll.full}px in the new version` : '')
      + `.</p>`
    : '';

  if (!bImg && !aImg) return reachNote;
  const hasMarkers = markerSvg(d, 'before', b && b.size) || markerSvg(d, 'after', a && a.size);
  const band = focusBand(d, [b && b.size, a && a.size]);
  const bSize = b && b.size; const aSize = a && a.size;
  const bSide = `<div class="shotwrap">${bImg ? img(bImg, { cls: 'zoomable', size: bSize, side: 'before', alt: cfg.__beforeLabel }) : '<div class="missing">not captured</div>'}${markerSvg(d, 'before', bSize)}</div>`;
  const aSide = `<div class="shotwrap">${aImg ? img(aImg, { cls: 'zoomable', size: aSize, side: 'after', alt: cfg.__afterLabel }) : '<div class="missing">not captured</div>'}${markerSvg(d, 'after', aSize)}</div>`;
  // The zoomed view draws all three pictures on one canvas this wide, so a
  // half-size difference image from an older run still lines up.
  const W = Math.max((bSize && bSize.w) || 0, (aSize && aSize.w) || 0);
  const H = Math.max((bSize && bSize.h) || 0, (aSize && aSize.h) || 0);
  const pct = d.pixels ? d.pixels.percent : null;
  return `<div class="viewer" data-title="${esc(title)}" data-w="${W}" data-h="${H}"`
    + ` data-before="${bImg || ''}" data-after="${aImg || ''}" data-diff="${oImg || ''}"${band ? ` data-focus="${band.y + band.h / 2}"` : ''}>
      <div class="viewer-bar">
        <div class="seg" role="group" aria-label="How to compare">
          <button class="vt on" data-view="side" aria-pressed="true">Side by side</button>
          <button class="vt" data-view="slide" aria-pressed="false">Slider</button>
          <button class="vt" data-view="diff" aria-pressed="false">Difference</button>
        </div>
        ${band ? '<button class="ghost-btn vt-whole" aria-pressed="false">Whole screen</button>' : ''}
        ${hasMarkers ? '<label class="mk-toggle"><input type="checkbox" class="mkchk" checked> Markers</label>' : ''}
        <span class="zoom-hint">Click a picture to zoom</span>
      </div>
      ${band ? `<p class="hint crop-note">Showing the part that changed, ${band.y}–${band.y + band.h}px down a ${band.of}px screen.</p>` : ''}
      <div class="views">
        <div class="view side on">
          <figure><figcaption><span class="tag before">${esc(cfg.__beforeLabel)}</span></figcaption>
            ${framed(bSide, band, bSize)}</figure>
          <figure><figcaption><span class="tag after">${esc(cfg.__afterLabel)}</span></figcaption>
            ${framed(aSide, band, aSize)}</figure>
        </div>
        <div class="view slide">
          <div class="onion" style="--pos:50%">
            <div class="shotwrap base">${img(aImg, { size: aSize })}</div>
            <div class="shotwrap top">${img(bImg, { size: bSize })}</div>
            <input type="range" min="0" max="100" value="50" class="slider" aria-label="Slide between the two versions">
            <span class="edge"></span>
          </div>
          <p class="hint">Drag across the picture. Left of the line: ${esc(cfg.__beforeLabel)}. Right: ${esc(cfg.__afterLabel)}.</p>
        </div>
        <div class="view diff">
          ${oImg ? `<div class="shotwrap">${img(oImg, { cls: 'zoomable', size: W ? { w: W, h: H } : null, side: 'diff', alt: 'Difference' })}</div>` : '<p class="hint">No difference image.</p>'}
          <p class="hint">${pct !== null ? `<b>${pct}%</b> of the shared area differs. ` : ''}Pink marks every pixel that differs. Blue marks area that exists in only one of the two — where one card is taller, that is extra content, not a change.</p>
        </div>
      </div>
    </div>
    ${reachNote}`;
}

// ---------------------------------------------------------------- tables

// Everything measured, for whoever wants to check a sentence against it.
function detailTables(d) {
  const t = [];

  if (d.a11y && d.a11y.introduced.length) t.push(`<h3>New barriers to using this screen</h3>`
    + table(['Problem', 'Elements failing', 'Severity', 'For example'], d.a11y.introduced.slice(0, 20).map((v) =>
      `<tr><td>${esc(v.help)}</td>`
      + `<td class="val"><span class="was">${v.was}</span><span class="arrow">→</span><span class="now">${v.now}</span></td>`
      + `<td>${esc(v.impact)}</td>`
      + `<td>${esc((v.examples.find((n) => n.label) || v.examples[0] || {}).label || '—')}</td></tr>`)));

  if (d.fit.length) t.push(`<h3>Text that fits differently</h3>` + table(['What', 'What happened'],
    d.fit.slice(0, 40).map((e) => `<tr><td>${esc(e.label)}</td><td>${esc(e.says.join('; '))}${e.better ? ' <span class="dim">(an improvement)</span>' : ''}</td></tr>`)));

  const arrivals = (list) => list.map((e) => `<tr><td>${esc(e.label)}</td><td class="dim">${esc(kindOf(e))}${e.inside ? `, ${plural(e.inside, 'thing')} inside` : ''}</td></tr>`);
  if (d.added.length) t.push(`<h3>Now on the screen</h3>` + table(['What', 'Kind'], arrivals(byImportance(d.added))));
  if (d.removed.length) t.push(`<h3>No longer on the screen</h3>` + table(['What', 'Kind'], arrivals(byImportance(d.removed))));

  if (d.textChanged.length) t.push(`<h3>Wording</h3>` + table(['Where', 'Change'],
    d.textChanged.slice(0, 60).map((e) => `<tr><td class="dim">${esc(kindOf(e))}</td>${valueCell(e.from, e.to)}</tr>`)));

  if (d.controlState.length || d.options.length) {
    const rowsC = d.controlState.map((e) => {
      const label = { disabled: 'Available to use', required: 'Required', readOnly: 'Read-only', checked: 'Selected', destination: 'Goes to' }[e.property] || e.property;
      const fmt = (v) => (e.property === 'disabled' ? (v ? 'no' : 'yes') : String(v));
      return `<tr><td>${esc(e.label)}</td><td class="dim">${esc(label)}</td>${valueCell(fmt(e.from), fmt(e.to))}</tr>`;
    }).concat(d.options.map((e) => `<tr><td>${esc(e.label)}</td><td class="dim">Choices</td>`
      + `<td class="val">${e.added.length ? `<span class="now">+ ${esc(e.added.join(', '))}</span>` : ''}`
      + `${e.removed.length ? `<span class="was">− ${esc(e.removed.join(', '))}</span>` : ''}</td></tr>`));
    t.push(`<h3>Controls</h3>` + table(['Control', 'Property', 'Change'], rowsC));
  }

  if (d.forms.length) t.push(`<h3>What happens on submit</h3>` + table(['Form', 'Change'],
    d.forms.map((e) => `<tr><td>${esc(formName(e.form))}</td><td>`
      + (e.blocksBefore !== e.blocksAfter ? `<div>${e.blocksAfter ? 'Now blocks an empty submit.' : 'No longer blocks an empty submit.'}</div>` : '')
      + e.added.map((m) => `<div class="now">+ ${esc(m)}</div>`).join('')
      + e.removed.map((m) => `<div class="was">− ${esc(m)}</div>`).join('')
      + `</td></tr>`)));

  if (d.moved.length || d.shifted) {
    t.push(`<h3>Moved</h3>` + table(['What', 'Shift'],
      d.moved.slice(0, 40).map((e) => `<tr><td>${esc(e.label)}${e.together ? ` <span class="dim">and ${plural(e.together, 'thing')} with it</span>` : ''}</td>`
        + `<td class="num-cell strong">${direction(e.dx, e.dy)}</td></tr>`))
      + (d.shifted ? `<p class="hint">${plural(d.shifted.count + d.shifted.along, 'other thing')} moved or changed size only to make room for the changes above, and are not listed.</p>` : ''));
  }

  // The same change on eight labels is one change.
  if (d.resized.length) {
    const groups = new Map();
    for (const e of d.resized) {
      const k = `${e.dw}|${e.dh}`;
      if (!groups.has(k)) groups.set(k, { ...e, where: [] });
      groups.get(k).where.push(e);
    }
    t.push(`<h3>Changed size</h3>` + table(['What', 'Change'], [...groups.values()].slice(0, 30).map((g) =>
      `<tr><td>${g.where.length > 1 ? `<span class="pill">${g.where.length}</span> ` : ''}${esc(names(g.where, 3).replace(/[“”]/g, ''))}</td>`
      + `<td class="num-cell strong">${sizeWords(g.dw, g.dh)}</td></tr>`)));
  }

  if (d.restyled.length) {
    // Grouped by the whole set of changes an element received, so a restyled
    // label reads as one row: size, weight and colour together.
    const groups = new Map();
    for (const e of d.restyled) {
      const k = e.props.map((p) => `${p.prop}|${p.from}|${p.to}`).sort().join('§');
      if (!groups.has(k)) groups.set(k, { props: e.props, where: [] });
      groups.get(k).where.push(e);
    }
    const ordered = [...groups.values()].sort((a, b) => b.where.length - a.where.length);
    const rowsS = ordered.slice(0, 30).map((g) => `<tr><td class="changes">${g.props.map((p) => `<div><span class="dim">${esc(p.label)}</span> `
      + `<span class="was">${swatch(p.colour && p.colour.from)}${esc(p.from)}</span><span class="arrow">→</span>`
      + `<span class="now">${swatch(p.colour && p.colour.to)}${esc(p.to)}</span></div>`).join('')}</td>`
      + `<td><span class="pill">${g.where.length}</span> ${esc(names(g.where, 3).replace(/[“”]/g, ''))}</td></tr>`);
    const hidden = ordered.length > 30 ? `<p class="hint">${ordered.length - 30} further appearance changes are not listed.</p>` : '';
    t.push(`<h3>Appearance</h3>` + table(['Change', 'Where'], rowsS, 'styles val') + hidden);
  }

  if (d.repeats.length) t.push(`<h3>Lists</h3>` + table(['List starting with', 'Rows before', 'Rows now'],
    d.repeats.slice(0, 30).map((e) => `<tr><td>${esc(e.label)}</td>`
      + `<td class="num-cell">${e.from}</td><td class="num-cell strong">${e.to}</td></tr>`))
    + `<p class="hint">Rows of the same shape are counted, not listed. A different count is often different records rather than a design change.</p>`);

  if (d.reordered.length) t.push(`<h3>Order things are met in</h3>` + table(['Control', 'Was', 'Now'],
    d.reordered.slice(0, 30).map((e) => `<tr><td>${esc(e.label)}</td><td class="num-cell">${e.fromIndex}</td><td class="num-cell strong">${e.toIndex}</td></tr>`)));

  const cReg = d.contrast.filter((c) => c.regressed);
  const cAny = d.contrast.filter((c) => !c.regressed && Math.abs(c.to - c.from) > 0.3);
  if (cReg.length || cAny.length) {
    t.push(`<h3>Readability</h3>` + table(['Text', 'Contrast', 'Verdict'],
      [...cReg, ...cAny].slice(0, 30).map((e) => `<tr><td>${esc(e.label)}</td>`
        + `<td class="val"><span class="was">${e.from}:1</span><span class="arrow">→</span><span class="now">${e.to}:1</span></td>`
        + `<td>${e.regressed ? '<span class="bad">now below the readable minimum</span>' : (e.passesAfter ? 'still readable' : 'below the minimum in both')}</td></tr>`)));
  }
  return t.join('');
}

// --------------------------------------------------------------- sections

const groupKey = (d) => `${d.screen}\u0000${d.state}`;

function groupSection(g, images, cfg, idx) {
  const id = g.id || `s${idx}`;
  const multi = g.items.length > 1;
  const points = g.points;
  const SHOWN = 8;
  const maxPx = Math.max(...g.items.map((s) => (s.diff.pixels ? s.diff.pixels.percent : 0)));

  const html = [];
  html.push(`<section class="screen lvl-${g.level}${g.shared ? ' shared' : ''}" id="${esc(id)}" data-kinds="${esc(g.kinds.join(' '))}" data-level="${g.level}">`);
  html.push(`<header class="screen-head">
    <div class="num">${esc(g.num || String(idx).padStart(2, '0'))}</div>
    <div class="head-main">
      <div class="head-badges">${badge(g.level)}${g.shared ? '<span class="pill">shared change</span>' : ''}${g.redesigned ? '<span class="pill info">redesigned</span>' : ''}</div>
      <h2>${esc(g.screen)}</h2>
      <p class="sub">${g.subHtml || `${esc(g.state)} · ${esc(g.items.map((s) => s.diff.viewport).join(', '))}${g.note ? ` · ${esc(g.note)}` : ''}`}</p>
    </div>
    ${maxPx ? `<div class="pxmeter" title="Share of the picture that differs"><span class="pxv">${maxPx}%</span><span class="pxk">of pixels differ</span></div>` : ''}
  </header>`);

  html.push(`<ul class="points">${points.slice(0, SHOWN).map((p) => `<li class="${p.tone ? `tone-${esc(p.tone)}` : ''}">${esc(p.text)}</li>`).join('')}</ul>`);
  if (points.length > SHOWN) html.push(`<p class="fine">${plural(points.length - SHOWN, 'smaller finding')} in the detail below.</p>`);
  if (g.alsoHtml) html.push(`<p class="fine">${g.alsoHtml}</p>`);

  for (const s of g.items) {
    if (s.diff.availability) {
      html.push(`<p class="fine">${esc(s.diff.viewport)}: ${esc(cfg.__beforeLabel)} ${esc(s.diff.availability.before)} · ${esc(cfg.__afterLabel)} ${esc(s.diff.availability.after)}</p>`);
    }
  }

  const panes = g.items.map((s) => ({ vp: s.diff.viewport, html: viewer(s.diff, s, images, cfg, `${g.screen} · ${s.diff.viewport}`) })).filter((p) => p.html);
  if (panes.length > 1) {
    html.push(`<div class="vp-tabs" role="group" aria-label="Screen size">${panes.map((p, i) => `<button class="vpt${i ? '' : ' on'}" data-vp="${esc(p.vp)}">${esc(p.vp)}</button>`).join('')}</div>`);
  }
  html.push(panes.map((p, i) => `<div class="vpane${i ? '' : ' on'}" data-vp="${esc(p.vp)}">${p.html}</div>`).join(''));

  const detail = g.items.map((s) => ({ vp: s.diff.viewport, html: detailTables(s.full || s.diff) })).filter((x) => x.html);
  if (detail.length) {
    html.push(`<details class="more"><summary>Every measured difference</summary>`
      + detail.map((x) => `${multi ? `<h4 class="vph">${esc(x.vp)}</h4>` : ''}<div class="tables">${x.html}</div>`).join('')
      + `</details>`);
  }
  html.push('</section>');
  return html.join('\n');
}

function flowSection(f, images, cfg, idx) {
  const cell = (s, cls, side) => {
    const key = s && s.shot ? images.id(s.shot) : null;
    return `<div class="fstep ${cls}">
      <div class="fnum">${s ? s.index : ''}</div>
      <div class="fbody"><strong>${esc(s ? s.title : '')}</strong>
        <span class="dim mono">${esc(s ? s.where : '')}</span>
        <span class="dim">${esc(s ? s.action : '')}</span></div>
      ${key ? `<div class="fshot">${img(key, { cls: 'zoomable solo', alt: `${f.name} · ${side} · step ${s.index}: ${s.title || s.where}` })}</div>` : ''}
    </div>`;
  };

  const rows = f.diff.map((d) => {
    const B = cfg.__beforeLabel; const A = cfg.__afterLabel;
    if (d.type === 'same') return `<div class="frow same">${cell(d.a, '', B)}<div class="fmid">unchanged</div>${cell(d.b, '', A)}</div>`;
    if (d.type === 'add') return `<div class="frow add"><div class="fstep empty"></div><div class="fmid">new step</div>${cell(d.b, 'is-new', A)}</div>`;
    return `<div class="frow remove">${cell(d.a, 'is-gone', B)}<div class="fmid">step removed</div><div class="fstep empty"></div></div>`;
  }).join('');

  const label = (s) => (s.title && s.title !== s.where ? s.title : s.where);
  const before = f.beforeSteps.map(label);
  const after = f.afterSteps.map(label);

  const state = f.inconclusive ? 'unknown' : (f.changed ? 'behaviour' : 'same');
  return `<section class="flow lvl-${state}" id="f${idx}">
    <header class="screen-head">
      <div class="num">P${idx}</div>
      <div class="head-main">
        <div class="head-badges">${f.inconclusive ? '<span class="badge lvl-unknown">Not compared</span>' : (f.changed ? '<span class="badge lvl-behaviour">Path changed</span>' : '<span class="badge lvl-same">Path unchanged</span>')}</div>
        <h2>${esc(f.name)}</h2><p class="sub">${esc(f.description || 'Recorded path')}</p>
      </div>
    </header>
    <p class="lede">${esc(f.headline)}</p>
    <div class="pathline">
      <div><span class="plabel">${esc(cfg.__beforeLabel)}</span> ${before.map((s) => `<span class="node">${esc(s)}</span>`).join('<span class="to">→</span>')}</div>
      <div><span class="plabel">${esc(cfg.__afterLabel)}</span> ${after.map((s, i) => {
        const isNew = f.diff.some((d) => d.type === 'add' && d.bi === i);
        return `<span class="node${isNew ? ' new' : ''}">${esc(s)}</span>`;
      }).join('<span class="to">→</span>')}</div>
    </div>
    ${f.beforeFailed ? `<p class="callout">In ${esc(cfg.__beforeLabel).toLowerCase()}, the path stopped at step ${f.beforeFailed.index}: ${esc(f.beforeFailed.reason)}</p>` : ''}
    ${f.afterFailed ? `<p class="callout danger">In ${esc(cfg.__afterLabel).toLowerCase()}, the path stopped at step ${f.afterFailed.index}: ${esc(f.afterFailed.reason)}</p>` : ''}
    <div class="fgrid">${rows}</div>
  </section>`;
}

// Only offered where there is something to filter.
function filterBar(groups) {
  const NAME = {
    broken: 'broken', barriers: 'barriers', fit: 'no longer fits', removed: 'gone', added: 'new',
    controls: 'controls', forms: 'submitting', contrast: 'readability', text: 'wording',
    redesigned: 'redesigned', moved: 'moved', resized: 'size', restyled: 'appearance',
    reordered: 'order', resorted: 'sorting', lists: 'rows', picture: 'picture only',
  };
  const present = new Set(groups.flatMap((g) => g.kinds));
  const kinds = Object.keys(NAME).filter((k) => present.has(k));
  const levels = LEVEL_ORDER.filter((l) => groups.some((g) => g.level === l));
  if (kinds.length < 2 && levels.length < 2) return '';
  const chip = (group, value, label, n, cls = '') => `<button class="fchip${cls}" data-group="${group}" data-value="${esc(value)}" aria-pressed="false">${label}${n ? ` <span class="fn">${n}</span>` : ''}</button>`;
  return `<div class="filters" role="group" aria-label="Filter the screens below">`
    + (levels.length > 1 ? `<div class="fgroup"><span class="flabel">Impact</span>${levels.map((l) => chip('level', l, `<i class="dot lvl-${l}"></i>${esc(LEVELS[l].name)}`, groups.filter((g) => g.level === l).length)).join('')}</div>` : '')
    + (kinds.length > 1 ? `<div class="fgroup"><span class="flabel">Kind</span>${kinds.map((k) => chip('kind', k, esc(NAME[k]))).join('')}</div>` : '')
    + `<button class="fclear" hidden>Show everything</button></div>`;
}

// What a picture cannot settle, said once per screen.
function checksFor(g) {
  const out = [];
  const where = `${g.screen} · ${g.state}`;
  const push = (why) => { if (!out.some((c) => c[1] === why)) out.push([where, why]); };
  for (const s of g.items) {
    const d = s.diff;
    if (d.headline) push(d.headline);
    if (d.counts.contrast) push('Text that got harder to read — check it on a real screen, not a screenshot.');
    if (d.counts.controls) push('A control changed what it does or where it goes — try it.');
    if (d.removed.some(important)) push('Controls or sections left the screen — confirm nothing needed is now unreachable.');
    if (d.counts.forms) push('Submitting behaves differently — try an empty and a filled submit.');
    if (d.counts.reordered) push('The order controls are met in changed — check keyboard tabbing.');
    for (const f of d.fit.filter((x) => !x.better).slice(0, 3)) push(`“${f.label}” ${f.says[0]}. Worth reading on the real screen.`);
    if (d.reach && d.reach.nowScrolls) push('This screen now has to be scrolled to reach its buttons. Check it on a short screen.');
  }
  return out;
}

// ------------------------------------------------------------ shared changes

// A component changed once shows up on every screen that uses it: the new
// pagination on seven lists is one change, not seven. A finding is known by
// what changed and what it is called, never by where it sat on a given screen.
const FP = {
  added: (e) => norm(e.label), removed: (e) => norm(e.label),
  // The same pager sits a few pixels differently on each list; which way it
  // went is the change, the exact distance is the screen's.
  moved: (e) => `${norm(e.label)}|${Math.sign(e.dx)}|${Math.sign(e.dy)}`,
  resized: (e) => `${norm(e.label)}|${Math.sign(e.dw)}|${Math.sign(e.dh)}`, fit: (e) => `${norm(e.label)}|${e.says[0]}`,
  textChanged: (e) => `${norm(e.from)}|${norm(e.to)}`,
  restyled: (e) => `${norm(e.label)}|${e.props.map((p) => `${p.prop}:${p.from}:${p.to}`).sort().join()}`,
  controlState: (e) => `${norm(e.label)}|${e.property}`, options: (e) => norm(e.label),
  contrast: (e) => norm(e.label), reordered: (e) => norm(e.label),
};
const fpOf = (list, e) => `${list}|${FP[list](e)}`;
const SHARED_MIN = 3;

function fingerprintsOf(d) {
  const out = new Set();
  if (d.headline) return out;
  for (const list of Object.keys(FP)) for (const e of d[list] || []) out.add(fpOf(list, e));
  for (const v of (d.a11y && d.a11y.introduced) || []) out.add(`a11y|${v.id}`);
  return out;
}

// A copy of a screen's findings holding only those `keep` accepts, with its
// counts and ranking worked out again.
function restrict(d, keep, overrides = {}) {
  if (d.headline) return d;
  const c = { ...d, ...overrides };
  for (const list of Object.keys(FP)) c[list] = (d[list] || []).filter((e) => keep(fpOf(list, e)));
  if (d.a11y) {
    const introduced = d.a11y.introduced.filter((v) => keep(`a11y|${v.id}`));
    c.a11y = { ...d.a11y, introduced, count: introduced.reduce((n, v) => n + v.added, 0) };
  }
  finalise(c);
  if (d.counts && d.counts.picture && !c.total) { c.counts.picture = 1; c.total = 1; }
  return c;
}

function sharedClusters(groups) {
  if (groups.length < SHARED_MIN + 1) return { shared: new Set(), clusters: [] };
  const seen = new Map();
  groups.forEach((g, gi) => {
    for (const s of g.items) {
      for (const fp of fingerprintsOf(s.diff)) {
        if (!seen.has(fp)) seen.set(fp, new Set());
        seen.get(fp).add(gi);
      }
    }
  });
  const shared = new Set([...seen].filter(([, w]) => w.size >= SHARED_MIN).map(([k]) => k));
  // Findings that turn up on the same screens, or on some of them, are one
  // component's change: a pager whose page links show only on the longer lists
  // is still one pager.
  const within = (a, b) => [...a].filter((x) => b.has(x)).length / a.size;
  const clusters = [];
  for (const fp of [...shared].sort((a, b) => seen.get(b).size - seen.get(a).size)) {
    const where = seen.get(fp);
    let c = clusters.find((x) => within(where, x.where) >= 0.8);
    if (!c) { c = { where: new Set(), fps: new Set() }; clusters.push(c); }
    c.fps.add(fp);
    for (const w of where) c.where.add(w);
  }
  // Three screens sharing one narrower button is not worth a section of its
  // own; it stays on those screens.
  const kept = clusters.filter((c) => c.where.size > SHARED_MIN || c.fps.size >= 3);
  return { shared: new Set(kept.flatMap((c) => [...c.fps])), clusters: kept };
}

const kindsOf = (items) => [...new Set(items.flatMap((s) => [
  ...Object.entries(s.diff.counts || {}).filter(([, v]) => v).map(([k]) => k),
  ...(s.diff.headline ? ['broken'] : []), ...(s.diff.redesigned ? ['redesigned'] : [])]))];

const pointsOf = (items) => mergePoints(items.map((s) => ({ vp: s.diff.viewport, points: keyPoints(s.diff) })));

// ---------------------------------------------------------------- widths

const breakText = (p) => {
  const nm = (s, n) => (s ? q(short(s, n)) : 'a control');
  switch (p.kind) {
    case 'sideways': return `the page scrolls sideways by ${p.px}px`;
    case 'cut': return `${nm(p.label, 40)} runs ${p.px}px off the right edge`;
    case 'overlap': return `${nm(p.label, 30)} and ${nm(p.other, 30)} overlap`;
    case 'clipped': return `${nm(p.label, 40)} is cut off`;
    default: return p.kind;
  }
};

// A screen narrowed width by width in both versions. Only widths where the new
// one gained a problem are findings; one already broken before is not news.
function widthsSection(list, images, cfg) {
  const worse = list.filter((r) => r.worse.length);
  const better = list.filter((r) => !r.worse.length && r.better.length);
  const same = list.length - worse.length - better.length;
  const name = (r) => (r.state && r.state !== 'Default' ? `${r.screen} · ${r.state}` : r.screen);
  const checks = [];
  const cards = worse.map((r, i) => {
    const first = r.worse[0];
    const says = first.problems.slice(0, 4).map(breakText);
    const more = r.worse.slice(1).map((x) => `${x.w}px`);
    checks.push([`${name(r)} at ${first.w}px wide`, `${says[0].replace(/^./, (c) => c.toUpperCase())}. Check it in a narrow window.`]);
    const cell = (x) => `<div class="wcell${x.after > x.before ? ' worse' : (x.after < x.before ? ' better' : '')}${x.w === first.w ? ' first' : ''}">`
      + `<span class="ww">${x.w}</span><i class="${x.before ? 'bad' : 'ok'}" title="${esc(cfg.__beforeLabel)}: ${x.before ? `${plural(x.before, 'problem')}` : 'fine'}"></i>`
      + `<i class="${x.after ? 'bad' : 'ok'}" title="${esc(cfg.__afterLabel)}: ${x.after ? `${plural(x.after, 'problem')}` : 'fine'}"></i></div>`;
    const b = r.shots.before[first.w]; const a = r.shots.after[first.w];
    const bKey = b ? images.id(b.file) : null; const aKey = a ? images.id(a.file) : null;
    const W = Math.max((a && a.size && a.size.w) || 0, (b && b.size && b.size.w) || 0) || first.w;
    const H = Math.max((a && a.size && a.size.h) || 0, (b && b.size && b.size.h) || 0);
    const fig = (key, sh, side, lbl) => `<figure><figcaption><span class="tag ${side}">${esc(lbl)}</span></figcaption>`
      + (key ? `<div class="shotwrap" style="max-width:${(sh.size && sh.size.w) || first.w}px">${img(key, { cls: 'zoomable', size: sh.size, side, alt: lbl })}</div>` : '<div class="missing">not photographed</div>')
      + '</figure>';
    return `<section class="screen wscreen lvl-behaviour" id="w${i + 1}">
      <header class="screen-head"><div class="num">W${i + 1}</div><div class="head-main">
        <div class="head-badges"><span class="badge lvl-behaviour">Breaks when narrower</span></div>
        <h2>${esc(name(r))}</h2><p class="sub">Narrowed from ${r.from}px</p></div></header>
      <ul class="points"><li class="tone-warn">At ${first.w}px wide, ${esc(andList(says))}.</li>
        ${more.length ? `<li class="tone-warn">Also new at ${esc(andList(more))} wide.</li>` : ''}</ul>
      <div class="wstrip-wrap"><div class="wlegend"><span><i class="ok"></i>fine</span><span><i class="bad"></i>a problem</span><span class="dim">top: ${esc(cfg.__beforeLabel)} · bottom: ${esc(cfg.__afterLabel)}</span></div>
        <div class="wstrip">${r.strip.map(cell).join('')}</div></div>
      ${aKey || bKey ? `<div class="viewer" data-title="${esc(`${name(r)} · ${first.w}px wide`)}" data-w="${W}" data-h="${H}" data-before="${bKey || ''}" data-after="${aKey || ''}" data-diff="">
        <div class="views"><div class="view side on">${fig(bKey, b, 'before', cfg.__beforeLabel)}${fig(aKey, a, 'after', cfg.__afterLabel)}</div></div></div>` : ''}
    </section>`;
  });
  const html = `<section class="block divider" id="widths">
    <div class="block-head"><h2>Narrow screens</h2>
    <p class="lede">Each screen was narrowed step by step in both versions, watching for sideways scrolling, controls running off the edge, controls on top of each other and words cut off. Only problems that were not there at full width count.</p>
    <p class="fine">${[worse.length ? `${plural(worse.length, 'screen')} now break${worse.length === 1 ? 's' : ''} at a width where ${worse.length === 1 ? 'it' : 'they'} used to hold` : 'No screen breaks at a width where it used to hold',
      better.length ? `${better.length} hold${better.length === 1 ? 's' : ''} up better than before: ${better.map((r) => esc(name(r))).join(', ')}` : '',
      same ? `${plural(same, 'screen')} behave${same === 1 ? 's' : ''} the same at every width` : ''].filter(Boolean).join('. ')}.</p>
  </section>${cards.join('\n')}`;
  return { html, checks, worse: worse.length };
}

// --------------------------------------------------------------- document

function verdictOf(counts, changed, total, flowsChanged) {
  if (!changed && !flowsChanged) return { tone: 'same', line: 'Nothing changed on screen.', sub: `All ${plural(total, 'screen')} look and work the same in both versions.` };
  if (counts.broken) return { tone: 'broken', line: `${plural(counts.broken, 'screen')} stopped working. Start there.` };
  if (counts.attention) return { tone: 'attention', line: `${plural(counts.attention, 'screen')} need${counts.attention === 1 ? 's' : ''} attention before this ships.` };
  if (counts.behaviour) return { tone: 'behaviour', line: `Nothing broke. ${plural(counts.behaviour, 'screen')} work${counts.behaviour === 1 ? 's' : ''} differently — worth clicking through.` };
  if (!changed) return { tone: 'behaviour', line: 'The screens are the same, but a path through them changed.' };
  return { tone: 'look', line: 'Only the look changed. Nothing broke, and nothing works differently.' };
}

// Overview card: the picture opens on the part that changed.
function card(g, images, cfg) {
  const s = g.items[0];
  const shot = (s.after && s.after.file && s.after.ok !== false ? s.after : null) || s.before;
  const key = shot && shot.file ? images.id(shot.file) : null;
  const size = shot && shot.size;
  const band = size ? focusBand(s.diff, [s.before && s.before.size, s.after && s.after.size]) : null;
  const y = band && size && size.h ? Math.round(((band.y + band.h / 2) / size.h) * 100) : 0;
  const summary = g.points.slice(0, 2).map((p) => p.text).join(' ');
  const maxPx = Math.max(...g.items.map((x) => (x.diff.pixels ? x.diff.pixels.percent : 0)));
  const sub = g.shared ? 'One component, changed once' : [g.state && g.state !== 'Default' ? g.state : '', g.items.map((x) => x.diff.viewport).join(', ')].filter(Boolean).join(' · ');
  return `<a class="card lvl-${g.level}" href="#${esc(g.id)}" data-level="${g.level}">
    <div class="thumb">${key ? img(key, { alt: '' }).replace('<img ', `<img style="object-position:50% ${y}%" `) : '<div class="missing">no picture</div>'}</div>
    <div class="card-body">
      <div class="card-top">${badge(g.level)}${maxPx ? `<span class="card-px">${maxPx}%</span>` : ''}</div>
      <h3>${esc(g.screen)}</h3>
      <p class="card-sub">${esc(sub)}</p>
      <p class="card-sum">${esc(summary.length > 150 ? `${summary.slice(0, 150).replace(/\s+\S*$/, '')}…` : summary)}</p>
    </div>
  </a>`;
}

function render(model, cfg) {
  const images = imageStore();

  cfg.__beforeLabel = model.before.label;
  cfg.__afterLabel = model.after.label;

  // One section per screen and state, holding every size it was captured at.
  const byKey = new Map();
  for (const s of model.shots) {
    const k = groupKey(s.diff);
    if (!byKey.has(k)) byKey.set(k, { screen: s.diff.screen, state: s.diff.state, note: s.diff.note, items: [] });
    byKey.get(k).items.push(s);
  }
  const all = [...byKey.values()];
  const isChanged = (s) => s.diff.total > 0 || s.diff.headline;
  const changedAll = all
    .map((g) => ({ ...g, items: g.items.filter(isChanged) }))
    .filter((g) => g.items.length);
  const changedKeys = new Set(changedAll.map((g) => groupKey(g.items[0].diff)));
  const unchanged = all.filter((g) => !changedKeys.has(groupKey(g.items[0].diff)));
  // Screens the quick look found identical, and so never captured.
  const captured = new Set(all.map((g) => groupKey(g.items[0].diff)));
  const quick = [];
  for (const s of model.skipped || []) {
    const k = groupKey(s);
    if (!captured.has(k) && !quick.some((x) => groupKey(x) === k)) quick.push({ screen: s.screen, state: s.state });
  }
  const identical = [...unchanged, ...quick];
  const totalScreens = all.length + quick.length;

  const { shared, clusters } = sharedClusters(changedAll);
  const label = (g) => (g.state && g.state !== 'Default' ? `${g.screen} · ${g.state}` : g.screen);

  // Each screen keeps only what is particular to it. One whose every change is
  // shared is named under the shared change and gets no section of its own.
  // A screen's level counts everything on it, shared changes included, so its
  // badge, the filter and the verdict always agree.
  const fullLevel = (g) => {
    const kept = Math.min(...g.items.map((s) => (s.diff.kept === undefined ? 1 : s.diff.kept)));
    const rebuilt = g.items.some((s) => s.diff.redesigned);
    const items = g.items.map((s) => (rebuilt && !s.diff.headline ? { ...s, diff: { ...s.diff, redesigned: true, kept } } : s));
    return levelOf(items, pointsOf(items));
  };

  const changed = changedAll
    .map((g, gi) => {
      // Redesigned or not is a verdict on the screen, not on one size of it: a
      // layout that just clears the bar on desktop and misses it on mobile is
      // the same redesign.
      const kept = Math.min(...g.items.map((s) => (s.diff.kept === undefined ? 1 : s.diff.kept)));
      const rebuilt = g.items.some((s) => s.diff.redesigned);
      const items = g.items
        .map((s) => ({ ...s, full: s.diff, diff: restrict(s.diff, (fp) => !shared.has(fp), rebuilt && !s.diff.headline ? { redesigned: true, kept } : {}) }))
        .filter(isChanged);
      const severity = Math.max(0, ...items.map((s) => (s.diff.headline && !s.diff.unreadable ? 1e6 : s.diff.severity || 0)));
      const sharedIn = clusters.map((c, ci) => (c.where.has(gi) ? ci : -1)).filter((ci) => ci > -1);
      const points = pointsOf(items);
      return { ...g, gi, items, severity, sharedIn, points, level: fullLevel(g), kinds: kindsOf(items), redesigned: items.some((s) => s.diff.redesigned) };
    })
    .filter((g) => g.items.length)
    // Worst first, so the reader meets the screens in the order they should
    // look at them.
    .sort((x, y) => LEVEL_ORDER.indexOf(x.level) - LEVEL_ORDER.indexOf(y.level) || y.severity - x.severity);
  changed.forEach((g, i) => { g.id = `s${i + 1}`; });
  const sectionOf = new Map(changed.map((g) => [g.gi, g]));

  const sharedGroups = clusters.map((c, ci) => {
    // Shown on the screen that has the most of this change.
    const host = [...c.where].map((gi) => changedAll[gi])
      .sort((a, b) => b.items.reduce((n, s) => n + [...fingerprintsOf(s.diff)].filter((f) => c.fps.has(f)).length, 0)
        - a.items.reduce((n, s) => n + [...fingerprintsOf(s.diff)].filter((f) => c.fps.has(f)).length, 0))[0];
    // "Redesigned the same way" only when it is true of every screen named.
    const allRedesigned = [...c.where].every((gi) => changedAll[gi].items.some((s) => s.diff.redesigned));
    const items = host.items
      .map((s) => ({ ...s, full: null, diff: restrict(s.diff, (fp) => c.fps.has(fp), { redesigned: allRedesigned, sharedRedesign: allRedesigned, reach: null, shifted: null, repeats: [], forms: [], resorted: 0 }) }))
      .filter(isChanged);
    // The state only where two entries would otherwise read the same.
    const twice = new Set([...c.where].map((gi) => changedAll[gi].screen).filter((n, i, a) => a.indexOf(n) !== i));
    // "Account settings — " ten times over is said once.
    const lead = /^(.+? — )/.exec(changedAll[[...c.where][0]].screen);
    const prefix = lead && [...c.where].every((gi) => changedAll[gi].screen.startsWith(lead[1])) ? lead[1] : '';
    const name = (g) => (twice.has(g.screen) ? label(g) : g.screen).slice(prefix.length);
    const screens = [...c.where].sort((a, b) => a - b).map((gi) => {
      const g = changedAll[gi]; const own = sectionOf.get(gi);
      return own ? `<a href="#${own.id}">${esc(name(g))}</a>` : esc(name(g));
    });
    const points = pointsOf(items);
    return {
      shared: true, ci,
      screen: `Shared by ${c.where.size} screens`,
      subHtml: `${prefix ? `${esc(prefix.replace(/ — $/, ''))}: ` : ''}${screens.join(', ')} · pictured: ${esc(name(host))}`,
      state: '', items, points, level: levelOf(items, points), kinds: kindsOf(items), where: c.where,
      severity: Math.max(0, ...items.map((s) => s.diff.severity || 0)),
    };
  }).filter((g) => g.items.length);
  // Numbered after the empty ones are dropped, so S1, S2, S3 has no gaps.
  sharedGroups.forEach((g, i) => { g.id = `c${i + 1}`; g.num = `S${i + 1}`; });

  for (const g of changed) {
    if (!g.sharedIn.length) continue;
    const links = g.sharedIn.map((ci) => sharedGroups.find((x) => x.ci === ci)).filter(Boolean)
      .map((x) => `<a href="#${x.id}">${esc(x.num)}</a>`);
    if (!links.length) continue;
    // The badge counts the shared changes too; say so when they are what set it.
    const own = levelOf(g.items, g.points);
    const why = LEVEL_ORDER.indexOf(g.level) < LEVEL_ORDER.indexOf(own) ? ` Those are why it is marked “${LEVELS[g.level].name}”.` : '';
    g.alsoHtml = `Also has the changes shared with other screens in ${links.join(', ')}.${why}`;
  }

  // The verdict counts every screen that changed, by everything that changed
  // on it — shared changes included — so a screen is never counted as calmer
  // than it is because its worst change was described elsewhere.
  const counts = Object.fromEntries(LEVEL_ORDER.map((l) => [l, 0]));
  for (const g of changedAll) counts[fullLevel(g)]++;

  const vpNames = [...new Set(model.shots.map((s) => s.diff.viewport))];
  const flowsChanged = model.flows.filter((f) => f.changed).length;
  const flowsUnwalked = model.flows.filter((f) => f.inconclusive).length;

  const checks = [...sharedGroups, ...changed].flatMap(checksFor);
  for (const f of model.flows.filter((x) => x.changed || x.inconclusive)) checks.push([f.name, f.headline]);
  const narrow = model.widths ? widthsSection(model.widths, images, cfg) : null;
  if (narrow) checks.push(...narrow.checks);

  const verdict = verdictOf(counts, changedAll.length, totalScreens, flowsChanged);
  const segs = [...LEVEL_ORDER.map((l) => [l, counts[l]]), ['same', identical.length]].filter(([, n]) => n);
  const segName = (l) => (l === 'same' ? 'Identical' : LEVELS[l].name);
  const bar = `<div class="bar" role="img" aria-label="${esc(segs.map(([l, n]) => `${segName(l)}: ${n}`).join(', '))}">`
    + segs.map(([l, n]) => `<span class="seg-${l}" style="flex:${n}" title="${esc(segName(l))}: ${n}"></span>`).join('') + '</div>'
    + `<ul class="bar-legend">${segs.map(([l, n]) => `<li><i class="dot lvl-${l}"></i>${esc(segName(l))} <b>${n}</b></li>`).join('')}</ul>`;

  const cards = [...sharedGroups, ...changed].map((g) => card(g, images, cfg));

  const nav = [
    ['overview', 'Overview'],
    sharedGroups.length && ['shared', 'Shared'],
    changed.length && ['screens', 'Screens'],
    model.flows.length && ['paths', 'Paths'],
    narrow && ['widths', 'Narrow screens'],
    checks.length && ['checks', 'To check'],
    ['method', 'How it was compared'],
  ].filter(Boolean);

  const style = fs.readFileSync(path.join(__dirname, '..', 'templates', 'report.css'), 'utf8');
  const script = fs.readFileSync(path.join(__dirname, '..', 'templates', 'report.js'), 'utf8');

  const body = `
<nav class="topbar" aria-label="Report sections">
  <div class="topbar-in">
    <a class="brand" href="#overview">${esc(model.product || model.title)}</a>
    <div class="nav-links">${nav.map(([id, t]) => `<a href="#${id}">${esc(t)}</a>`).join('')}</div>
    ${changed.length + model.flows.length > 1 ? '<span class="keys"><kbd>n</kbd><kbd>p</kbd> next / previous</span>' : ''}
    <a class="runs-link" href="../index.html">All runs</a>
  </div>
</nav>

<header class="hero" id="overview">
  ${model.product && !String(model.title).startsWith(model.product) ? `<p class="eyebrow">${esc(model.product)}</p>` : ''}
  <h1>${esc(model.title)}</h1>
  <p class="tagline">${esc(model.subtitle)}</p>
  <div class="versions">
    <span class="tag before">${esc(model.before.label)}</span><span class="vs">compared with</span><span class="tag after">${esc(model.after.label)}</span>
    ${model.mode ? `<span class="pill info">${esc(model.mode)}</span>` : ''}
    <span class="stamp">${esc(model.generatedAt)}</span>
  </div>

  <div class="verdict v-${verdict.tone}">
    <p class="verdict-line">${esc(verdict.line)}</p>
    <p class="verdict-sub">${esc(verdict.sub || [
      `${changedAll.length} of ${plural(totalScreens, 'screen')} changed`,
      identical.length ? `${identical.length} identical` : '',
      vpNames.length > 1 ? `each at ${andList(vpNames)} size` : '',
      model.flows.length ? `${flowsChanged} of ${plural(model.flows.length, 'path')} changed${flowsUnwalked ? `, ${flowsUnwalked} not compared` : ''}` : '',
      narrow && narrow.worse ? `${plural(narrow.worse, 'screen')} break${narrow.worse === 1 ? 's' : ''} when narrower` : '',
    ].filter(Boolean).join(' · '))}</p>
    ${totalScreens ? bar : ''}
  </div>

  <div class="stats">
    <div><span class="v">${totalScreens}</span><span class="k">screens compared</span></div>
    <div><span class="v">${changedAll.length}</span><span class="k">changed</span></div>
    ${sharedGroups.length ? `<div><span class="v">${sharedGroups.length}</span><span class="k">shared changes</span></div>` : ''}
    ${model.flows.length ? `<div><span class="v">${flowsChanged}<small>/${model.flows.length}</small></span><span class="k">paths changed</span></div>` : ''}
    ${narrow ? `<div><span class="v">${narrow.worse}</span><span class="k">break when narrower</span></div>` : ''}
    <div><span class="v">${checks.length}</span><span class="k">worth a human look</span></div>
  </div>
</header>

<main>
${cards.length ? `<section class="block" aria-labelledby="h-overview">
  <div class="block-head"><h2 id="h-overview">What changed</h2><p class="lede">Worst first. Each card opens its screen below.</p></div>
  <div class="cards">${cards.join('')}</div>
  ${identical.length ? `<details class="same-list"><summary>${plural(identical.length, 'screen')} identical in both versions</summary>
    <ul>${identical.map((g) => `<li>${esc(label(g))}</li>`).join('')}</ul>
    ${quick.length ? `<p class="fine">${plural(quick.length, 'was', 'were')} checked by a quick look and not photographed: same words, boxes and styles on both sides.</p>` : ''}</details>` : ''}
</section>` : `<section class="block"><div class="block-head"><h2>What changed</h2></div><p class="lede">No screen changed.</p>
  ${identical.length ? `<details class="same-list"><summary>${plural(identical.length, 'screen')} identical in both versions</summary><ul>${identical.map((g) => `<li>${esc(label(g))}</li>`).join('')}</ul></details>` : ''}</section>`}

${sharedGroups.length ? `<section class="block divider" id="shared">
  <div class="block-head"><h2>Shared changes</h2>
  <p class="lede">Changes that turn up on several screens — usually one component, changed once. Each is described here once, with distances measured on the screen pictured, and left out of the screens below.</p></div>
</section>
${sharedGroups.map((g, i) => groupSection(g, images, cfg, i + 1)).join('\n')}` : ''}

${changed.length ? `<section class="block divider" id="screens">
  <div class="block-head"><h2>Screen by screen</h2>
  <p class="lede">Worst first. Click any picture to zoom in; press <kbd>n</kbd> and <kbd>p</kbd> to step between screens.</p></div>
  ${filterBar(changed)}
</section>` : ''}
${changed.map((g, i) => groupSection(g, images, cfg, i + 1)).join('\n')}

${model.flows.length ? `<section class="block divider" id="paths">
  <div class="block-head"><h2>Paths</h2>
  <p class="lede">Each path was clicked through in both versions. A path is the same if it passes the same screens in the same order.</p></div>
</section>
${model.flows.map((f, i) => flowSection(f, images, cfg, i + 1)).join('\n')}` : ''}

${narrow ? narrow.html : ''}

${checks.length ? `<section class="block checks" id="checks">
  <div class="block-head"><h2>Worth a human look</h2>
  <p class="lede">Generated from the changes above — the ones a picture cannot settle.</p></div>
  <ul class="checklist">${checks.map((c) => `<li><span class="where">${esc(c[0])}</span><span class="why">${esc(c[1])}</span></li>`).join('')}</ul>
</section>` : ''}

<section class="block method" id="method">
  <div class="block-head"><h2>How this was compared</h2>
  <p class="lede">Both columns are the real application, driven by a browser. Nothing here is a mock-up, and nothing here was written by hand.</p></div>
  <table class="t">
    <thead><tr><th>Column</th><th>What it is</th><th>Where it ran</th></tr></thead>
    <tbody>
      <tr><td class="strong"><span class="tag before">${esc(model.before.label)}</span></td><td>${esc(model.before.how)}</td><td class="mono">${esc(model.before.url)}</td></tr>
      <tr><td class="strong"><span class="tag after">${esc(model.after.label)}</span></td><td>${esc(model.after.how)}</td><td class="mono">${esc(model.after.url)}</td></tr>
    </tbody>
  </table>
  <p class="fine">Each screen was opened in both versions at the same size, with animations off and a fixed clock, then measured element by element. Distances are in screen pixels at ${esc(model.viewportNote)}. Times of day, relative times and regions that change on their own were left out of the comparison so they cannot register as a change. Things that only moved to make room for another change are counted, not listed.</p>
  <p class="fine"><b>Impact</b> is read off the findings: <b>Broken</b> — the screen no longer opens; <b>Needs attention</b> — something left the screen, got harder to read, or gained an accessibility problem; <b>Works differently</b> — controls, forms, keyboard order or how text fits changed; <b>Looks different</b> — appearance, wording and layout only.</p>
  ${model.screensSource ? `<p class="fine">${esc(model.screensSource)}</p>` : ''}
  ${model.dataNote ? `<p class="callout">${esc(model.dataNote)}</p>` : ''}
</section>
</main>

<footer class="foot">
  <span>${esc(model.title)}</span>
  <span>${esc(model.generatedAt)}</span>
</footer>`;

  if (images.bytes() > 150e6) warn(`the report embeds ${Math.round(images.bytes() / 1e6)}MB of images — consider fewer viewports or screens`);

  // What the page of all runs shows for this one.
  const summary = {
    before: { label: model.before.label }, after: { label: model.after.label }, mode: model.mode || null,
    line: verdict.line, tone: verdict.tone, counts, screens: totalScreens, changed: changedAll.length,
    identical: identical.length, flows: { total: model.flows.length, changed: flowsChanged },
    widths: narrow ? narrow.worse : 0,
  };

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${esc(model.title)}</title>
<style>${style}</style>
</head><body>
${body}
<script type="application/json" id="img-store">${images.json()}</script>
<script>${script}</script>
</body></html>`;
  return { html, summary };
}

function write(model, cfg, outDir) {
  mkdirp(outDir);
  const { html, summary } = render(model, cfg);
  const file = path.join(outDir, 'report.html');
  fs.writeFileSync(file, html);
  fs.writeFileSync(path.join(outDir, 'verdict.json'), JSON.stringify(summary, null, 2));
  return file;
}

module.exports = { render, write, imageFiles };
