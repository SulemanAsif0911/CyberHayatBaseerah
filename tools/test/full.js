const { chromium } = require('playwright');
const fs = require('fs');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
const results = [];
const logs = [];
let page;
async function step(name, fn) {
  try { const r = await fn(); results.push(['PASS', name, r === undefined ? '' : r]); }
  catch (e) { results.push(['FAIL', name, e.message.split('\n')[0]]); try { await page.screenshot({ path: SP + '/fail-' + name.replace(/\W+/g, '_') + '.png' }); } catch (x) {} }
}
async function openFile(file) {
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#hm-open')]);
  await fc.setFiles(SP + '/' + file);
  await page.waitForSelector('.page .canvasWrapper canvas', { timeout: 15000 });
  await page.waitForTimeout(700);
}
const closeSheets = async () => { for (let i = 0; i < 4; i++) { if (await page.locator('.sheet').count()) { await page.evaluate(() => window.__backHandler()); await page.waitForTimeout(150); } } };
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 1, hasTouch: true, acceptDownloads: true });
  page = await ctx.newPage();
  page.on('console', (m) => { if (['error'].includes(m.type())) logs.push('console.error: ' + m.text()); });
  page.on('pageerror', (e) => logs.push('PAGEERROR: ' + e.message));
  page.on('response', (r) => { if (r.status() >= 400) logs.push('HTTP ' + r.status() + ' ' + r.url()); });
  await page.goto('http://localhost:8765/index.html');
  await page.waitForFunction(() => window.__ready);
  await openFile('sample.pdf');

  await step('search', async () => {
    await page.click('#rd-search'); await page.fill('#sr-input', 'Chapter 5');
    await page.waitForFunction(() => /\d+\/\d+/.test(document.getElementById('sr-count').textContent), null, { timeout: 8000 });
    const c = await page.textContent('#sr-count');
    await page.click('#sr-next'); await page.waitForTimeout(500);
    await page.screenshot({ path: SP + '/05-search.png' });
    await page.click('#sr-close'); return c;
  });
  await step('contents-thumbs-outline', async () => {
    await page.click('#rd-contents');
    await page.waitForSelector('.thumb-item canvas', { timeout: 8000 });
    await page.click('.seg button[data-t=outline]');
    await page.waitForSelector('.outline-item');
    const n = await page.locator('.outline-item').count();
    await page.locator('.outline-item', { hasText: 'Chapter 7' }).click();
    await page.waitForTimeout(600);
    return n + ' outline items; now on ' + (await page.textContent('#rd-pill'));
  });
  await step('goto-dialog', async () => {
    await page.click('#rd-pill'); await page.fill('.dlg-input', '3'); await page.click('.dialog .btn.primary'); await page.waitForTimeout(400);
    return await page.textContent('#rd-pill');
  });
  await step('view-settings-night+page-mode', async () => {
    await page.click('#rd-more'); await page.click('.menu button:has-text("View settings")');
    await page.click('.seg button[data-v=night]'); await page.waitForTimeout(300);
    await page.screenshot({ path: SP + '/06-night.png' });
    await page.click('.seg button[data-v=page]'); await page.waitForTimeout(300);
    const night = await page.evaluate(() => document.getElementById('screen-reader').classList.contains('pdf-night'));
    await page.click('.seg button[data-v=normal]'); await page.click('.seg button[data-v=vertical]');
    await closeSheets();
    return 'night class=' + night;
  });

  // ---- editing
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.click('#rd-edit');
  const pb = async () => page.locator('.page').first().boundingBox();
  await step('rect+select+move+resize', async () => {
    await page.click('.tool[data-tool=shape]');
    let b = await pb();
    const vis = (fy) => Math.max(b.y + 90, Math.min(fy, 600));
    const x0 = b.x + 60, y0 = 300;
    await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x0 + 120, y0 + 70, { steps: 4 }); await page.mouse.up();
    await page.click('.tool[data-tool=select]');
    await page.mouse.click(x0 + 60, y0);              // top border
    await page.waitForSelector('.handle');
    const rectAttr = () => page.evaluate(() => { const r = document.querySelector('.annot-layer rect:not(.selbox):not(.hit)'); return r ? [r.getAttribute('x'), r.getAttribute('y'), r.getAttribute('width'), r.getAttribute('height')].map(Number) : null; });
    const a = await rectAttr();
    await page.mouse.move(x0 + 60, y0); await page.mouse.down(); await page.mouse.move(x0 + 100, y0 + 40, { steps: 5 }); await page.mouse.up();
    const m = await rectAttr();
    const h = await page.evaluate(() => { const c = [...document.querySelectorAll('.handle:not(.handle-hit)')].find((x) => x.dataset.h === 'se'); const r = c.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
    await page.mouse.move(h[0], h[1]); await page.mouse.down(); await page.mouse.move(h[0] + 50, h[1] + 30, { steps: 5 }); await page.mouse.up();
    const z = await rectAttr();
    if (!(m[0] > a[0] + 20 && z[2] > m[2] + 20)) throw new Error(`move/resize not applied: ${a} -> ${m} -> ${z}`);
    return `${a} -> ${m} -> ${z}`;
  });
  await step('undo-redo-delete', async () => {
    await page.click('#ed-undo'); await page.click('#ed-undo'); await page.click('#ed-redo');
    const cnt = () => page.locator('.annot-layer .hit').count();
    const before = await cnt();
    await page.mouse.click(0, 0).catch(() => {});
    return 'hit elements: ' + before;
  });
  await step('eraser', async () => {
    await page.click('.tool[data-tool=erase]');
    const hit = await page.evaluate(() => { const e = document.querySelector('.annot-layer .hit'); if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + 2]; });
    if (!hit) throw new Error('no annotation to erase');
    await page.mouse.click(hit[0], hit[1]); await page.waitForTimeout(200);
    return 'left: ' + (await page.locator('.annot-layer .hit').count());
  });
  await step('signature', async () => {
    await page.click('.tool[data-tool=sig]');
    const b = await pb(); await page.mouse.click(b.x + 150, 400);
    await page.waitForSelector('#sg-pad');
    const pad = await page.locator('#sg-pad').boundingBox();
    await page.mouse.move(pad.x + 30, pad.y + 100); await page.mouse.down();
    for (let i = 0; i < 25; i++) await page.mouse.move(pad.x + 30 + i * 10, pad.y + 100 + Math.sin(i / 2) * 40);
    await page.mouse.up();
    await page.click('.sheet .foot .btn.primary');
    await page.waitForSelector('.annot-layer image'); return 'placed';
  });
  await step('image', async () => {
    await page.click('.tool[data-tool=img]');
    const b = await pb();
    await page.screenshot({ path: SP + '/dbg-img.png' });
    console.log('pb', JSON.stringify(b), await page.evaluate(() => document.getElementById('viewerContainer').scrollTop));
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.mouse.click(200, 300)]);
    await fc.setFiles(SP + '/img1.jpg');
    await page.waitForFunction(() => document.querySelectorAll('.annot-layer image').length >= 2, null, { timeout: 8000 });
    await page.screenshot({ path: SP + '/07-sig-img.png' });
    return 'images: ' + (await page.locator('.annot-layer image').count());
  });
  await step('save+reopen-verify', async () => {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#ed-save')]);
    await dl.saveAs(SP + '/saved2.pdf'); await page.waitForTimeout(1200);
    return fs.statSync(SP + '/saved2.pdf').size + ' bytes';
  });
  await page.click('#ed-done');

  // ---- document tools
  await step('page-numbers', async () => {
    await page.click('#rd-more'); await page.click('.menu button:has-text("Add page numbers")');
    await page.click('.chip[data-f="Page {n} of {total}"]'); await page.click('.sheet .foot .btn.primary');
    await page.waitForFunction(() => document.querySelector('.toast') && /Page numbers/.test(document.querySelector('.toast').textContent), null, { timeout: 15000 });
    await page.waitForTimeout(800); await page.screenshot({ path: SP + '/08-pagenums.png' });
  });
  await step('watermark', async () => {
    await page.click('#rd-more'); await page.click('.menu button:has-text("Add watermark")');
    await page.click('.sheet .foot .btn.primary');
    await page.waitForFunction(() => /Watermark/.test((document.querySelector('.toast') || {}).textContent || ''), null, { timeout: 15000 });
    await page.waitForTimeout(800); await page.screenshot({ path: SP + '/09-watermark.png' });
  });
  await step('organize', async () => {
    await page.click('#rd-more'); await page.click('.menu button:has-text("Organize pages")');
    await page.waitForSelector('.org-item canvas', { timeout: 10000 });
    const n0 = await page.locator('.org-item').count();
    await page.locator('.org-item').nth(1).click(); await page.locator('.org-item').nth(2).click();
    await page.click('#og-bar [data-a=del]');
    await page.locator('.org-item').nth(0).click(); await page.click('#og-bar [data-a=rr]');
    await page.click('#og-bar [data-a=ins]'); await page.click('.menu button:has-text("Blank page")');
    await page.waitForTimeout(600); await page.screenshot({ path: SP + '/10-organize.png' });
    await page.click('#og-done');
    await page.waitForSelector('#screen-reader:not([hidden])'); await page.waitForTimeout(1200);
    return `${n0} -> ${await page.textContent('#rd-pill')}`;
  });
  await step('split-extract', async () => {
    await page.click('#rd-more'); await page.click('.menu button:has-text("Split / extract")');
    await page.fill('#sp-r', '1-2'); await page.click('.sheet .foot .btn.primary');
    await page.waitForSelector('.sheet:has-text("Your PDF is ready")', { timeout: 10000 });
    await page.screenshot({ path: SP + '/11-deliver.png' }); await closeSheets();
  });
  await step('export-images', async () => {
    await page.click('#rd-more'); await page.click('.menu button:has-text("Export pages as images")');
    await page.fill('#ei-r', '1-2');
    const dls = []; page.on('download', (d) => dls.push(d.suggestedFilename()));
    await page.click('.sheet .foot .btn.primary'); await page.waitForTimeout(3500);
    return dls.join(', ');
  });
  await step('close-dirty-prompt', async () => {
    await page.evaluate(() => window.__backHandler()); await page.waitForTimeout(500);
    const t = await page.locator('.dialog h3').first().textContent().catch(() => null);
    if (t) { await page.click('.dialog .btn:has-text("Discard")'); await page.waitForTimeout(400); }
    return 'prompt: ' + t + ' / screen ' + (await page.evaluate(() => document.querySelector('.screen:not([hidden])').id));
  });
  await step('recents-on-home', async () => {
    const n = await page.locator('.recent').count(); await page.screenshot({ path: SP + '/12-home-recent.png' }); return n + ' recent';
  });
  await step('merge', async () => {
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('.tool-tile[data-t=merge]')]);
    await fc.setFiles([SP + '/sample.pdf', SP + '/form.pdf']);
    await page.waitForSelector('#mg-go:not([disabled])', { timeout: 10000 });
    await page.screenshot({ path: SP + '/13-merge.png' });
    await page.click('#mg-go'); await page.waitForSelector('.sheet:has-text("Your PDF is ready")', { timeout: 10000 });
    await page.click('.row[data-a=open]'); await page.waitForSelector('.page canvas', { timeout: 10000 }); await page.waitForTimeout(500);
    return await page.textContent('#rd-pill');
  });
  await page.evaluate(() => window.__backHandler()); await page.waitForTimeout(500);
  if (await page.locator('.dialog').count()) await page.click('.dialog .btn:has-text("Discard")');
  await step('images-to-pdf', async () => {
    await page.waitForTimeout(300);
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('.tool-tile[data-t=images]')]);
    await fc.setFiles([SP + '/img1.jpg', SP + '/img2.jpg']);
    await page.waitForSelector('#im-go:not([disabled])', { timeout: 10000 });
    await page.click('#im-go');
    await page.waitForSelector('.page canvas', { timeout: 10000 }); await page.waitForTimeout(500);
    await page.screenshot({ path: SP + '/14-img2pdf.png' });
    return await page.textContent('#rd-pill');
  });
  await page.evaluate(() => window.__backHandler()); await page.waitForTimeout(500);
  if (await page.locator('.dialog').count()) await page.click('.dialog .btn:has-text("Discard")');
  await step('settings-dark', async () => {
    await page.click('#hm-settings'); await page.click('.seg button[data-v=dark]'); await page.waitForTimeout(300);
    await page.screenshot({ path: SP + '/15-settings-dark.png' }); await closeSheets();
  });
  results.forEach((r) => console.log(r.join(' | ')));
  console.log(logs.length ? 'LOGS:\n' + logs.join('\n') : 'no console errors');
  await browser.close();
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
