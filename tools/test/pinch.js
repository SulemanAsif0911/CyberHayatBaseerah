const { chromium } = require('playwright');
const SP = '/tmp/claude-0/-home-claude/32480fbf-1b83-5742-a8b9-21f5255c1a57/scratchpad/t';
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  const logs = [];
  page.on('pageerror', (e) => logs.push('PAGEERROR: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text()); });
  await page.goto('http://localhost:8765/index.html');
  await page.waitForFunction(() => window.__ready);
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#hm-open')]);
  await fc.setFiles(SP + '/sample.pdf');
  await page.waitForSelector('.page .canvasWrapper canvas');
  await page.waitForTimeout(800);
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p[0], y: p[1], id: i + 1 })) });
  const probe = (cx, cy) => page.evaluate(([cx, cy]) => {
    const c = document.getElementById('viewerContainer'), pages = [...document.querySelectorAll('.page')];
    const pv = window.__pdfViewer;
    return { scale: +pv.currentScale.toFixed(3), sl: Math.round(c.scrollLeft), st: Math.round(c.scrollTop), cur: pv.currentPageNumber, sw: c.scrollWidth, cw: c.clientWidth };
  }, [cx, cy]);
  // fraction of page under a screen point
  const frac = (cx, cy) => page.evaluate(([cx, cy]) => {
    const pages = [...document.querySelectorAll('.page')];
    for (const p of pages) { const r = p.getBoundingClientRect(); if (cy >= r.top && cy <= r.bottom) return { n: p.dataset.pageNumber, fx: (cx - r.left) / r.width, fy: (cy - r.top) / r.height }; }
    return null;
  }, [cx, cy]);
  const where = (n, fx, fy) => page.evaluate(([n, fx, fy]) => { const r = document.querySelector(`.page[data-page-number="${n}"]`).getBoundingClientRect(); return [r.left + fx * r.width, r.top + fy * r.height]; }, [n, fx, fy]);
  console.log('start', await probe());
  let worst = 0;
  const gesture = async (cx, cy, d0, d1, steps = 8) => {
    const f0 = await frac(cx, cy);
    await touch('touchStart', [[cx - d0 / 2, cy], [cx + d0 / 2, cy]]);
    for (let i = 1; i <= steps; i++) { const d = d0 + (d1 - d0) * i / steps; await touch('touchMove', [[cx - d / 2, cy], [cx + d / 2, cy]]); await page.waitForTimeout(16); }
    await touch('touchEnd', []);
    await page.waitForTimeout(400);
    const [x, y] = await where(f0.n, f0.fx, f0.fy);
    const err = Math.hypot(x - cx, y - cy); worst = Math.max(worst, err);
    console.log(`pinch ${d0}->${d1} at (${cx},${cy}) page ${f0.n}: anchor drift ${err.toFixed(1)}px`, JSON.stringify(await probe()));
  };
  await gesture(200, 400, 100, 250);       // zoom in
  await gesture(300, 600, 100, 200);       // zoom in more, other point
  await gesture(150, 300, 250, 120);       // zoom out
  await gesture(206, 430, 200, 80);        // zoom out hard
  await gesture(206, 430, 80, 300);        // and back in
  await page.screenshot({ path: SP + '/pz1.png' });
  await page.waitForTimeout(600);
  // render check: canvas pixel dims keep up with zoom
  console.log(await page.evaluate(() => [...document.querySelectorAll('.page')].filter((p) => p.querySelector('canvas')).map((p) => [p.dataset.pageNumber, p.querySelector('canvas').width, Math.round(p.getBoundingClientRect().width * devicePixelRatio)].join(':'))));
  console.log('worst drift', worst.toFixed(1), logs.join('\n') || 'no errors');
  await browser.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
