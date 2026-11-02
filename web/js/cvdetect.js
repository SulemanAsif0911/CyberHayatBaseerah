// Page detection with OpenCV (the same library the popular Python document scanners use), compiled to WebAssembly.
// Loaded on demand; if it cannot load, imgproc.detectQuad (built-in) is used instead.
let cvP = null;
export function loadCv() {
  if (cvP) return cvP;
  cvP = new Promise((resolve, reject) => {
    const done = (cv) => { window.__cv = cv; resolve(cv); };
    const s = document.createElement('script');
    s.src = new URL('js/vendor/opencv.js', document.baseURI).href;
    s.onerror = () => reject(new Error('OpenCV missing'));
    s.onload = async () => {
      try {
        let cv = window.cv;
        if (cv && typeof cv.then === 'function') cv = await cv;           // factory promise
        else if (cv && !cv.Mat) await new Promise((r) => { cv.onRuntimeInitialized = r; });
        if (!cv || !cv.Mat) throw new Error('OpenCV did not start');
        done(cv);
      } catch (e) { reject(e); }
    };
    document.head.appendChild(s);
  });
  cvP.catch(() => { cvP = null; });
  return cvP;
}

const order = (pts) => {
  const s = pts.map((p) => p[0] + p[1]), d = pts.map((p) => p[0] - p[1]);
  return [pts[s.indexOf(Math.min(...s))], pts[d.indexOf(Math.max(...d))], pts[s.indexOf(Math.max(...s))], pts[d.indexOf(Math.min(...d))]];
};
const polyArea = (q) => { let a = 0; for (let i = 0; i < 4; i++) { const p = q[i], r = q[(i + 1) % 4]; a += p[0] * r[1] - r[0] * p[1]; } return Math.abs(a) / 2; };
function convex(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(z) < 1e-6) return false;
    if (!sign) sign = Math.sign(z); else if (Math.sign(z) !== sign) return false;
  }
  return true;
}

/** Moves each side onto the strongest nearby edge (robust line fit), then re-intersects the sides. */
function refine(blur, quad, w, h) {
  const px = (x, y) => blur.ucharAt(Math.max(0, Math.min(h - 1, Math.round(y))), Math.max(0, Math.min(w - 1, Math.round(x))));
  const lines = [];
  for (let e = 0; e < 4; e++) {
    const a = quad[e], b = quad[(e + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 20) return quad;
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L, nx = -uy, ny = ux;
    const R = Math.max(6, Math.min(30, L * 0.1)), pts = [];
    for (let t = 0.1; t <= 0.9; t += 0.025) {
      const cx = a[0] + (b[0] - a[0]) * t, cy = a[1] + (b[1] - a[1]) * t;
      let best = 0, bd = null;
      for (let d = -R; d <= R; d += 0.5) {
        const g = Math.abs(px(cx + nx * (d + 1.5), cy + ny * (d + 1.5)) - px(cx + nx * (d - 1.5), cy + ny * (d - 1.5)));
        if (g > best) { best = g; bd = d; }
      }
      if (bd !== null && best > 3) pts.push([cx + nx * bd, cy + ny * bd]);
    }
    if (pts.length < 8) return quad;
    let use = pts, line = null;
    for (let it = 0; it < 3; it++) {   // total-least-squares line, drop the worst third each round
      const mx = use.reduce((s2, p) => s2 + p[0], 0) / use.length, my = use.reduce((s2, p) => s2 + p[1], 0) / use.length;
      let sxx = 0, sxy = 0, syy = 0;
      for (const p of use) { const dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
      const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), dx = Math.cos(th), dy = Math.sin(th);
      line = { x: mx, y: my, dx, dy };
      const res = pts.map((p) => ({ p, r: Math.abs((p[0] - mx) * -dy + (p[1] - my) * dx) })).sort((m, n) => m.r - n.r);
      use = res.slice(0, Math.max(6, Math.round(res.length * (it === 0 ? 0.7 : 0.8)))).map((r) => r.p);
    }
    lines.push(line);
  }
  const out = [];
  for (let i = 0; i < 4; i++) {
    const p = lines[(i + 3) % 4], q = lines[i];          // corner i = side (i-1) ∩ side i
    const den = p.dx * q.dy - p.dy * q.dx;
    if (Math.abs(den) < 1e-3) return quad;
    const t = ((q.x - p.x) * q.dy - (q.y - p.y) * q.dx) / den;
    const c = [p.x + p.dx * t, p.y + p.dy * t];
    if (Math.hypot(c[0] - quad[i][0], c[1] - quad[i][1]) > 0.2 * Math.max(w, h)) return quad;
    out.push(c);
  }
  return convex(out) ? out : quad;
}

/** Returns {quad, found} in the canvas' own pixel coordinates. */
export async function detectQuadCv(canvas) {
  const cv = await loadCv();
  const k = Math.min(1, 560 / Math.max(canvas.width, canvas.height));
  const w = Math.max(16, Math.round(canvas.width * k)), h = Math.max(16, Math.round(canvas.height * k));
  const tmp = document.createElement('canvas'); tmp.width = w; tmp.height = h;
  tmp.getContext('2d').drawImage(canvas, 0, 0, w, h);
  const keep = [];
  const M = (m) => { keep.push(m); return m; };
  const cands = [];
  try {
    const rgba = M(cv.imread(tmp)), gray = M(new cv.Mat());
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    const blur = M(new cv.Mat());
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
    // several "views" of the picture; whichever gives the cleanest page outline wins
    const views = [];
    const edges = M(new cv.Mat()), kern = M(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)));
    // Canny with automatic thresholds from the median brightness
    const data = Array.from(blur.data).sort((a, b) => a - b), med = data[data.length >> 1];
    cv.Canny(blur, edges, Math.max(10, 0.66 * med), Math.min(250, 1.33 * med + 20));
    cv.dilate(edges, edges, kern); views.push(['canny', edges]);
    const otsu = M(new cv.Mat()); cv.threshold(blur, otsu, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU); views.push(['otsu', otsu]);
    const inv = M(new cv.Mat()); cv.bitwise_not(otsu, inv); views.push(['otsu-inv', inv]);
    // colour distance from the border colour (works for white page on white-ish desk)
    const lab = M(new cv.Mat()), rgb = M(new cv.Mat());
    cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB); cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
    const bm = [0, 0, 0], samples = [];
    for (let x = 0; x < w; x += 4) { samples.push([0, x], [h - 1, x]); }
    for (let y = 0; y < h; y += 4) { samples.push([y, 0], [y, w - 1]); }
    for (let c = 0; c < 3; c++) { const v = samples.map(([y, x]) => lab.ucharPtr(y, x)[c]).sort((a, b) => a - b); bm[c] = v[v.length >> 1]; }
    const dist = M(new cv.Mat(h, w, cv.CV_8UC1));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = lab.ucharPtr(y, x); dist.ucharPtr(y, x)[0] = Math.min(255, Math.hypot(p[0] - bm[0], (p[1] - bm[1]) * 1.2, (p[2] - bm[2]) * 1.2) * 3); }
    const db = M(new cv.Mat()); cv.GaussianBlur(dist, db, new cv.Size(5, 5), 0);
    const dm = M(new cv.Mat()); cv.threshold(db, dm, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU); views.push(['border', dm]);

    // text-free copy of the picture (closing wipes out dark print), so only the page / desk boundary remains
    const wipe = M(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(17, 17)));
    const clean = M(new cv.Mat()); cv.morphologyEx(gray, clean, cv.MORPH_CLOSE, wipe); cv.GaussianBlur(clean, clean, new cv.Size(7, 7), 0);
    const cdata = Array.from(clean.data).sort((a, b) => a - b), cmed = cdata[cdata.length >> 1];
    const cedge = M(new cv.Mat()); cv.Canny(clean, cedge, Math.max(4, 0.12 * cmed), Math.max(12, 0.3 * cmed)); cv.dilate(cedge, cedge, kern); views.push(['clean-canny', cedge]);
    const cot = M(new cv.Mat()); cv.threshold(clean, cot, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU); views.push(['clean-otsu', cot]);
    const cin = M(new cv.Mat()); cv.bitwise_not(cot, cin); views.push(['clean-otsu-inv', cin]);
    const close = M(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9)));
    const grad = M(new cv.Mat()); cv.Laplacian(clean, grad, cv.CV_16S, 3); const ga = M(new cv.Mat()); cv.convertScaleAbs(grad, ga);

    for (const [name, src] of views) {
      const m = M(new cv.Mat());
      cv.morphologyEx(src, m, cv.MORPH_CLOSE, close);
      const contours = M(new cv.MatVector()), hier = M(new cv.Mat());
      cv.findContours(m, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      for (let i = 0; i < contours.size(); i++) {
        const c = contours.get(i);
        const area = cv.contourArea(c);
        if (area < w * h * 0.12) { c.delete(); continue; }
        const hull = new cv.Mat(); cv.convexHull(c, hull, false, true);
        const peri = cv.arcLength(hull, true);
        let quad = null;
        for (const eps of [0.015, 0.02, 0.03, 0.045, 0.06, 0.08]) {
          const ap = new cv.Mat(); cv.approxPolyDP(hull, ap, eps * peri, true);
          if (ap.rows === 4) { quad = []; for (let j = 0; j < 4; j++) quad.push([ap.data32S[j * 2], ap.data32S[j * 2 + 1]]); ap.delete(); break; }
          ap.delete();
        }
        if (!quad) { const r = cv.minAreaRect(hull); const v = cv.RotatedRect.points(r); quad = v.map((p) => [p.x, p.y]); }
        hull.delete(); c.delete();
        quad = order(quad);
        const qa = polyArea(quad), frac = qa / (w * h);
        if (!(frac > 0.12 && frac < 0.995) || !convex(quad)) continue;
        // how much of the outline sits on a real edge in the picture
        let hit = 0, tot = 0;
        for (let e = 0; e < 4; e++) {
          const a = quad[e], b = quad[(e + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          for (let t = 0; t <= 1; t += 3 / Math.max(L, 1)) {
            const x = Math.round(a[0] + (b[0] - a[0]) * t), y = Math.round(a[1] + (b[1] - a[1]) * t);
            let best = 0;
            for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < w && yy < h) best = Math.max(best, ga.ucharAt(yy, xx)); }
            tot++; if (best > 3) hit++;
          }
        }
        const support = tot ? hit / tot : 0;
        // sides must not be absurdly different (a page is roughly a rectangle in perspective)
        const sl = quad.map((p, j) => Math.hypot(quad[(j + 1) % 4][0] - p[0], quad[(j + 1) % 4][1] - p[1]));
        const ratio = Math.min(sl[0], sl[2]) / Math.max(sl[0], sl[2]) * Math.min(sl[1], sl[3]) / Math.max(sl[1], sl[3]);
        quad = refine(clean, quad, w, h);
        cands.push({ name, quad, score: support * 2 + frac * 1.2 + ratio * 0.5 - (frac > 0.97 ? 0.8 : 0) });
      }
    }
  } finally { keep.forEach((m) => { try { m.delete(); } catch (e) { /* freed */ } }); }
  cands.sort((a, b) => b.score - a.score);
  if (!cands.length) return { found: false, quad: null };
  const q = cands[0].quad.map(([x, y]) => [Math.max(0, Math.min(canvas.width, x / k)), Math.max(0, Math.min(canvas.height, y / k))]);
  return { found: true, quad: q, via: cands[0].name, dbg: cands.slice(0, 6).map((c) => [c.name, +c.score.toFixed(2), c.quad.map((p) => p.map((v) => Math.round(v / k)))]) };
}
