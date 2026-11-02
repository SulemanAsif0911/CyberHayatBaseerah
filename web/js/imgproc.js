// Document-scanner image processing on plain canvases: edge detection, perspective correction and
// CamScanner-style clean-up filters.  No dependencies.

const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

export function canvasFromImage(src, maxDim) {
  const w = src.width || src.naturalWidth, h = src.height || src.naturalHeight;
  const k = Math.min(1, maxDim / Math.max(w, h));
  const c = mk(w * k, h * k);
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

export function rotateCanvas(c, deg) {
  const d = ((deg % 360) + 360) % 360;
  if (!d) return c;
  const swap = d === 90 || d === 270;
  const o = mk(swap ? c.height : c.width, swap ? c.width : c.height);
  const g = o.getContext('2d');
  g.translate(o.width / 2, o.height / 2);
  g.rotate((d * Math.PI) / 180);
  g.drawImage(c, -c.width / 2, -c.height / 2);
  return o;
}

/** Rotates quad points together with rotateCanvas(c, deg) (deg multiple of 90). */
export function rotateQuad(quad, deg, w, h) {
  const d = ((deg % 360) + 360) % 360;
  let q = quad.map((p) => p.slice());
  let W = w, H = h;
  for (let i = 0; i < d / 90; i++) { q = q.map(([x, y]) => [H - y, x]); [W, H] = [H, W]; }
  return q;
}

// ------------------------------------------------------------------------------------------- detection
function otsu(hist, total) {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, th = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sB += i * hist[i];
    const mB = sB / wB, mF = (sum - sB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; th = i; }
  }
  return th;
}

function boxBlur(a, w, h) {
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    t[i] = (a[y * w + Math.max(0, x - 1)] + a[i] + a[y * w + Math.min(w - 1, x + 1)]) / 3;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    o[y * w + x] = (t[Math.max(0, y - 1) * w + x] + t[y * w + x] + t[Math.min(h - 1, y + 1) * w + x]) / 3;
  }
  return o;
}

function largestComponent(mask, w, h) {
  const label = new Int32Array(w * h);
  let best = { n: 0, pts: null };
  const stack = new Int32Array(w * h);
  let id = 0;
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || label[s]) continue;
    id++;
    let sp = 0, n = 0;
    stack[sp++] = s; label[s] = id;
    let minS = 1e9, maxS = -1e9, minD = 1e9, maxD = -1e9;
    let tl, br, tr, bl;
    while (sp) {
      const p = stack[--sp];
      const x = p % w, y = (p / w) | 0;
      n++;
      const a = x + y, d = x - y;
      if (a < minS) { minS = a; tl = [x, y]; }
      if (a > maxS) { maxS = a; br = [x, y]; }
      if (d > maxD) { maxD = d; tr = [x, y]; }
      if (d < minD) { minD = d; bl = [x, y]; }
      if (x > 0 && mask[p - 1] && !label[p - 1]) { label[p - 1] = id; stack[sp++] = p - 1; }
      if (x < w - 1 && mask[p + 1] && !label[p + 1]) { label[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0 && mask[p - w] && !label[p - w]) { label[p - w] = id; stack[sp++] = p - w; }
      if (y < h - 1 && mask[p + w] && !label[p + w]) { label[p + w] = id; stack[sp++] = p + w; }
    }
    if (n > best.n) best = { n, pts: [tl, tr, br, bl] };
  }
  return best;
}

const polyArea = (q) => {
  let a = 0;
  for (let i = 0; i < 4; i++) { const p = q[i], r = q[(i + 1) % 4]; a += p[0] * r[1] - r[0] * p[1]; }
  return Math.abs(a) / 2;
};

export function defaultQuad(w, h) {
  const mx = w * 0.05, my = h * 0.05;
  return [[mx, my], [w - mx, my], [w - mx, h - my], [mx, h - my]];
}

/** Finds the page in a photo. Returns {quad, found} in the canvas' own pixel coordinates. */
export function detectQuad(canvas) {
  const k = Math.min(1, 320 / Math.max(canvas.width, canvas.height));
  const w = Math.max(8, Math.round(canvas.width * k)), h = Math.max(8, Math.round(canvas.height * k));
  const sm = mk(w, h);
  sm.getContext('2d').drawImage(canvas, 0, 0, w, h);
  const d = sm.getContext('2d').getImageData(0, 0, w, h).data;
  let gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) gray[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  gray = boxBlur(boxBlur(gray, w, h), w, h);
  const hist = new Array(256).fill(0);
  for (let i = 0; i < w * h; i++) hist[Math.min(255, gray[i] | 0)]++;
  const th = otsu(hist, w * h);
  for (const bright of [true, false]) {
    const mask = new Uint8Array(w * h);
    let cnt = 0;
    for (let i = 0; i < w * h; i++) { const on = bright ? gray[i] > th : gray[i] <= th; if (on) { mask[i] = 1; cnt++; } }
    if (cnt < w * h * 0.1 || cnt > w * h * 0.97) continue;
    const comp = largestComponent(mask, w, h);
    if (!comp.pts) continue;
    const quadArea = polyArea(comp.pts);
    const frac = quadArea / (w * h);
    const fill = comp.n / Math.max(1, quadArea);
    if (frac > 0.12 && frac < 0.985 && fill > 0.72) {
      return { quad: comp.pts.map(([x, y]) => [(x + 0.5) / k, (y + 0.5) / k]), found: true };
    }
  }
  return { quad: defaultQuad(canvas.width, canvas.height), found: false };
}

// ------------------------------------------------------------------------------------------- warp
function solveHomography(src, dst) {
  // maps src[i] -> dst[i]; 8 unknowns
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const n = 8;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    const piv = A[c][c] || 1e-12;
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / piv;
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
    x[r] = s / (A[r][r] || 1e-12);
  }
  return x;
}

/** Crops the quad out of the canvas and flattens its perspective. */
export function warp(src, quad, maxSide = 2200) {
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let w = (dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2;
  let h = (dist(quad[0], quad[3]) + dist(quad[1], quad[2])) / 2;
  const k = Math.min(1, maxSide / Math.max(w, h));
  w = Math.max(16, Math.round(w * k)); h = Math.max(16, Math.round(h * k));
  const out = mk(w, h);
  // inverse mapping: destination -> source
  const Hm = solveHomography([[0, 0], [w, 0], [w, h], [0, h]], quad);
  const sctx = src.getContext('2d');
  const sd = sctx.getImageData(0, 0, src.width, src.height);
  const sp = sd.data, sw = src.width, sh = src.height;
  const od = out.getContext('2d').createImageData(w, h);
  const op = od.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dnm = Hm[6] * x + Hm[7] * y + 1;
      const sx = (Hm[0] * x + Hm[1] * y + Hm[2]) / dnm - 0.5;
      const sy = (Hm[3] * x + Hm[4] * y + Hm[5]) / dnm - 0.5;
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const fx = sx - x0, fy = sy - y0;
      const xa = Math.min(sw - 1, Math.max(0, x0)), xb = Math.min(sw - 1, Math.max(0, x0 + 1));
      const ya = Math.min(sh - 1, Math.max(0, y0)), yb = Math.min(sh - 1, Math.max(0, y0 + 1));
      const i00 = (ya * sw + xa) * 4, i10 = (ya * sw + xb) * 4, i01 = (yb * sw + xa) * 4, i11 = (yb * sw + xb) * 4;
      const o = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const top = sp[i00 + c] * (1 - fx) + sp[i10 + c] * fx;
        const bot = sp[i01 + c] * (1 - fx) + sp[i11 + c] * fx;
        op[o + c] = top * (1 - fy) + bot * fy;
      }
      op[o + 3] = 255;
    }
  }
  out.getContext('2d').putImageData(od, 0, 0);
  return out;
}

// ------------------------------------------------------------------------------------------- enhancement
/** Estimates the paper/illumination colour per pixel (text removed) as a full-size RGBA image. */
function paperLayer(c) {
  const sw = Math.max(8, Math.round(c.width / 12)), sh = Math.max(8, Math.round(c.height / 12));
  const s = mk(sw, sh);
  const g = s.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(c, 0, 0, sw, sh);
  const img = g.getImageData(0, 0, sw, sh);
  const d = img.data;
  const out = new Uint8ClampedArray(d.length);
  const R = 2;
  for (let ch = 0; ch < 3; ch++) {
    const tmp = new Float32Array(sw * sh), mx = new Float32Array(sw * sh);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      let m = 0;
      for (let k = -R; k <= R; k++) { const v = d[(y * sw + Math.min(sw - 1, Math.max(0, x + k))) * 4 + ch]; if (v > m) m = v; }
      tmp[y * sw + x] = m;
    }
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      let m = 0;
      for (let k = -R; k <= R; k++) { const v = tmp[Math.min(sh - 1, Math.max(0, y + k)) * sw + x]; if (v > m) m = v; }
      mx[y * sw + x] = m;
    }
    const bl = boxBlur(boxBlur(mx, sw, sh), sw, sh);
    for (let i = 0; i < sw * sh; i++) out[i * 4 + ch] = bl[i];
  }
  for (let i = 0; i < sw * sh; i++) out[i * 4 + 3] = 255;
  const small = mk(sw, sh);
  small.getContext('2d').putImageData(new ImageData(out, sw, sh), 0, 0);
  const big = mk(c.width, c.height);
  const bg = big.getContext('2d');
  bg.imageSmoothingEnabled = true; bg.imageSmoothingQuality = 'high';
  bg.drawImage(small, 0, 0, c.width, c.height);
  return bg.getImageData(0, 0, c.width, c.height).data;
}

function sharpen(img, amount) {
  const { width: w, height: h, data: d } = img;
  const src = new Uint8ClampedArray(d);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) {
      const v = src[i + c];
      const blur = (src[i + c - 4] + src[i + c + 4] + src[i + c - w * 4] + src[i + c + w * 4] + v * 4) / 8;
      d[i + c] = clamp255(v + (v - blur) * amount);
    }
  }
}

export const FILTERS = [
  ['original', 'Original'], ['magic', 'Magic'], ['bw', 'B&W'], ['gray', 'Grayscale'], ['lighten', 'Lighten'],
];

/** opts: {filter, bright (-50..50), contrast (-50..50)} */
export function enhance(src, { filter = 'magic', bright = 0, contrast = 0 } = {}) {
  const w = src.width, h = src.height;
  const out = mk(w, h);
  const g = out.getContext('2d');
  g.drawImage(src, 0, 0);
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  if (filter !== 'original') {
    const paper = paperLayer(src);
    for (let i = 0; i < d.length; i += 4) {
      const r = clamp01(d[i] / Math.max(1, paper[i])), gg = clamp01(d[i + 1] / Math.max(1, paper[i + 1])), b = clamp01(d[i + 2] / Math.max(1, paper[i + 2]));
      const lum = 0.299 * r + 0.587 * gg + 0.114 * b;
      if (filter === 'magic' || filter === 'lighten') {
        const lo = filter === 'magic' ? 0.14 : 0.04, hi = filter === 'magic' ? 0.95 : 0.99, gam = filter === 'magic' ? 1.12 : 0.9;
        const lv = (v) => Math.pow(clamp01((v - lo) / (hi - lo)), gam);
        let R = lv(r), G = lv(gg), B = lv(b);
        const L = 0.299 * R + 0.587 * G + 0.114 * B;
        const sat = filter === 'magic' ? 1.3 : 1.1;
        R = clamp01(L + (R - L) * sat); G = clamp01(L + (G - L) * sat); B = clamp01(L + (B - L) * sat);
        d[i] = R * 255; d[i + 1] = G * 255; d[i + 2] = B * 255;
      } else if (filter === 'gray') {
        const v = Math.pow(clamp01((lum - 0.12) / 0.83), 1.1) * 255;
        d[i] = d[i + 1] = d[i + 2] = v;
      } else if (filter === 'bw') {
        const t0 = 0.70, t1 = 0.88;
        const x = clamp01((lum - t0) / (t1 - t0));
        const v = x * x * (3 - 2 * x) * 255;
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    }
    if (filter === 'magic' || filter === 'gray' || filter === 'lighten') sharpen(img, 0.7);
  }
  if (bright || contrast) {
    const cf = (259 * (contrast * 2.55 + 255)) / (255 * (259 - contrast * 2.55));
    const add = bright * 2.55;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = clamp255(cf * (d[i] - 128) + 128 + add);
      d[i + 1] = clamp255(cf * (d[i + 1] - 128) + 128 + add);
      d[i + 2] = clamp255(cf * (d[i + 2] - 128) + 128 + add);
    }
  }
  g.putImageData(img, 0, 0);
  return out;
}
