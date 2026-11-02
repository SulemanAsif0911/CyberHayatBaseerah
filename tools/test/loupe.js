const { chromium } = require('playwright');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true })).newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto('http://localhost:8765/index.html'); await page.waitForFunction(() => window.__ready);
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('.tool-tile[data-t=scan]')]);
  await fc.setFiles(SP + '/photo.jpg');
  await page.waitForSelector('.sc-crop'); await page.waitForTimeout(400);
  const h = await page.locator('.sc-hit').nth(1).boundingBox();
  const x = h.x + h.width / 2, y = h.y + h.height / 2;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - 25, y + 20, { steps: 5 });
  await page.screenshot({ path: SP + '/loupe1.png' });
  console.log('loupe visible', await page.locator('.sc-loupe').isVisible());
  await page.mouse.up();
  console.log('after up visible', await page.locator('.sc-loupe').isVisible(), errs.join('') || 'no errors');
  await browser.close();
})();
