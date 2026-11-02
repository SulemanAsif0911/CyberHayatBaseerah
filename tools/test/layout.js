const { chromium } = require('playwright');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t/lay';
require('fs').mkdirSync(SP, { recursive: true });
const SIZES = [['s320', 320, 568, 2], ['p360', 360, 640, 3], ['p412', 412, 915, 2.6], ['fold', 673, 841, 2], ['tab600', 600, 960, 2], ['tab820', 820, 1180, 2], ['tabL', 1280, 800, 2], ['phoneL', 915, 412, 2.6]];
(async () => {
  const browser = await chromium.launch();
  for (const [name, w, h, d] of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: d, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    await page.goto('http://localhost:8765/index.html'); await page.waitForFunction(() => window.__ready);
    await page.screenshot({ path: `${SP}/${name}-home.png` });
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#hm-open')]);
    await fc.setFiles('/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t/sample.pdf');
    await page.waitForSelector('.page canvas'); await page.waitForTimeout(900);
    await page.screenshot({ path: `${SP}/${name}-reader.png` });
    await page.click('#rd-edit'); await page.waitForTimeout(500);
    await page.screenshot({ path: `${SP}/${name}-edit.png` });
    const ov = await page.evaluate(() => { const bad = []; document.querySelectorAll('#app *').forEach((e) => { const r = e.getBoundingClientRect(); if (r.width && (r.right > innerWidth + 1 || r.left < -1) && !e.closest('#viewerContainer') && getComputedStyle(e).position !== 'fixed') bad.push(e.tagName + '.' + e.className + ' ' + Math.round(r.left) + '..' + Math.round(r.right)); }); return bad.slice(0, 6); });
    console.log(name, 'overflow:', JSON.stringify(ov), errs.join(';'));
    await ctx.close();
  }
  await browser.close();
})();
