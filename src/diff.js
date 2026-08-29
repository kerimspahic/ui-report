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
  paddingTop: 'Inner spacing, top', paddingRight: 'Inner spacing, right',
  paddingBottom: 'Inner spacing, bottom', paddingLeft: 'Inner spacing, left',
  marginTop: 'Outer spacing, top', marginRight: 'Outer spacing, right',
  marginBottom: 'Outer spacing, bottom', marginLeft: 'Outer spacing, left',
  borderTopWidth: 'Border thickness, top', borderRightWidth: 'Border thickness, right',
  borderBottomWidth: 'Border thickness, bottom', borderLeftWidth: 'Border thickness, left',
  borderTopColor: 'Border colour', borderTopStyle: 'Border style', borderRadius: 'Corner rounding',
  boxShadow: 'Shadow', opacity: 'Transparency', display: 'Layout mode',
  flexDirection: 'Stacking direction', justifyContent: 'Horizontal distribution',
  alignItems: 'Vertical alignment', gap: 'Gap between items', gridTemplateColumns: 'Column layout',
  overflowX: 'Horizontal scrolling', overflowY: 'Vertical scrolling', zIndex: 'Layer order',
  position: 'Positioning',
};

// Size lives in the box comparison; repeating it as a style change doubles the
// same fact in two tables.
const STYLE_SKIP = new Set(['width', 'height', 'minHeight', 'maxWidth']);

const COLOUR_PROPS = new Set(['color', 'backgroundColor', 'borderTopColor']);

function hex(v) {
  const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(v || '');
  if (!m) return null;
  const a = m[4] === undefined ? 1 : +m[4];
  const h = '#' + [m[1], m[2], m[3]].map((n) => Math.round(+n).toString(16).padStart(2, '0')).join('');
  return a < 1 ? `${h} @ ${Math.round(a * 100)}%` : h;
}

function pretty(prop, v) {
  if (v === undefined || v === null || v === '') return '—';
  if (COLOUR_PROPS.has(prop)) return hex(v) || v;
  if (typeof v === 'string' && /^[\d.]+px$/.test(v)) return `${round(parseFloat(v), 1)}px`;
  if (typeof v === 'string' && v.length > 60) return v.slice(0, 60) + '…';
  return String(v);
}

const norm = (s) => (s || '').toLowerCase().replace(/[\s ]+/g, ' ').replace(/\d+/g, '#').trim();

// How many siblings of the same shape make something a list rather than a
// designed element.
const REPEAT_MIN = 3;

// Pair elements across the two builds. Name first, structure second, position
// last — so a control that moved is reported as moved, not as one removal plus
// one addition.
function matchElements(before, after) {
  const pairs = [];
  const usedB = new Set(); const usedA = new Set();

  const index = (arr, fn) => {
    const m = new Map();
    arr.forEach((el, i) => {
      const k = fn(el, i);
      if (!k) return;
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(i);
    });
    return m;
  };

  const pass = (keyFn) => {
    const bi = index(before, (e, i) => (usedB.has(i) ? null : keyFn(e)));
    const ai = index(after, (e, i) => (usedA.has(i) ? null : keyFn(e)));
    for (const [k, aIdxs] of ai) {
      const bIdxs = bi.get(k);
      if (!bIdxs) continue;
      for (let n = 0; n < Math.min(aIdxs.length, bIdxs.length); n++) {
        const a = aIdxs[n]; const b = bIdxs[n];
        if (usedA.has(a) || usedB.has(b)) continue;
        usedA.add(a); usedB.add(b);
        pairs.push({ before: before[b], after: after[a] });
      }
    }
  };

  pass((e) => e.key);
  pass((e) => `${e.role}|${norm(e.name)}`);
  pass((e) => e.path);
  pass((e) => (e.text ? `${e.role}|${norm(e.text)}` : null));

  // Last resort: same role, closest in position and size.
  const bLeft = before.map((e, i) => i).filter((i) => !usedB.has(i));
  const aLeft = after.map((e, i) => i).filter((i) => !usedA.has(i));
  for (const a of aLeft) {
    if (usedA.has(a)) continue;
    const ea = after[a];
    let best = null; let bestScore = Infinity;
    for (const b of bLeft) {
      if (usedB.has(b)) continue;
      const eb = before[b];
      if (eb.role !== ea.role || eb.kind !== ea.kind) continue;
      const d = Math.hypot(ea.box.x - eb.box.x, ea.box.y - eb.box.y)
        + Math.abs(ea.box.w - eb.box.w) + Math.abs(ea.box.h - eb.box.h);
      if (d < bestScore) { bestScore = d; best = b; }
    }
    if (best !== null && bestScore < 240) {
      usedA.add(a); usedB.add(best);
      pairs.push({ before: before[best], after: after[a], weak: true });
    }
  }

  return {
    pairs,
    removed: before.filter((_, i) => !usedB.has(i)),
    added: after.filter((_, i) => !usedA.has(i)),
  };
}

function describe(el) {
  const label = el.name || el.text || `(${el.role})`;
  return {
    // `key` carries the element's name, so it changes whenever the text does —
    // which is exactly the element a noise filter has to be able to name. The
    // dom path is the identity that survives its own content changing.
    key: el.key, path: el.path, role: el.role, kind: el.kind,
    label: label.length > 90 ? label.slice(0, 90) + '…' : label,
    box: el.box,
    inList: el.isRepresentative || undefined,
  };
}

// The element lists are the finding lists; counts, total and severity are
// derived from them. Anything that edits the lists — the noise filter, the
// second-look confirmation — has to come back through here.
const FINDING_LISTS = ['moved', 'resized', 'restyled', 'textChanged', 'reordered',
  'added', 'removed', 'controlState', 'contrast', 'options', 'repeats', 'fit'];

function finalise(out) {
  out.counts = {
    moved: out.moved.length, resized: out.resized.length, restyled: out.restyled.length,
    text: out.textChanged.length, added: out.added.length, removed: out.removed.length,
    controls: out.controlState.length + out.options.length, reordered: out.reordered.length,
    contrast: out.contrast.filter((c) => c.regressed).length, forms: out.forms.length,
    lists: out.repeats.length, fit: out.fit.length, reach: out.reach ? 1 : 0,
    barriers: out.a11y ? out.a11y.count : 0,
  };
  out.total = Object.values(out.counts).reduce((a, b) => a + b, 0);
  out.severity = out.added.length * 4 + out.removed.length * 5 + out.controlState.length * 4
    + out.forms.length * 4 + out.reordered.length * 3 + out.counts.contrast * 3
    + out.moved.length * 2 + out.resized.length + out.restyled.length * 0.5
    + out.repeats.length * 0.5 + (out.reach && out.reach.nowScrolls ? 3 : 0)
    + out.fit.length * 4 + (out.a11y ? out.a11y.count * 4 : 0);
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

function diffShot(beforeShot, afterShot, cfg, thresholds, noise) {
  const t = thresholds || cfg.thresholds;
  const out = {
    id: afterShot.id || beforeShot.id,
    screen: (afterShot || beforeShot).screen,
    state: (afterShot || beforeShot).state,
    viewport: (afterShot || beforeShot).viewport,
    moved: [], resized: [], restyled: [], textChanged: [], reordered: [],
    added: [], removed: [], controlState: [], contrast: [], options: [], repeats: [], fit: [],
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
  const keep = (e) => !e.volatile && !(noise && noise.has(e.path));
  const Ball = beforeShot.probe.elements.filter(keep);
  const Aall = afterShot.probe.elements.filter(keep);

  // A table with twenty rows is one design, not twenty. Repeated shapes are
  // compared once, as a representative row plus a count — otherwise two copies
  // holding different records report every row as an addition.
  const split = (list) => {
    const n = new Map();
    for (const e of list) n.set(e.shape, (n.get(e.shape) || 0) + 1);
    const reps = new Map(); const single = [];
    for (const e of list) {
      if ((n.get(e.shape) || 0) >= REPEAT_MIN) {
        if (!reps.has(e.shape)) reps.set(e.shape, { shape: e.shape, count: n.get(e.shape), first: e });
      } else single.push(e);
    }
    return { single, reps };
  };
  const bs = split(Ball); const as = split(Aall);
  const byOrder = (x, y) => x.order - y.order;
  const rep = (r) => ({ ...r.first, isRepresentative: true, groupCount: r.count });
  const B = [...bs.single, ...[...bs.reps.values()].map(rep)].sort(byOrder);
  const A = [...as.single, ...[...as.reps.values()].map(rep)].sort(byOrder);

  // Pair the lists themselves, by shape first and by what the first row is
  // called second — a wrapper change alters the shape without making it a
  // different list.
  const usedB = new Set();
  for (const [shape, r] of as.reps) {
    let p = bs.reps.get(shape);
    if (p) usedB.add(shape);
    else {
      for (const [bshape, cand] of bs.reps) {
        if (usedB.has(bshape)) continue;
        if (cand.first.role === r.first.role && norm(cand.first.name) === norm(r.first.name)) { p = cand; usedB.add(bshape); break; }
      }
    }
    if (p && p.count !== r.count) out.repeats.push({ ...describe(r.first), from: p.count, to: r.count });
    else if (!p) out.repeats.push({ ...describe(r.first), from: 0, to: r.count });
  }
  for (const [shape, p] of bs.reps) {
    if (!usedB.has(shape)) out.repeats.push({ ...describe(p.first), from: p.count, to: 0 });
  }

  const { pairs, added, removed } = matchElements(B, A);

  for (const { before: b, after: a } of pairs) {
    const d = describe(a);

    const dx = a.box.x - b.box.x;
    const dy = a.box.y - b.box.y;
    if (Math.abs(dx) >= t.move || Math.abs(dy) >= t.move) {
      out.moved.push({ ...d, from: b.box, to: a.box, dx, dy, distance: round(Math.hypot(dx, dy), 1) });
    }
    const dw = a.box.w - b.box.w;
    const dh = a.box.h - b.box.h;
    if (Math.abs(dw) >= t.resize || Math.abs(dh) >= t.resize) {
      out.resized.push({ ...d, from: b.box, to: a.box, dw, dh });
    }

    const props = [];
    for (const p of Object.keys(a.styles || {})) {
      if (STYLE_SKIP.has(p)) continue;
      const bv = b.styles ? b.styles[p] : undefined;
      const av = a.styles[p];
      if (bv === av) continue;
      if (/px$/.test(bv || '') && /px$/.test(av || '') && Math.abs(parseFloat(av) - parseFloat(bv)) < 0.5) continue;
      props.push({
        prop: p, label: STYLE_LABELS[p] || p,
        from: pretty(p, bv), to: pretty(p, av),
        colour: COLOUR_PROPS.has(p) ? { from: hex(bv), to: hex(av) } : null,
      });
    }
    if (props.length) out.restyled.push({ ...d, props });

    // The first row of a list carries whatever record happens to be first, so
    // its wording is data. Its size and styling are still design.
    if (!a.isRepresentative && (b.text || '') !== (a.text || '') && (b.text || a.text)) {
      out.textChanged.push({ ...d, from: b.text || '—', to: a.text || '—' });
    }

    if (b.control && a.control) {
      for (const k of ['disabled', 'required', 'readOnly', 'checked']) {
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
    const bf = b.fit || {}; const af = a.fit || {};
    if (!a.isRepresentative) {
      const says = [];
      if (!bf.clipped && af.clipped) says.push(af.overflowY > af.overflowX ? 'is cut off at the bottom' : 'no longer fits across');
      else if (bf.clipped && !af.clipped) says.push('now fits, where it used to be cut off');
      if (!bf.ellipsis && af.ellipsis) says.push('is shortened with an ellipsis');
      else if (bf.ellipsis && !af.ellipsis) says.push('is no longer shortened');
      if (bf.lines && af.lines && bf.lines !== af.lines) {
        says.push(`wraps onto ${af.lines} line${af.lines === 1 ? '' : 's'} instead of ${bf.lines}`);
      }
      if (says.length) {
        out.fit.push({ ...d, says, from: bf, to: af });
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
  const shared = [...aU.only].filter((k) => bU.only.has(k));
  const bOrder = bU.ctl.filter((e) => shared.includes(ctlKey(e)));
  const aOrder = aU.ctl.filter((e) => shared.includes(ctlKey(e)));
  const bPos = new Map(bOrder.map((e, i) => [ctlKey(e), i]));
  aOrder.forEach((e, i) => {
    const was = bPos.get(ctlKey(e));
    if (was !== undefined && was !== i) {
      out.reordered.push({ ...describe(e), fromIndex: was + 1, toIndex: i + 1 });
    }
  });

  // Accessibility, differentially: what this change introduced, not the
  // backlog it inherited.
  out.a11y = diffA11y(beforeShot.a11y, afterShot.a11y);

  out.added = added.filter((e) => e.kind !== 'box').map(describe);
  out.removed = removed.filter((e) => e.kind !== 'box').map(describe);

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

module.exports = { diffShot, diffFlow, matchElements, confirmAgainst, noisyKeys, finalise, STYLE_LABELS, hex, pretty };
