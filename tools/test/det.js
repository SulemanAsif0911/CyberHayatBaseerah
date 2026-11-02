const { chromium } = require('playwright');
const fs = require('fs');
const D = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t/det';
(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => console.log('PE', e.message));
  await page.goto('http://localhost:8765/index.html'); await page.waitForFunction(() => window.__ready);
  const truth = JSON.parse(fs.readFileSync(D + '/truth.json'));
  let tot = 0, n = 0;
  for (const name of Object.keys(truth)) {
    const b64 = fs.readFileSync(`${D}/${name}.jpg`).toString('base64');
    const r = await page.evaluate(async (b64) => {
      const m = await import('./js/imgproc.js'); const cvd = await import('./js/cvdetect.js');
      const img = new Image(); img.src = 'data:image/jpeg;base64,' + b64; await img.decode();
      const c = m.canvasFromImage(img, 2400); const t0 = performance.now();
      const r = await cvd.detectQuadCv(c).catch((e) => ({ found: false, quad: m.defaultQuad(c.width, c.height), err: String(e) })); return { quad: r.quad, found: r.found, w: c.width, ms: Math.round(performance.now() - t0), via: r.via, err: r.err, dbg: r.dbg };
    }, b64);
    const k = r.w / 1600, q = truth[name];
    const errs = r.quad.map((p, i) => Math.hypot(p[0] / k - q[i][0], p[1] / k - q[i][1]));
    if (process.env.DBG && name === process.env.DBG) console.log(JSON.stringify(r.dbg), JSON.stringify(truth[name]));
    const mx = Math.max(...errs); tot += mx; n++;
    console.log(name.padEnd(16), r.found ? 'found ' : 'MISS  ', 'max corner err', mx.toFixed(0) + 'px of 1600', r.ms + 'ms', r.via || '', r.err || '');
  }
  console.log('mean worst-corner error', (tot / n).toFixed(1));
  await browser.close();
})();
