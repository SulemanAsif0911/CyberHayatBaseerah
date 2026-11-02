const { chromium } = require('playwright');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, hasTouch: true, acceptDownloads: true });
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text()); });
  page.on('pageerror', (e) => logs.push('PAGEERROR: ' + e.message));
  await page.goto('http://localhost:8765/index.html');
  await page.waitForFunction(() => window.__ready);
  await page.click('.tool-tile[data-t=convert]');
  const dl = async (sel, file, out) => {
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click(sel)]);
    await fc.setFiles(file);
    return fc;
  };
  // Word -> PDF
  await dl('[data-i="0"]', SP + '/test.docx');
  await page.waitForSelector('[data-a=save]', { timeout: 30000 });
  const [d1] = await Promise.all([page.waitForEvent('download'), page.click('[data-a=save]')]);
  await d1.saveAs(SP + '/test_conv.pdf');
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  // PDF -> Word (editable)
  await page.evaluate(() => document.querySelectorAll('.scrim').forEach((e) => e.click()));
  await dl('[data-i="1"]', SP + '/doc.pdf');
  await page.click('[data-m=editable]');
  await page.waitForSelector('[data-a=save]', { timeout: 30000 });
  const [d2] = await Promise.all([page.waitForEvent('download'), page.click('[data-a=save]')]);
  await d2.saveAs(SP + '/doc_conv.docx');
  console.log(logs.join('\n') || 'no errors');
  await browser.close();
})();
