const { chromium } = require('playwright');
const fs = require('fs');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, acceptDownloads: true });
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) logs.push(m.type() + ': ' + m.text()); });
  page.on('pageerror', (e) => logs.push('PAGEERROR: ' + e.message + '\n' + (e.stack || '')));
  page.on('response', (r) => { if (r.status() >= 400) logs.push('HTTP ' + r.status() + ' ' + r.url()); });
  await page.goto('http://localhost:8765/index.html');
  await page.waitForFunction(() => window.__ready);
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#hm-open')]);
  await fc.setFiles(SP + '/sample.pdf');
  await page.waitForSelector('.page .canvasWrapper canvas');
  await page.waitForTimeout(800);
  await page.click('#rd-edit');
  await page.waitForTimeout(300);
  const pageBox = async () => (await page.locator('.page[data-page-number="1"]').boundingBox());
  let b = await pageBox();
  const at = (fx, fy) => [b.x + b.width * fx, b.y + b.height * fy];

  // pen
  await page.click('.tool[data-tool=pen]');
  let [x, y] = at(0.2, 0.55);
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(x + i * 6, y + Math.sin(i / 3) * 14);
  await page.mouse.up();
  // rectangle
  await page.click('.tool[data-tool=shape]');
  [x, y] = at(0.15, 0.62);
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 120, y + 50, { steps: 5 }); await page.mouse.up();
  // arrow via menu
  await page.click('.tool[data-tool=shape]');
  await page.click('.menu button:has-text("Arrow")');
  [x, y] = at(0.2, 0.72);
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 140, y - 30, { steps: 5 }); await page.mouse.up();
  // text (latin)
  await page.click('.tool[data-tool=text]');
  [x, y] = at(0.2, 0.8);
  await page.mouse.click(x, y);
  await page.waitForSelector('#te-text');
  await page.fill('#te-text', 'Approved by Suleman — résumé');
  await page.click('.sheet .foot .btn.primary');
  await page.waitForTimeout(200);
  // text (urdu → raster path)
  await page.click('.tool[data-tool=text]');
  [x, y] = at(0.2, 0.87);
  await page.mouse.click(x, y);
  await page.waitForSelector('#te-text');
  await page.fill('#te-text', 'پاکستان زندہ باد');
  await page.click('.sheet .foot .btn.primary');
  await page.waitForTimeout(200);
  // highlight through selection
  await page.click('.tool[data-tool=select]');
  await page.evaluate(() => {
    const span = document.querySelector('.page[data-page-number="1"] .textLayer span:nth-of-type(3)');
    const r = document.createRange(); r.selectNodeContents(span);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  await page.waitForSelector('#rd-selbar:not([hidden])');
  await page.click('#rd-selbar [data-a=hl]');
  await page.waitForTimeout(300);
  await page.screenshot({ path: SP + '/03-edited.png' });
  const state = await page.evaluate(() => ({ undoDisabled: document.getElementById('ed-undo').disabled, saveDisabled: document.getElementById('ed-save').disabled }));
  console.log('state', state);

  // undo + redo
  await page.click('#ed-undo'); await page.click('#ed-redo');

  // save (browser fallback downloads a copy)
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#ed-save')]);
  const out = SP + '/saved.pdf';
  await dl.saveAs(out);
  console.log('saved bytes', fs.statSync(out).size, dl.suggestedFilename());
  await page.waitForTimeout(1500);
  await page.screenshot({ path: SP + '/04-after-save.png' });
  console.log('dirty after save:', await page.evaluate(() => !document.getElementById('rd-dirty').hidden));
  console.log(logs.join('\n') || 'no console errors');
  await browser.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
