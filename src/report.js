'use strict';
const fs = require('fs');
const path = require('path');
const { mkdirp, round, warn } = require('./util');

const esc = (s) => String(s === undefined || s === null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const dataUri = (file) => {
  try { return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`; }
  catch (e) { return null; }
};

const plural = (n, s, p) => `${n} ${n === 1 ? s : (p || s + 's')}`;

function swatch(hexish) {
  if (!hexish) return '';
  const c = String(hexish).split(' ')[0];
  if (!/^#[0-9a-f]{6}$/i.test(c)) return '';
  return `<span class="sw" style="background:${c}"></span>`;
}

function valueCell(prop, from, to, colour) {
  return `<td class="val"><span class="was">${swatch(colour && colour.from)}${esc(from)}</span>`
    + `<span class="arrow">→</span><span class="now">${swatch(colour && colour.to)}${esc(to)}</span></td>`;
}

// Only offered where there is something to filter: one viewport and one kind
// of change is a toolbar that can only ever hide everything.
function filterBar(changed) {
  const vps = [...new Set(changed.map((s) => s.diff.viewport))];
  const kinds = [...new Set(changed.flatMap((s) => Object.entries(s.diff.counts).filter(([, v]) => v).map(([k]) => k)))];
  const NAME = {
    barriers: 'barriers', fit: 'no longer fits', removed: 'gone', added: 'new', moved: 'moved', resized: 'resized',
    restyled: 'appearance', text: 'wording', controls: 'controls', contrast: 'readability',
    reordered: 'order', lists: 'rows', forms: 'submitting', picture: 'picture', reach: 'reach',
  };
  if (vps.length < 2 && kinds.length < 2) return '';
  const chip = (g, v, label) => `<button class="fchip" data-group="${esc(g)}" data-value="${esc(v)}">${esc(label)}</button>`;
  const groups = [];
  if (vps.length > 1) groups.push(`<div class="fgroup">${vps.map((v) => chip('viewport', v, v)).join('')}</div>`);
  if (kinds.length > 1) groups.push(`<div class="fgroup">${kinds.map((k) => chip('kind', k, NAME[k] || k)).join('')}</div>`);
  return `<div class="filters no-print" role="group" aria-label="Filter the screens below">${groups.join('')}`
    + `<button class="fclear" hidden>Show everything</button></div>`;
}

function table(headers, rows, cls = '') {
  if (!rows.length) return '';
  return `<table class="t ${cls}"><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>`
    + `<tbody>${rows.join('')}</tbody></table>`;
}

// --------------------------------------------------------------- markers

function markerSvg(d, side, size) {
  if (!size || !size.w) return '';
  const parts = [];
  const box = (b, cls, label) => {
    if (!b || b.w < 1) return;
    parts.push(`<g class="mk ${cls}"><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="2"></rect>`
      + (label ? `<text x="${b.x + 3}" y="${Math.max(10, b.y - 3)}">${esc(label)}</text>` : '') + '</g>');
  };

  if (side === 'after') {
    d.added.forEach((e) => box(e.box, 'added', 'new'));
    d.resized.forEach((e) => box(e.to, 'resized', `${e.dw >= 0 ? '+' : ''}${e.dw}×${e.dh >= 0 ? '+' : ''}${e.dh}`));
    d.moved.forEach((e) => {
      box(e.to, 'moved', `${e.dx >= 0 ? '+' : ''}${e.dx}, ${e.dy >= 0 ? '+' : ''}${e.dy}`);
      // Ghost of where it used to sit, plus the line between the two.
      parts.push(`<g class="mk ghost"><rect x="${e.from.x}" y="${e.from.y}" width="${e.from.w}" height="${e.from.h}" rx="2"></rect></g>`);
      const x1 = e.from.x + e.from.w / 2, y1 = e.from.y + e.from.h / 2;
      const x2 = e.to.x + e.to.w / 2, y2 = e.to.y + e.to.h / 2;
      parts.push(`<g class="mk lead"><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" marker-end="url(#ar)"></line></g>`);
    });
  } else {
    d.removed.forEach((e) => box(e.box, 'removed', 'gone'));
    d.moved.forEach((e) => box(e.from, 'ghost', ''));
  }

  if (!parts.length) return '';
  return `<svg class="markers" viewBox="0 0 ${size.w} ${size.h}" preserveAspectRatio="none" aria-hidden="true">`
    + `<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`
    + `<path d="M0,0 L10,5 L0,10 z" fill="#B45309"></path></marker></defs>${parts.join('')}</svg>`;
}

// --------------------------------------------------------------- sections

function shotSection(d, shots, images, cfg, idx) {
  const b = shots.before, a = shots.after;
  const bImg = b && b.file ? images.get(b.file) : null;
  const aImg = a && a.file ? images.get(a.file) : null;
  const oImg = d.pixels && d.pixels.file ? images.get(d.pixels.file) : null;
  const size = (a && a.size) || (b && b.size) || null;

  const rows = [];

  if (d.availability && d.headline) {
    rows.push(`<p class="callout ${d.unreadable ? '' : 'danger'}">${esc(d.headline)}`
      + `<span class="fine" style="display:block;margin-top:6px">`
      + `${esc(cfg.__beforeLabel)}: ${esc(d.availability.before)} · ${esc(cfg.__afterLabel)}: ${esc(d.availability.after)}</span></p>`);
  }

  const summaryBits = [];
  if (d.counts.added) summaryBits.push(plural(d.counts.added, 'new element'));
  if (d.counts.removed) summaryBits.push(plural(d.counts.removed, 'element') + ' removed');
  if (d.counts.moved) summaryBits.push(plural(d.counts.moved, 'element') + ' moved');
  if (d.counts.resized) summaryBits.push(plural(d.counts.resized, 'element') + ' resized');
  if (d.counts.restyled) summaryBits.push(plural(d.counts.restyled, 'element') + ' restyled');
  if (d.counts.text) summaryBits.push(plural(d.counts.text, 'wording change'));
  if (d.counts.controls) summaryBits.push(plural(d.counts.controls, 'control change'));
  if (d.counts.reordered) summaryBits.push('reading order changed');
  if (d.counts.lists) summaryBits.push(plural(d.counts.lists, 'list') + ' a different length');
  if (d.reach) {
    if (d.reach.nowScrolls) summaryBits.push('now needs scrolling');
    else if (d.reach.noLongerScrolls) summaryBits.push('no longer needs scrolling');
    else if (d.reach.grew) summaryBits.push(`${d.reach.grew > 0 ? 'taller' : 'shorter'} by ${Math.abs(d.reach.grew)}px overall`);
  }
  if (d.counts.contrast) summaryBits.push(plural(d.counts.contrast, 'readability regression'));
  if (d.counts.forms) summaryBits.push('validation changed');

  const pix = d.pixels
    ? `<span class="pill">${d.pixels.percent}% of the shared area differs</span>`
      + (d.pixels.sizeChanged ? `<span class="pill">${d.pixels.beforeSize.h}px tall → ${d.pixels.afterSize.h}px</span>` : '')
    : '';

  // Both columns show the card in full, which is the only way to compare them.
  // Say plainly how much of it a person actually meets at this size.
  const shown = (a && a.scroll) || (b && b.scroll);
  const reachNote = shown && shown.scrolled
    ? `<p class="fine">Shown in full. On a ${esc(d.viewport)} screen a person sees the top `
      + `${b && b.scroll ? b.scroll.visible : shown.visible}px of `
      + `${b && b.scroll ? b.scroll.full : shown.full}px before scrolling`
      + (a && a.scroll ? `, and ${a.scroll.visible}px of ${a.scroll.full}px in the new version` : '')
      + `.</p>`
    : '';

  const html = [];
  const kinds = Object.entries(d.counts).filter(([, v]) => v).map(([k]) => k).join(' ');
  html.push(`<section class="screen" id="s${idx}" data-viewport="${esc(d.viewport)}" data-kinds="${esc(kinds)}${d.headline ? ' broken' : ''}">`);
  html.push(`<header class="screen-head">
    <div class="num">${String(idx).padStart(2, '0')}</div>
    <div>
      <h2>${esc(d.screen)}</h2>
      <p class="sub">${esc(d.state)} · ${esc(d.viewport)}${d.note ? ` · ${esc(d.note)}` : ''}</p>
    </div>
    <div class="chips">${pix}</div>
  </header>`);

  if (summaryBits.length) html.push(`<p class="lede">${esc(summaryBits.join(' · '))}.</p>`);
  else if (!d.headline) html.push(`<p class="lede quiet">Nothing measurable changed on this screen.</p>`);
  html.push(rows.join(''));

  if (bImg || aImg) {
    html.push(`<div class="viewer" data-size="${size ? `${size.w}x${size.h}` : ''}">
      <div class="viewer-tabs no-print">
        <button class="vt on" data-view="side">Side by side</button>
        <button class="vt" data-view="slide">Slide</button>
        <button class="vt" data-view="diff">Difference</button>
        <label class="mk-toggle"><input type="checkbox" class="mkchk" checked> Markers</label>
      </div>
      <div class="views">
        <div class="view side on">
          <figure><figcaption>${esc(cfg.__beforeLabel)}</figcaption>
            <div class="shotwrap">${bImg ? `<img src="${bImg}" alt="">` : '<div class="missing">not captured</div>'}${markerSvg(d, 'before', b && b.size)}</div></figure>
          <figure><figcaption>${esc(cfg.__afterLabel)}</figcaption>
            <div class="shotwrap">${aImg ? `<img src="${aImg}" alt="">` : '<div class="missing">not captured</div>'}${markerSvg(d, 'after', a && a.size)}</div></figure>
        </div>
        <div class="view slide no-print">
          <div class="onion" style="--pos:50%">
            <div class="shotwrap base">${aImg ? `<img src="${aImg}" alt="">` : ''}${markerSvg(d, 'after', a && a.size)}</div>
            <div class="shotwrap top">${bImg ? `<img src="${bImg}" alt="">` : ''}</div>
            <input type="range" min="0" max="100" value="50" class="slider" aria-label="Slide between the two versions">
            <span class="edge"></span>
          </div>
          <p class="hint">Left of the handle: ${esc(cfg.__beforeLabel)}. Right: ${esc(cfg.__afterLabel)}.</p>
        </div>
        <div class="view diff no-print">
          ${oImg ? `<div class="shotwrap"><img src="${oImg}" alt=""></div>` : '<p class="hint">No difference image.</p>'}
          <p class="hint">Pink marks every pixel that differs. Blue marks area that exists in only one of the two — where one card is taller, that is extra content, not a change.</p>
        </div>
      </div>
    </div>
    ${reachNote}`);
  } else if (reachNote) {
    html.push(reachNote);
  }

  const t = [];

  if (d.a11y && d.a11y.introduced.length) t.push(`<h3>New barriers to using this screen</h3>`
    + table(['Problem', 'Elements failing', 'Severity', 'For example'], d.a11y.introduced.slice(0, 20).map((v) =>
      `<tr><td>${esc(v.help)}</td>`
      + `<td class="val"><span class="was">${v.was}</span><span class="arrow">→</span><span class="now">${v.now}</span></td>`
      + `<td>${esc(v.impact)}</td>`
      + `<td>${esc((v.examples.find((n) => n.label) || v.examples[0] || {}).label || '—')}</td></tr>`)));

  if (d.fit.length) t.push(`<h3>Text that no longer fits</h3>` + table(['What', 'What happened'],
    d.fit.slice(0, 40).map((e) => `<tr><td>${esc(e.label)}</td><td>${esc(e.says.join('; '))}</td></tr>`)));

  if (d.added.length) t.push(`<h3>Now on the screen</h3>` + table(['What', 'Kind', 'Position'],
    d.added.map((e) => `<tr><td>${esc(e.label)}</td><td class="dim">${esc(e.role)}</td><td class="num-cell">${e.box.x}, ${e.box.y}</td></tr>`)));

  if (d.removed.length) t.push(`<h3>No longer on the screen</h3>` + table(['What', 'Kind', 'Was at'],
    d.removed.map((e) => `<tr><td>${esc(e.label)}</td><td class="dim">${esc(e.role)}</td><td class="num-cell">${e.box.x}, ${e.box.y}</td></tr>`)));

  if (d.moved.length) t.push(`<h3>Moved</h3>` + table(['What', 'From', 'To', 'Shift'],
    d.moved.slice(0, 60).map((e) => `<tr><td>${esc(e.label)}</td>`
      + `<td class="num-cell">${e.from.x}, ${e.from.y}</td><td class="num-cell">${e.to.x}, ${e.to.y}</td>`
      + `<td class="num-cell strong">${e.dx ? `${e.dx > 0 ? 'right' : 'left'} ${Math.abs(e.dx)}px` : ''}${e.dx && e.dy ? ', ' : ''}${e.dy ? `${e.dy > 0 ? 'down' : 'up'} ${Math.abs(e.dy)}px` : ''}</td></tr>`)));

  if (d.resized.length) t.push(`<h3>Resized</h3>` + table(['What', 'Was', 'Now', 'Change'],
    d.resized.slice(0, 60).map((e) => `<tr><td>${esc(e.label)}</td>`
      + `<td class="num-cell">${e.from.w} × ${e.from.h}</td><td class="num-cell">${e.to.w} × ${e.to.h}</td>`
      + `<td class="num-cell strong">${e.dw ? `${e.dw > 0 ? '+' : ''}${e.dw} wide` : ''}${e.dw && e.dh ? ', ' : ''}${e.dh ? `${e.dh > 0 ? '+' : ''}${e.dh} tall` : ''}</td></tr>`)));

  if (d.textChanged.length) t.push(`<h3>Wording</h3>` + table(['Where', 'Change'],
    d.textChanged.slice(0, 60).map((e) => `<tr><td>${esc(e.role)}</td>${valueCell('text', e.from, e.to)}</tr>`)));

  if (d.controlState.length || d.options.length) {
    const rowsC = d.controlState.map((e) => {
      const label = { disabled: 'Available to use', required: 'Required', readOnly: 'Read-only', checked: 'Selected', destination: 'Goes to' }[e.property] || e.property;
      const fmt = (v) => (e.property === 'disabled' ? (v ? 'no' : 'yes') : String(v));
      return `<tr><td>${esc(e.label)}</td><td class="dim">${esc(label)}</td>${valueCell(e.property, fmt(e.from), fmt(e.to))}</tr>`;
    }).concat(d.options.map((e) => `<tr><td>${esc(e.label)}</td><td class="dim">Choices</td>`
      + `<td class="val">${e.added.length ? `<span class="now">+ ${esc(e.added.join(', '))}</span>` : ''}`
      + `${e.removed.length ? `<span class="was">− ${esc(e.removed.join(', '))}</span>` : ''}</td></tr>`));
    t.push(`<h3>Controls</h3>` + table(['Control', 'Property', 'Change'], rowsC));
  }

  if (d.repeats.length) t.push(`<h3>Repeating rows</h3>` + table(['List', 'Was', 'Now'],
    d.repeats.slice(0, 30).map((e) => `<tr><td>${esc(e.label)}</td>`
      + `<td class="num-cell">${e.from || 'none'}</td><td class="num-cell strong">${e.to || 'none'}</td></tr>`))
    + `<p class="hint">Rows of the same shape are counted, not listed. A different count is often different records rather than a design change.</p>`);

  if (d.reordered.length) t.push(`<h3>Order things are met in</h3>` + table(['Control', 'Was', 'Now'],
    d.reordered.slice(0, 30).map((e) => `<tr><td>${esc(e.label)}</td><td class="num-cell">${e.fromIndex}</td><td class="num-cell strong">${e.toIndex}</td></tr>`)));

  if (d.forms.length) t.push(`<h3>What happens on submit</h3>` + table(['Form', 'Change'],
    d.forms.map((e) => `<tr><td>${esc(e.form)}</td><td>`
      + (e.blocksBefore !== e.blocksAfter ? `<div>${e.blocksAfter ? 'Now blocks an empty submit.' : 'No longer blocks an empty submit.'}</div>` : '')
      + e.added.map((m) => `<div class="now">+ ${esc(m)}</div>`).join('')
      + e.removed.map((m) => `<div class="was">− ${esc(m)}</div>`).join('')
      + `</td></tr>`)));

  if (d.restyled.length) {
    // One colour swapped on fourteen elements is one decision, not fourteen
    // rows. Group by the change itself and name where it landed.
    const groups = new Map();
    for (const e of d.restyled) {
      for (const p of e.props) {
        const k = `${p.prop}|${p.from}|${p.to}`;
        if (!groups.has(k)) groups.set(k, { ...p, where: [] });
        groups.get(k).where.push(e.label);
      }
    }
    const ordered = [...groups.values()].sort((a, b) => b.where.length - a.where.length);
    const rowsS = ordered.slice(0, 40).map((g) => {
      const named = g.where.slice(0, 3).map(esc).join(', ');
      const more = g.where.length > 3 ? ` <span class="dim">and ${g.where.length - 3} more</span>` : '';
      return `<tr><td class="dim">${esc(g.label)}</td>${valueCell(g.prop, g.from, g.to, g.colour)}`
        + `<td><span class="pill">${g.where.length}</span> ${named}${more}</td></tr>`;
    });
    const hidden = ordered.length > 40 ? `<p class="hint">${ordered.length - 40} further appearance changes are not listed.</p>` : '';
    t.push(`<h3>Appearance</h3>` + table(['Property', 'Change', 'Where'], rowsS, 'styles') + hidden);
  }

  const cReg = d.contrast.filter((c) => c.regressed);
  const cAny = d.contrast.filter((c) => !c.regressed && Math.abs(c.to - c.from) > 0.3);
  if (cReg.length || cAny.length) {
    t.push(`<h3>Readability</h3>` + table(['Text', 'Contrast', 'Verdict'],
      [...cReg, ...cAny].slice(0, 30).map((e) => `<tr><td>${esc(e.label)}</td>`
        + `<td class="val"><span class="was">${e.from}:1</span><span class="arrow">→</span><span class="now">${e.to}:1</span></td>`
        + `<td>${e.regressed ? '<span class="bad">now below the readable minimum</span>' : (e.passesAfter ? 'still readable' : 'below the minimum in both')}</td></tr>`)));
  }

  if (t.length) html.push(`<div class="tables">${t.join('')}</div>`);
  html.push('</section>');
  return html.join('\n');
}

function flowSection(f, images, cfg, idx) {
  const cell = (s, cls) => {
    const img = s && s.shot ? images.get(s.shot) : null;
    return `<div class="fstep ${cls}">
      <div class="fnum">${s ? s.index : ''}</div>
      <div class="fbody"><strong>${esc(s ? s.title : '')}</strong>
        <span class="dim mono">${esc(s ? s.where : '')}</span>
        <span class="dim">${esc(s ? s.action : '')}</span></div>
      ${img ? `<div class="fshot"><img src="${img}" alt=""></div>` : ''}
    </div>`;
  };

  const rows = f.diff.map((d) => {
    if (d.type === 'same') return `<div class="frow same">${cell(d.a, '')}<div class="fmid">unchanged</div>${cell(d.b, '')}</div>`;
    if (d.type === 'add') return `<div class="frow add"><div class="fstep empty"></div><div class="fmid">new step</div>${cell(d.b, 'is-new')}</div>`;
    return `<div class="frow remove">${cell(d.a, 'is-gone')}<div class="fmid">step removed</div><div class="fstep empty"></div></div>`;
  }).join('');

  const label = (s) => (s.title && s.title !== s.where ? s.title : s.where);
  const before = f.beforeSteps.map(label);
  const after = f.afterSteps.map(label);

  return `<section class="flow" id="f${idx}">
    <header class="screen-head">
      <div class="num">${String(idx).padStart(2, '0')}</div>
      <div><h2>${esc(f.name)}</h2><p class="sub">${esc(f.description || 'Recorded path')}</p></div>
      <div class="chips">${f.inconclusive ? '<span class="pill">not compared</span>' : (f.changed ? '<span class="pill warn">path changed</span>' : '<span class="pill">path unchanged</span>')}</div>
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

// --------------------------------------------------------------- document

function render(model, cfg) {
  const images = new Map();
  let bytes = 0;
  const addImage = (f) => {
    if (!f || images.has(f)) return;
    const u = dataUri(f);
    if (u) { images.set(f, u); bytes += u.length; }
  };
  for (const s of model.shots) {
    addImage(s.before && s.before.file);
    addImage(s.after && s.after.file);
    addImage(s.diff.pixels && s.diff.pixels.file);
  }
  for (const f of model.flows) for (const s of [...f.beforeSteps, ...f.afterSteps]) addImage(s.shot);
  if (bytes > 150e6) warn(`the report embeds ${Math.round(bytes / 1e6)}MB of images — consider fewer viewports or screens`);

  cfg.__beforeLabel = model.before.label;
  cfg.__afterLabel = model.after.label;

  const changed = model.shots
    .filter((s) => s.diff.total > 0 || s.diff.headline)
    // A removed button outranks a hundred pixels of tint, so the reader meets
    // the screens in the order they should look at them.
    .sort((x, y) => (y.diff.headline ? 1e6 : y.diff.severity) - (x.diff.headline ? 1e6 : x.diff.severity));
  const unchanged = model.shots.length - changed.length;
  const flowsChanged = model.flows.filter((f) => f.changed).length;
  const flowsUnwalked = model.flows.filter((f) => f.inconclusive).length;
  const brokeness = model.shots.filter((s) => s.diff.headline).length;

  const totals = model.shots.reduce((acc, s) => {
    for (const k of Object.keys(s.diff.counts)) acc[k] = (acc[k] || 0) + s.diff.counts[k];
    return acc;
  }, {});
  const totalChanges = Object.values(totals).reduce((a, b) => a + b, 0);

  const overview = changed.map((s, i) => {
    const d = s.diff;
    const bits = [];
    if (d.counts.barriers) bits.push(`${d.counts.barriers} new barrier${d.counts.barriers === 1 ? '' : 's'}`);
    if (d.counts.fit) bits.push(`${d.counts.fit} that no longer fit`);
    if (d.counts.added) bits.push(`${d.counts.added} new`);
    if (d.counts.removed) bits.push(`${d.counts.removed} gone`);
    if (d.counts.moved) bits.push(`${d.counts.moved} moved`);
    if (d.counts.resized) bits.push(`${d.counts.resized} resized`);
    if (d.counts.restyled) bits.push(`${d.counts.restyled} restyled`);
    if (d.counts.text) bits.push(`${d.counts.text} wording`);
    if (d.counts.controls) bits.push(`${d.counts.controls} controls`);
    if (d.counts.contrast) bits.push(`${d.counts.contrast} readability`);
    return `<tr>
      <td><a href="#s${i + 1}">${esc(d.screen)}</a></td>
      <td class="dim">${esc(d.state)}</td>
      <td class="dim">${esc(d.viewport)}</td>
      <td class="num-cell">${d.pixels ? `${d.pixels.percent}%` : '—'}</td>
      <td>${esc(bits.join(', ') || (d.headline || '—'))}</td>
    </tr>`;
  });

  const checks = [];
  for (let i = 0; i < changed.length; i++) {
    const d = changed[i].diff;
    if (d.headline) checks.push([`${d.screen} · ${d.state}`, d.headline]);
    if (d.counts.contrast) checks.push([`${d.screen} · ${d.state}`, 'Text that got harder to read — check it on a real screen, not a screenshot.']);
    if (d.counts.controls) checks.push([`${d.screen} · ${d.state}`, 'A control changed what it does or where it goes — try it.']);
    if (d.counts.removed) checks.push([`${d.screen} · ${d.state}`, `${plural(d.counts.removed, 'thing')} left the screen — confirm nothing needed is now unreachable.`]);
    if (d.counts.forms) checks.push([`${d.screen} · ${d.state}`, 'Submitting behaves differently — try an empty and a filled submit.']);
    if (d.counts.reordered) checks.push([`${d.screen} · ${d.state}`, 'The order controls are met in changed — check keyboard tabbing.']);
    for (const f of (d.fit || []).slice(0, 4)) {
      checks.push([`${d.screen} · ${d.state}`, `“${f.label}” ${f.says[0]}. Worth reading on the real screen.`]);
    }
    if (d.reach && d.reach.nowScrolls) checks.push([`${d.screen} · ${d.state}`, 'This card now has to be scrolled to reach its buttons. Check it on a short screen.']);
    else if (d.reach && d.reach.grew > 200) checks.push([`${d.screen} · ${d.state}`, `This card is ${d.reach.grew}px taller than before — more scrolling to reach the bottom.`]);
  }
  for (const f of model.flows.filter((x) => x.changed || x.inconclusive)) checks.push([f.name, f.headline]);

  const style = fs.readFileSync(path.join(__dirname, '..', 'templates', 'report.css'), 'utf8');
  const script = fs.readFileSync(path.join(__dirname, '..', 'templates', 'report.js'), 'utf8');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(model.title)}</title>
<style>${style}</style>
</head><body>

<section class="cover">
  <p class="eyebrow">${esc(model.product || '')}</p>
  <h1>${esc(model.title)}</h1>
  <p class="tagline">${esc(model.subtitle)}</p>
  <div class="stats">
    <div><span class="k">Screens compared</span><span class="v">${model.shots.length}</span></div>
    <div><span class="k">Screens that changed</span><span class="v">${changed.length}</span><span class="note">${unchanged} identical</span></div>
    <div><span class="k">Individual changes</span><span class="v">${totalChanges}</span></div>
    ${model.flows.length ? `<div><span class="k">Paths checked</span><span class="v">${model.flows.length}</span><span class="note">${flowsChanged} changed${flowsUnwalked ? `, ${flowsUnwalked} not compared` : ''}</span></div>` : ''}
    ${brokeness ? `<div class="alarm"><span class="k">Only works in one version</span><span class="v">${brokeness}</span></div>` : ''}
  </div>
  <p class="stamp">${esc(model.generatedAt)}</p>
</section>

<section class="method">
  <h2><span class="sec">01</span> How this was read</h2>
  <p class="lede">Both columns are the real application, driven by a browser. Nothing here is a mock-up, and nothing here was written by hand.</p>
  <table class="t">
    <thead><tr><th>Column</th><th>What it is</th><th>Where it ran</th></tr></thead>
    <tbody>
      <tr><td class="strong">${esc(model.before.label)}</td><td>${esc(model.before.how)}</td><td class="mono">${esc(model.before.url)}</td></tr>
      <tr><td class="strong">${esc(model.after.label)}</td><td>${esc(model.after.how)}</td><td class="mono">${esc(model.after.url)}</td></tr>
    </tbody>
  </table>
  <p class="fine">Each screen was opened in both versions at the same size, with animations off and a fixed clock, then measured element by element. Distances are in screen pixels at ${esc(model.viewportNote)}. Regions that change on their own — clocks, relative times, live counters — were masked before the picture comparison so they cannot register as a change.</p>
  ${model.screensSource ? `<p class="fine">${esc(model.screensSource)}</p>` : ''}
  ${model.dataNote ? `<p class="callout">${esc(model.dataNote)}</p>` : ''}
</section>

${overview.length ? `<section class="overview">
  <h2><span class="sec">02</span> Everything that changed</h2>
  <table class="t sticky">
    <thead><tr><th>Screen</th><th>State</th><th>Size</th><th>Picture</th><th>Changes</th></tr></thead>
    <tbody>${overview.join('')}</tbody>
  </table>
</section>` : '<section class="overview"><h2><span class="sec">02</span> Everything that changed</h2><p class="lede quiet">No screen changed.</p></section>'}

${changed.length ? `<section class="divider"><h2><span class="sec">03</span> Screen by screen</h2>
  <p class="lede quiet no-print">Worst first. Press <b>n</b> and <b>p</b> to step between findings.</p>
  ${filterBar(changed)}</section>` : ''}
${changed.map((s, i) => shotSection(s.diff, s, images, cfg, i + 1)).join('\n')}

${model.flows.length ? `<section class="divider"><h2><span class="sec">04</span> Paths</h2>
  <p class="lede">Each path was clicked through in both versions. A path is the same if it passes the same screens in the same order.</p>
</section>
${model.flows.map((f, i) => flowSection(f, images, cfg, i + 1)).join('\n')}` : ''}

${checks.length ? `<section class="checks">
  <h2><span class="sec">05</span> Worth a human look</h2>
  <p class="lede">Generated from the changes above — the ones a picture cannot settle.</p>
  <table class="t"><thead><tr><th>Where</th><th>Why</th></tr></thead>
  <tbody>${checks.map((c) => `<tr><td class="strong">${esc(c[0])}</td><td>${esc(c[1])}</td></tr>`).join('')}</tbody></table>
</section>` : ''}

<footer class="foot">
  <span>${esc(model.title)}</span>
  <span>${esc(model.generatedAt)}</span>
</footer>

<script>${script}</script>
</body></html>`;
}

function write(model, cfg, outDir) {
  mkdirp(outDir);
  const html = render(model, cfg);
  const file = path.join(outDir, 'report.html');
  fs.writeFileSync(file, html);
  return file;
}

module.exports = { render, write };
