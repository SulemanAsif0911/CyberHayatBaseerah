const { chromium } = require('playwright');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 412, height: 860 }, hasTouch: true })).newPage();
  page.on('console', (m) => console.log('C', m.type(), m.text())); page.on('pageerror', (e) => console.log('PE', e.message));
  await page.goto('http://localhost:8765/index.html'); await page.waitForFunction(() => window.__ready);
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#hm-open')]);
  await fc.setFiles(SP + '/form.pdf');
  await page.waitForSelector('.page canvas'); await page.waitForTimeout(1500);
  console.log(await page.evaluate(async () => {
    const { PDFDocument } = window.PDFLib; const pdf = window.__pdfViewer.pdf;
    try { const lib = await PDFDocument.load(pdf.srcBytes, { ignoreEncryption: true }); const fs = lib.getForm().getFields(); return fs.map((f) => [f.constructor.name, f.getName(), f.acroField.getWidgets().map((w) => { let p; try { p = String(w.P()); } catch (e) { p = 'err ' + e.message; } return [JSON.stringify(w.getRectangle()), p]; })]).concat([lib.getPages().map((p) => String(p.ref))]); } catch (e) { return 'ERR ' + e.message + e.stack; }
  }));
  console.log(await page.evaluate(async () => { const pdf = window.__pdfViewer.pdf; return { form: pdf.hasForm(), ft: 'x', layer: document.querySelector('.formLayer').innerHTML.slice(0, 300), src: !!pdf.srcBytes }; }));
  await browser.close();
})();
