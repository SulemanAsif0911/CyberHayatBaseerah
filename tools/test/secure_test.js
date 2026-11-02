const { chromium } = require('playwright');
const fs = require('fs');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext()).newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto('http://localhost:8765/index.html'); await page.waitForFunction(() => window.__ready);
  const b64 = (f) => fs.readFileSync(SP + '/' + f).toString('base64');
  const r = await page.evaluate(async ([sample, photo]) => {
    const S = await import('./js/secure.js');
    const u8 = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
    const out = {};
    const bytes = u8(sample);
    const enc = await S.protectPdf(bytes, { userPassword: 'pw123', ownerPassword: 'own456' });
    out.encHeader = new TextDecoder().decode(enc.slice(0, 8)); out.encSize = enc.length;
    // opening without password must ask for one (PasswordException), with password must work in PDFium
    try { await window.pdfjsLib.getDocument({ data: enc.slice() }).promise; out.noPw = 'opened?!'; } catch (e) { out.noPw = e.name; }
    try { await window.pdfjsLib.getDocument({ data: enc.slice(), password: 'bad' }).promise; out.badPw = 'opened?!'; } catch (e) { out.badPw = e.name; }
    const d = await window.pdfjsLib.getDocument({ data: enc.slice(), password: 'pw123' }).promise; out.pages = d.numPages; out.encrypted = d.isEncrypted;
    const dec = await S.unlockPdf(enc, 'pw123'); const d2 = await window.pdfjsLib.getDocument({ data: dec.slice() }).promise; out.unlocked = d2.numPages; out.decEnc = d2.isEncrypted;
    const img = u8(photo);
    const { imagesToPdf } = await import('./js/pdfops.js');
    const url = 'data:image/jpeg;base64,' + photo; const big = await imagesToPdf([{ url, w: 1000, h: 1300, type: 'jpg' }, { url, w: 1000, h: 1300, type: 'jpg' }], {});
    out.bigSize = big.length;
    const sm = await S.compressImages(big, { level: 'small' }); const small = sm.bytes; out.smallSize = small.length; out.saved = sm.saved;
    const d3 = await window.pdfjsLib.getDocument({ data: small.slice() }).promise; out.smallPages = d3.numPages;
    return out;
  }, [b64('sample.pdf'), b64('photo.jpg')]);
  console.log(JSON.stringify(r), errs.join('|') || 'no errors');
  await browser.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
