const { chromium } = require('playwright');
const fs = require('fs');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 412, height: 860 } })).newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.log('ERR', m.text()); });
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  await page.goto('http://localhost:8765/index.html');
  await page.waitForFunction(() => window.__ready);
  for (const f of ['sample.pdf', 'rotated.pdf', 'form.pdf', 'doc.pdf']) {
    const b64 = fs.readFileSync(SP + '/' + f).toString('base64');
    const r = await page.evaluate(async (b64) => {
      const m = await import('./js/pdfium.js');
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const oldDoc = await window.pdfjsLib.getDocument({ data: bytes.slice() }).promise;
      const doc = await m.getDocument({ data: bytes.slice() }).promise;
      const out = { pages: doc.numPages, oldPages: oldDoc.numPages };
      const p = await doc.getPage(1), op = await oldDoc.getPage(1);
      out.view = p.view; out.oview = op.view; out.rot = p.rotate; out.orot = op.rotate;
      const vp = p.getViewport({ scale: 1.5 }), ov = op.getViewport({ scale: 1.5 });
      out.vp = [vp.width, vp.height, ...vp.transform.map((x) => +x.toFixed(2))]; out.ovp = [ov.width, ov.height, ...ov.transform.map((x) => +x.toFixed(2))];
      const tc = await p.getTextContent(), otc = await op.getTextContent();
      out.items = tc.items.length; out.oitems = otc.items.length;
      out.first = tc.items.slice(0, 3).map((i) => [i.str, i.transform.map((x) => +x.toFixed(1)), +i.width.toFixed(1), i.fontName]);
      out.ofirst = otc.items.filter((i) => i.str.trim()).slice(0, 3).map((i) => [i.str, i.transform.map((x) => +x.toFixed(1)), +i.width.toFixed(1)]);
      const cv = document.createElement('canvas'); cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
      const g = cv.getContext('2d');
      const t0 = performance.now();
      await p.render({ canvasContext: g, viewport: vp }).promise;
      out.ms = Math.round(performance.now() - t0);
      out.png = cv.toDataURL('image/png');
      out.links = (await p.getLinks()).length; out.outline = await doc.getOutline(); out.meta = (await doc.getMetadata()).info;
      const found = await p.find('the'); out.find = found.length;
      return out;
    }, b64);
    fs.writeFileSync(SP + '/pf_' + f + '.png', Buffer.from(r.png.split(',')[1], 'base64')); delete r.png;
    console.log(f, JSON.stringify(r));
  }
  await browser.close();
})();
