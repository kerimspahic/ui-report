'use strict';
const fs = require('fs');
const path = require('path');
const { mkdirp, round } = require('./util');

// The pixel comparison runs inside the browser that is already open, so the
// tool needs no image library and no native build step.
async function comparePair(page, beforeFile, afterFile, outFile, { tolerance = 12, antialias = true } = {}) {
  const b64 = (f) => `data:image/png;base64,${fs.readFileSync(f).toString('base64')}`;
  const res = await page.evaluate(async ({ a, b, tolerance, antialias }) => {
    const load = (src) => new Promise((res2, rej) => {
      const i = new Image();
      i.onload = () => res2(i);
      i.onerror = () => rej(new Error('image failed to decode'));
      i.src = src;
    });
    const [ib, ia] = await Promise.all([load(a), load(b)]);
    const w = Math.max(ib.width, ia.width);
    const h = Math.max(ib.height, ia.height);

    const grab = (img) => {
      const c = new OffscreenCanvas(w, h);
      const x = c.getContext('2d', { willReadFrequently: true });
      x.clearRect(0, 0, w, h);
      x.drawImage(img, 0, 0);
      return x.getImageData(0, 0, w, h);
    };
    const B = grab(ib); const A = grab(ia);

    // Only the area both pictures actually cover can be "different". Counting
    // the taller one's extra height as changed pixels turns a card that grew
    // into "59% of this screen changed", which is true of nothing.
    const shareW = Math.min(ib.width, ia.width);
    const shareH = Math.min(ib.height, ia.height);

    // Letters and rounded corners are drawn by blending their edge pixels with
    // whatever is behind them, and the blend depends on where the shape lands.
    // Nudge a heading half a pixel and every glyph re-blends: nothing a person
    // can see moved, but thousands of pixels hold different values.
    //
    // A pixel is that kind of artefact when, in both images, it sits on a local
    // brightness gradient and its own brightness lies between the darkest and
    // brightest pixels around it — an edge being smoothed, not content.
    const lum = (d, i) => d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
    const EDGE = 24;
    function onSmoothedEdge(d, x, y) {
      const i = (y * w + x) * 4;
      const self = lum(d, i);
      let min = Infinity; let max = -Infinity; let identical = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx; const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const l = lum(d, (ny * w + nx) * 4);
          if (l === self) identical++;
          if (l < min) min = l;
          if (l > max) max = l;
        }
      }
      // A flat run of identical neighbours is a solid region, not an edge.
      if (identical > 2 || min === Infinity) return false;
      return (max - min) >= EDGE && self > min && self < max;
    }

    const out = new ImageData(w, h);
    let changed = 0; let considered = 0; let smoothing = 0; let outside = 0;
    let minX = w, minY = h, maxX = 0, maxY = 0;
    for (let i = 0; i < B.data.length; i += 4) {
      const p = i / 4; const x = p % w; const y = (p / w) | 0;
      const shared = x < shareW && y < shareH;
      const dr = Math.abs(B.data[i] - A.data[i]);
      const dg = Math.abs(B.data[i + 1] - A.data[i + 1]);
      const db = Math.abs(B.data[i + 2] - A.data[i + 2]);
      const da = Math.abs(B.data[i + 3] - A.data[i + 3]);
      const diff = Math.max(dr, dg, db, da);
      // Base layer: the new build, dimmed, so the tint reads on top of it.
      const grey = (A.data[i] * 0.299 + A.data[i + 1] * 0.587 + A.data[i + 2] * 0.114);
      const flat = 235 - (255 - grey) * 0.25;
      if (!shared) {
        // Present in one picture only. Shown in a cooler tint so it reads as
        // "extra", not as "altered".
        outside++;
        out.data[i] = 148; out.data[i + 1] = 163; out.data[i + 2] = 214; out.data[i + 3] = 210;
        continue;
      }
      considered++;
      if (diff > tolerance && antialias && onSmoothedEdge(B.data, x, y) && onSmoothedEdge(A.data, x, y)) {
        smoothing++;
        out.data[i] = flat; out.data[i + 1] = flat; out.data[i + 2] = flat; out.data[i + 3] = 255;
      } else if (diff > tolerance) {
        changed++;
        if (x < minX) minX = x; if (y < minY) minY = y;
        if (x > maxX) maxX = x; if (y > maxY) maxY = y;
        out.data[i] = 214; out.data[i + 1] = 31; out.data[i + 2] = 105; out.data[i + 3] = 235;
      } else {
        out.data[i] = flat; out.data[i + 1] = flat; out.data[i + 2] = flat; out.data[i + 3] = 255;
      }
    }
    // The difference image is an indicator, not evidence — half size keeps the
    // report shareable without losing what it is there to show.
    const full = new OffscreenCanvas(w, h);
    full.getContext('2d').putImageData(out, 0, 0);
    const c = new OffscreenCanvas(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)));
    c.getContext('2d').drawImage(full, 0, 0, c.width, c.height);
    const blob = await c.convertToBlob({ type: 'image/png' });
    const buf = await blob.arrayBuffer();
    let bin = '';
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return {
      percent: considered ? (changed / considered) * 100 : 0,
      changed,
      smoothing,
      onlyOnOneSide: outside,
      onlyOnOneSidePercent: (w * h) ? (outside / (w * h)) * 100 : 0,
      width: w, height: h,
      sizeChanged: ib.width !== ia.width || ib.height !== ia.height,
      beforeSize: { w: ib.width, h: ib.height },
      afterSize: { w: ia.width, h: ia.height },
      region: changed ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null,
      png: btoa(bin),
    };
  }, { a: b64(beforeFile), b: b64(afterFile), tolerance, antialias });

  mkdirp(path.dirname(outFile));
  fs.writeFileSync(outFile, Buffer.from(res.png, 'base64'));
  delete res.png;
  res.percent = round(res.percent, 2);
  res.file = outFile;
  return res;
}

module.exports = { comparePair };
