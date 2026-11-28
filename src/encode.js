'use strict';
const fs = require('fs');
const { step, warn } = require('./util');

// The comparison needs lossless PNGs; the report does not. A full-page
// screenshot is mostly flat colour and text, which WebP holds at a fraction of
// the size with nothing a reader can see lost. Encoded once, beside the PNG,
// so rebuilding the report reuses it.
const WEBP_MAX = 16383;

const encodedPath = (file) => file.replace(/\.png$/i, '.webp');
const jpegPath = (file) => file.replace(/\.png$/i, '.jpg');

// The smaller copy if one exists and is not older than its PNG.
function smallerCopy(file) {
  for (const f of [encodedPath(file), jpegPath(file)]) {
    try { if (fs.statSync(f).mtimeMs >= fs.statSync(file).mtimeMs) return f; } catch (e) { /* none */ }
  }
  return null;
}

async function encodeAll(browser, files, { quality = 0.86 } = {}) {
  const todo = [...new Set(files)].filter((f) => f && /\.png$/i.test(f) && fs.existsSync(f) && !smallerCopy(f));
  if (!todo.length) return;
  step(`Compressing ${todo.length} screenshots for the report`);
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('about:blank');
  let failed = 0;
  for (const file of todo) {
    try {
      const out = await page.evaluate(async ({ src, quality, max }) => {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('decode')); img.src = src; });
        const c = new OffscreenCanvas(img.width, img.height);
        c.getContext('2d').drawImage(img, 0, 0);
        // WebP cannot hold a picture taller than 16383px; a very long page
        // goes to JPEG instead.
        const type = img.width > max || img.height > max ? 'image/jpeg' : 'image/webp';
        const blob = await c.convertToBlob({ type, quality });
        const buf = new Uint8Array(await blob.arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        return { type, data: btoa(bin) };
      }, { src: `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`, quality, max: WEBP_MAX });
      fs.writeFileSync(out.type === 'image/webp' ? encodedPath(file) : jpegPath(file), Buffer.from(out.data, 'base64'));
    } catch (e) { failed++; }
  }
  await ctx.close();
  if (failed) warn(`${failed} screenshots could not be compressed and are embedded as PNG`);
}

module.exports = { encodeAll, smallerCopy };
