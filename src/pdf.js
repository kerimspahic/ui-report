'use strict';
const path = require('path');
const { pathToFileURL } = require('url');
const { step, ok, warn } = require('./util');

// The PDF is a print of the very same document, so the two can never drift.
async function printPdf(browser, htmlFile, outFile, { landscape = true, format = 'A4' } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  step('Printing the PDF');
  await page.goto(pathToFileURL(htmlFile).toString(), { waitUntil: 'load', timeout: 180000 });
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
  await page.waitForTimeout(400);
  try {
    await page.pdf({
      path: outFile, format, landscape, printBackground: true,
      margin: { top: '12mm', bottom: '14mm', left: '12mm', right: '12mm' },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="width:100%;font:9px -apple-system,sans-serif;color:#7B838E;padding:0 12mm;display:flex;justify-content:flex-end;"><span class="pageNumber"></span></div>',
      timeout: 180000,
    });
  } catch (e) {
    warn(`PDF printing failed (${e.message.split('\n')[0]}) — the HTML report is still available`);
    await ctx.close();
    return null;
  }
  await ctx.close();
  ok(`PDF written to ${outFile}`);
  return outFile;
}

module.exports = { printPdf };
