const { chromium } = require('playwright');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, acceptDownloads: true });
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => { if (['error'].includes(m.type())) logs.push(m.text()); });
  page.on('pageerror', (e) => logs.push('PAGEERROR: ' + e.message + e.stack));
  await page.goto('http://localhost:8765/index.html');
  await page.waitForFunction(() => window.__ready);
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('.tool-tile[data-t=scan]')]);
  await fc.setFiles(SP + '/photo.jpg');
  await page.waitForSelector('.sc-crop');
  await page.waitForTimeout(500);
  await page.screenshot({ path: SP + '/sc1.png' });
  console.log('poly', await page.getAttribute('.sc-poly', 'points'));
  await page.click('#sc-next');
  await page.waitForSelector('.sc-result');
  await page.screenshot({ path: SP + '/sc2.png' });
  for (const f of ['bw', 'gray']) { await page.click(`[data-f=${f}]`); await page.waitForSelector('.sc-result'); await page.waitForTimeout(300); await page.screenshot({ path: SP + `/sc_${f}.png` }); }
  await page.click('[data-f=magic]'); await page.waitForSelector('.sc-result');
  // add second page via gallery
  const [fc2] = await Promise.all([page.waitForEvent('filechooser'), page.click('#sc-add-gal')]);
  await fc2.setFiles(SP + '/img1.jpg');
  await page.waitForSelector('.sc-crop');
  await page.click('#sc-next'); await page.waitForSelector('.sc-result');
  await page.click('#sc-pdf');
  await page.click('.sheet button:has-text("Create")');
  await page.waitForSelector('.page .canvasWrapper canvas', { timeout: 20000 });
  await page.waitForTimeout(800);
  console.log('pages', await page.textContent('#rd-sub').catch(() => ''));
  await page.screenshot({ path: SP + '/sc3.png' });
  console.log(logs.join('\n') || 'no errors');
  await browser.close();
})();
