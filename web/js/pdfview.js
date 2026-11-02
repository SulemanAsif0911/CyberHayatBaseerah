// Page viewer on top of the PDFium engine: layout, zoom, lazy drawing, text layer, links, forms, find.
// Zoom works on a fixed anchor (page + fraction inside the page), so the spot you pinch stays under your fingers.
import { buildFormLayer } from './formlayer.js';

export const CSS_UNITS = 96 / 72;
const GAP = 8, MIN_Z = 0.25, MAX_Z = 6;
const dprNow = () => Math.min(window.devicePixelRatio || 1, 3);
const MAXPX = (navigator.deviceMemory && navigator.deviceMemory <= 2) ? 4e6 : 8e6;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const tick = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

class Bus {
  constructor() { this.m = new Map(); }
  on(n, f) { (this.m.get(n) || this.m.set(n, new Set()).get(n)).add(f); }
  off(n, f) { const s = this.m.get(n); if (s) s.delete(f); }
  dispatch(n, d) { const s = this.m.get(n); if (s) [...s].forEach((f) => { try { f(d || {}); } catch (e) { console.error(e); } }); }
}

export class PdfiumViewer {
  constructor({ container, viewer }) {
    this.container = container; this.el = viewer; this.bus = new Bus();
    this.pdf = null; this.pages = []; this.offs = []; this.gen = 0;
    this.scale = 1; this.scaleValue = 'page-width'; this._mode = 0; this.cur = 0;
    this._pumping = false; this._rq = 0; this._idle = 0; this.find = { q: '', list: [], idx: -1, token: 0 };
    this.pinching = false;
    this.el.classList.add('pdfViewer');
    this.el.style.setProperty('--k', this.k);
    container.addEventListener('scroll', () => this._onScroll(), { passive: true });
    if (window.ResizeObserver) {
      let t = 0;
      new ResizeObserver(() => { clearTimeout(t); t = setTimeout(() => this._onResize(), 70); }).observe(container);
    }
    this._gestures();
    this.bus.on('find', (e) => this._find(e));
    this.bus.on('findbarclose', () => this._clearFind());
    this.el.addEventListener('click', (e) => {
      const a = e.target.closest && e.target.closest('a[data-page]');
      if (a) { e.preventDefault(); this.currentPageNumber = +a.dataset.page; }
    });
  }

  get k() { return this.scale * CSS_UNITS; }
  get pagesCount() { return this.pages.length; }
  getPageView(i) { return this.pages[i]; }
  get currentPageNumber() { return this.cur + 1; }
  set currentPageNumber(n) { this.goTo(n); }
  get currentScale() { return this.scale; }
  set currentScale(v) { this.scaleValue = String(v); this.setScale(+v); }
  get currentScaleValue() { return this.scaleValue; }
  set currentScaleValue(v) {
    if (!this.pages.length) { this.scaleValue = v; return; }
    if (/^[\d.]+$/.test(v)) { this.scaleValue = v; this.setScale(parseFloat(v), null, v); return; }
    this.scaleValue = v;
    this.setScale(this._presetScale(v), this._centerAnchor(true), v, true);
  }
  get scrollMode() { return this._mode; }
  set scrollMode(m) {
    m = m === 1 ? 1 : m === 3 ? 3 : 0;
    if (m === this._mode && this.pages.length) { return; }
    this._mode = m;
    this.el.classList.toggle('scrollHorizontal', m === 1);
    this.el.classList.toggle('pageMode', m === 3);
    this._computeLayout(); this._showMode();
    if (this.pages.length) { this.goTo(this.cur + 1); this._schedule(); }
  }

  // ------------------------------------------------------------------------------------ document
  setDocument(pdf) {
    this.gen++; this._teardown();
    this.pdf = pdf;
    if (!pdf) return;
    const sizes = pdf.pageSizes();
    const frag = document.createDocumentFragment();
    this.pages = sizes.map((s, i) => {
      const div = document.createElement('div');
      div.className = 'page'; div.dataset.pageNumber = String(i + 1);
      div.style.setProperty('--pw', s.w); div.style.setProperty('--ph', s.h);
      frag.appendChild(div);
      return { i, n: i + 1, w0: s.w, h0: s.h, div, wrapper: null, canvas: null, tl: null, ll: null, fl: null, hl: null, pdfPage: null, viewport: null, sig: '', region: null, built: false, active: false };
    });
    this.el.replaceChildren(frag);
    this.cur = 0;
    this._computeLayout(); this._showMode();
    const gen = this.gen;
    Promise.resolve().then(() => { if (gen === this.gen) { this.bus.dispatch('pagesinit', {}); this._onScroll(); this._schedule(); } });
  }
  _teardown() {
    for (const p of this.pages) this._release(p);
    this.pages = []; this.offs = []; this.el.replaceChildren(); this._clearFind();
  }

  // ------------------------------------------------------------------------------------ layout
  _computeLayout() {
    const k = this.k, horiz = this._mode === 1;
    let pos = GAP; this.offs = [];
    for (const p of this.pages) { this.offs.push(pos); pos += (horiz ? p.w0 : p.h0) * k + 2 * GAP; }
  }
  _showMode() {
    const paged = this._mode === 3;
    this.pages.forEach((p, i) => { p.div.style.display = paged && i !== this.cur ? 'none' : ''; });
  }
  _axis() { return this._mode === 1 ? { s: this.container.scrollLeft, len: this.container.clientWidth } : { s: this.container.scrollTop, len: this.container.clientHeight }; }
  _extent(p) { return (this._mode === 1 ? p.w0 : p.h0) * this.k; }
  _visible() {
    const n = this.pages.length; if (!n) return [0, -1];
    if (this._mode === 3) return [this.cur, this.cur];
    const { s, len } = this._axis(), o = this.offs;
    let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (o[mid] <= s) lo = mid; else hi = mid - 1; }
    let a = lo; if (o[a] + this._extent(this.pages[a]) < s && a < n - 1) a++;
    let b = a; while (b + 1 < n && o[b + 1] < s + len) b++;
    return [a, b];
  }
  _onScroll() {
    if (!this.pages.length) return;
    if (this._mode !== 3) {
      const [a, b] = this._visible(), { s, len } = this._axis();
      let best = a, bestV = -1;
      for (let i = a; i <= b; i++) {
        const st = this.offs[i], en = st + this._extent(this.pages[i]);
        const v = Math.min(en, s + len) - Math.max(st, s);
        if (v > bestV + 1) { bestV = v; best = i; }
      }
      this._setCur(best);
    }
    this._schedule();
    clearTimeout(this._idle); this._idle = setTimeout(() => this._schedule(true), 140);
  }
  _setCur(i) {
    if (i === this.cur) return;
    this.cur = i;
    this.bus.dispatch('pagechanging', { pageNumber: i + 1 });
  }
  goTo(n) {
    if (!this.pages.length) return;
    n = clamp(Math.round(n) || 1, 1, this.pages.length);
    const i = n - 1;
    if (this._mode === 3) {
      const ch = i !== this.cur; this.cur = i; this._showMode();
      this.container.scrollTop = 0; this.container.scrollLeft = 0;
      if (ch) this.bus.dispatch('pagechanging', { pageNumber: n });
    } else if (this._mode === 1) this.container.scrollLeft = this.offs[i] - GAP;
    else this.container.scrollTop = this.offs[i] - GAP;
    if (this._mode !== 3) this._onScroll();
    this._schedule();
  }
  nextPage() { this.goTo(this.cur + 2); }
  previousPage() { this.goTo(this.cur); }
  update() { this._onScroll(); }
  _onResize() {
    if (!this.pages.length || this.pinching) return;
    if (!/^[\d.]+$/.test(this.scaleValue)) this.setScale(this._presetScale(this.scaleValue), this._centerAnchor(true), this.scaleValue, true);
    else this._schedule();
  }

  // ------------------------------------------------------------------------------------ zoom
  _presetScale(v) {
    const p = this.pages[this.cur] || this.pages[0];
    const cw = Math.max(50, Math.min(this.container.clientWidth, 1000) - 2 * GAP), ch = Math.max(50, this.container.clientHeight - 2 * GAP);
    const fw = cw / (p.w0 * CSS_UNITS), fh = ch / (p.h0 * CSS_UNITS);
    switch (v) {
      case 'page-fit': return Math.min(fw, fh);
      case 'page-actual': return 1;
      case 'auto': return Math.min(fw, 1.25);
      default: return fw;      // page-width
    }
  }
  _anchorAt(cx, cy, forceCenterX) {
    const cr = this.container.getBoundingClientRect();
    let i = this.cur;
    if (this._mode !== 3) {
      const a = (this._mode === 1 ? cx - cr.left + this.container.scrollLeft : cy - cr.top + this.container.scrollTop);
      const o = this.offs; let lo = 0, hi = o.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (o[mid] <= a) lo = mid; else hi = mid - 1; }
      i = lo;
    }
    const r = this.pages[i].div.getBoundingClientRect();
    return { i, fx: forceCenterX ? 0.5 : clamp((cx - r.left) / Math.max(1, r.width), -2, 3), fy: clamp((cy - r.top) / Math.max(1, r.height), -2, 3), sx: forceCenterX ? cr.width / 2 : cx - cr.left, sy: cy - cr.top };
  }
  _centerAnchor(centerX) {
    const cr = this.container.getBoundingClientRect();
    // keep the top of the current page where it is when re-fitting; otherwise zoom about the middle
    if (centerX) {
      const r = this.pages[this.cur].div.getBoundingClientRect();
      const sy = clamp(r.top - cr.top, 0, cr.height * 0.5);
      return { i: this.cur, fx: 0.5, fy: r.top - cr.top >= 0 ? 0 : clamp((cr.top - r.top) / Math.max(1, r.height), 0, 1), sx: cr.width / 2, sy: r.top - cr.top >= 0 ? sy : 0 };
    }
    return this._anchorAt(cr.left + cr.width / 2, cr.top + cr.height / 2);
  }
  _restore(a, sx = a.sx, sy = a.sy) {
    const c = this.container;
    for (let pass = 0; pass < 2; pass++) {
      const r = this.pages[a.i].div.getBoundingClientRect(), cr = c.getBoundingClientRect();
      const px = cr.left + sx - a.fx * r.width, py = cr.top + sy - a.fy * r.height;
      c.scrollLeft += r.left - px; c.scrollTop += r.top - py;
    }
  }
  /** Sets the zoom (PDF.js-style factor: 1 = 96 dpi) keeping the anchor point still. */
  setScale(s, anchor, preset, force) {
    s = clamp(s, MIN_Z, MAX_Z);
    if (!this.pages.length) { this.scale = s; this.el.style.setProperty('--k', this.k); return; }
    if (!force && Math.abs(s - this.scale) < 1e-4) return;
    const a = anchor || this._centerAnchor(false);
    if (!preset) this.scaleValue = String(s);
    this.scale = s;
    this.el.style.setProperty('--k', this.k);
    this._computeLayout();
    this._restore(a);
    this.bus.dispatch('scalechanging', { scale: s, presetValue: preset && !/^[\d.]+$/.test(preset) ? preset : undefined });
    this._onScroll(); this._schedule(true);
  }
  /** Animated zoom about a screen point (double-tap). */
  zoomAnimated(target, cx, cy) {
    target = clamp(target, MIN_Z, MAX_Z);
    const a = this._anchorAt(cx, cy), f = target / this.scale;
    const er = this.el.getBoundingClientRect();
    this.pinching = true;
    this.el.style.transformOrigin = `${cx - er.left}px ${cy - er.top}px`;
    this.el.style.transition = 'transform .2s ease-out';
    this.el.style.transform = `scale(${f})`;
    setTimeout(() => {
      this.el.style.transition = ''; this.el.style.transform = ''; this.el.style.transformOrigin = '';
      this.pinching = false;
      this.setScale(target, a);
    }, 210);
  }
  _gestures() {
    const c = this.container;
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const mid = (t) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
    let pz = null;
    c.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 2 || !this.pages.length) return;
      e.preventDefault();
      const m = mid(e.touches), er = this.el.getBoundingClientRect();
      pz = { d0: dist(e.touches), m0: m, m, s0: this.scale, f: 1, a: this._anchorAt(m.x, m.y) };
      this.pinching = true; c.classList.add('pinching');
      this.el.style.transition = '';
      this.el.style.transformOrigin = `${m.x - er.left}px ${m.y - er.top}px`;
    }, { passive: false });
    c.addEventListener('touchmove', (e) => {
      if (!pz || e.touches.length !== 2) return;
      e.preventDefault();
      const m = mid(e.touches);
      pz.f = clamp(dist(e.touches) / pz.d0, MIN_Z / pz.s0, MAX_Z / pz.s0);
      pz.m = m;
      this.el.style.transform = `translate(${m.x - pz.m0.x}px,${m.y - pz.m0.y}px) scale(${pz.f})`;
    }, { passive: false });
    const end = (e) => {
      if (!pz || e.touches.length >= 2) return;
      const p = pz; pz = null;
      this.el.style.transform = ''; this.el.style.transformOrigin = '';
      c.classList.remove('pinching'); this.pinching = false;
      if (Math.abs(p.f - 1) > 0.015) {
        const cr = c.getBoundingClientRect();
        this.scaleValue = String(p.s0 * p.f);
        this.setScale(p.s0 * p.f, Object.assign({}, p.a, { sx: p.m.x - cr.left, sy: p.m.y - cr.top }));
      }
    };
    c.addEventListener('touchend', end, { passive: true });
    c.addEventListener('touchcancel', end, { passive: true });
    c.addEventListener('wheel', (e) => {
      if (!e.ctrlKey || !this.pages.length) return;
      e.preventDefault();
      this.setScale(this.scale * Math.exp(-e.deltaY * 0.01), this._anchorAt(e.clientX, e.clientY));
    }, { passive: false });
  }

  // ------------------------------------------------------------------------------------ drawing
  _schedule(idle) {
    if (idle) this._wantIdle = true;
    if (this._rq) return;
    this._rq = requestAnimationFrame(() => { this._rq = 0; this._pump(); });
  }
  async _pump() {
    if (this._pumping) { this._again = true; return; }
    this._pumping = true;
    const gen = this.gen;
    try {
      do {
        this._again = false;
        if (this.pinching || !this.pages.length) break;
        const [a, b] = this._visible();
        const lo = Math.max(0, a - 1), hi = Math.min(this.pages.length - 1, b + 1);
        for (const p of this.pages) if (p.active && (p.i < a - 4 || p.i > b + 4)) this._release(p);
        const act = this.pages.filter((p) => p.active);
        if (act.length > 10) { const mid = (a + b) / 2; act.sort((x, y) => Math.abs(y.i - mid) - Math.abs(x.i - mid)).slice(0, act.length - 10).forEach((p) => { if (p.i < a || p.i > b) this._release(p); }); }
        const order = []; for (let i = a; i <= b; i++) order.push(i);
        if (lo < a) order.push(lo); if (hi > b) order.push(hi);
        for (const i of order) {
          if (gen !== this.gen) return;
          const p = this.pages[i];
          if (p && this._needs(p)) { await this._draw(p); if (this._again) break; }
        }
      } while (this._again);
    } finally { this._pumping = false; this._wantIdle = false; }
  }
  _plan(p) {
    const k = this.k, dpr = dprNow();
    let ppp = k * dpr;
    const fullPx = p.w0 * ppp * p.h0 * ppp;
    if (fullPx <= MAXPX * (this.forceFull ? 2 : 1)) return { full: true, ppp, clip: null, sig: `f|${ppp.toFixed(3)}` };
    const cr = this.container.getBoundingClientRect(), r = p.div.getBoundingClientRect();
    const padX = cr.width * 0.25, padY = cr.height * 0.25;
    const x0 = clamp(cr.left - padX - r.left, 0, r.width), x1 = clamp(cr.right + padX - r.left, 0, r.width);
    const y0 = clamp(cr.top - padY - r.top, 0, r.height), y1 = clamp(cr.bottom + padY - r.top, 0, r.height);
    let wx = Math.max(8, (x1 - x0) / k), wy = Math.max(8, (y1 - y0) / k);
    if (wx * wy * ppp * ppp > MAXPX) ppp = Math.sqrt(MAXPX / (wx * wy));
    const vw = p.w0 * ppp, vh = p.h0 * ppp;
    const cx = Math.floor((x0 / k) * ppp), cy = Math.floor((y0 / k) * ppp);
    const cw = Math.min(Math.ceil(wx * ppp) + 2, Math.round(vw) - cx), ch = Math.min(Math.ceil(wy * ppp) + 2, Math.round(vh) - cy);
    return { full: false, ppp, clip: { x: cx, y: cy, w: Math.max(1, cw), h: Math.max(1, ch) }, vw, vh, css: { x0, y0, x1, y1 }, sig: `r|${ppp.toFixed(3)}|${cx},${cy},${cw},${ch}` };
  }
  _needs(p) {
    if (!p.sig) return true;
    const k = this.k, dpr = dprNow(), ppp = k * dpr;
    if (p.region && p.region.full) return p.sig !== `f|${ppp.toFixed(3)}` && Math.abs(p.ppp - ppp) > 1e-3 * ppp;
    // windowed page: refresh when the visible part leaves the drawn window, or the zoom changed
    if (!p.region || Math.abs(p.ppp / ppp - 1) > 0.5) return true;
    const cr = this.container.getBoundingClientRect(), r = p.div.getBoundingClientRect();
    const f = p.region, w = r.width, h = r.height;
    const dx0 = r.left + f.fx0 * w, dx1 = dx0 + f.fw * w, dy0 = r.top + f.fy0 * h, dy1 = dy0 + f.fh * h;
    const vx0 = Math.max(cr.left, r.left), vx1 = Math.min(cr.right, r.right), vy0 = Math.max(cr.top, r.top), vy1 = Math.min(cr.bottom, r.bottom);
    if (vx1 <= vx0 || vy1 <= vy0) return false;
    const tol = 2;
    return vx0 < dx0 - tol && dx0 > r.left + tol || vx1 > dx1 + tol && dx1 < r.right - tol || vy0 < dy0 - tol && dy0 > r.top + tol || vy1 > dy1 + tol && dy1 < r.bottom - tol || Math.abs(this.k * dpr / p.ppp - 1) > 0.02;
  }
  async _ensureDom(p) {
    if (p.wrapper) return;
    p.pdfPage = await this.pdf.getPage(p.n);
    p.viewport = p.pdfPage.getViewport({ scale: this.k, rotation: p.pdfPage.rotate });
    const mk = (cls) => { const d = document.createElement('div'); d.className = cls; return d; };
    p.wrapper = mk('canvasWrapper'); p.hl = mk('findLayer layer'); p.tl = mk('textLayer layer'); p.ll = mk('linkLayer layer'); p.fl = mk('formLayer layer');
    for (const L of [p.hl, p.tl, p.ll, p.fl]) { L.style.width = p.w0 + 'px'; L.style.height = p.h0 + 'px'; }
    p.div.prepend(p.wrapper, p.hl, p.tl, p.ll, p.fl);
    this.bus.dispatch('pagerender', { pageNumber: p.n });
  }
  async _draw(p) {
    const gen = this.gen;
    await this._ensureDom(p);
    if (gen !== this.gen) return;
    p.active = true;
    const plan = this._plan(p);
    const vp = p.pdfPage.getViewport({ scale: plan.ppp, rotation: p.pdfPage.rotate });
    const cv = document.createElement('canvas');
    const W = plan.full ? Math.max(1, Math.round(vp.width)) : plan.clip.w, H = plan.full ? Math.max(1, Math.round(vp.height)) : plan.clip.h;
    cv.width = W; cv.height = H;
    let fx0 = 0, fy0 = 0, fw = 1, fh = 1;
    if (!plan.full) { fx0 = plan.clip.x / vp.width; fy0 = plan.clip.y / vp.height; fw = plan.clip.w / vp.width; fh = plan.clip.h / vp.height; }
    cv.style.cssText = `position:absolute;left:${fx0 * 100}%;top:${fy0 * 100}%;width:${fw * 100}%;height:${fh * 100}%`;
    const g = cv.getContext('2d', { alpha: false });
    await tick();
    if (gen !== this.gen) return;
    try { await p.pdfPage.render({ canvasContext: g, viewport: vp, clip: plan.full ? null : plan.clip }).promise; } catch (e) { console.error(e); return; }
    if (gen !== this.gen || !p.wrapper) return;
    p.wrapper.replaceChildren(cv);
    p.canvas = cv; p.sig = plan.sig; p.ppp = plan.ppp; p.region = { fx0, fy0, fw, fh, full: plan.full };
    p.viewport = p.pdfPage.getViewport({ scale: this.k, rotation: p.pdfPage.rotate });
    this.bus.dispatch('pagerendered', { pageNumber: p.n });
    if (!p.built) { p.built = true; this._buildLayers(p, gen); }
    this._paintFind(p);
  }
  _release(p) {
    if (!p.active && !p.wrapper) return;
    p.active = false; p.sig = ''; p.region = null; p.canvas = null; p.built = false;
    if (p.wrapper) { const c = p.wrapper.firstChild; if (c) { c.width = c.height = 0; } p.wrapper.replaceChildren(); }
    for (const L of [p.hl, p.tl, p.ll, p.fl]) if (L) L.textContent = '';
  }

  // ------------------------------------------------------------------------------------ overlays
  async _buildLayers(p, gen) {
    const vp1 = p.pdfPage.getViewport({ scale: 1, rotation: p.pdfPage.rotate });
    try {
      const tc = await p.pdfPage.getTextContent();
      if (gen !== this.gen || !p.built) return;
      const meas = this._meas || (this._meas = document.createElement('canvas').getContext('2d'));
      meas.font = '100px sans-serif';
      const frag = document.createDocumentFragment();
      for (const it of tc.items) {
        if (!it.str) continue;
        const m = vp1.transform, a = it.transform;
        const t = [m[0] * a[0] + m[2] * a[1], m[1] * a[0] + m[3] * a[1], m[0] * a[2] + m[2] * a[3], m[1] * a[2] + m[3] * a[3], m[0] * a[4] + m[2] * a[5] + m[4], m[1] * a[4] + m[3] * a[5] + m[5]];
        const size = Math.hypot(t[2], t[3]); if (!(size > 0.5)) continue;
        const ang = Math.atan2(t[1], t[0]);
        const nat = meas.measureText(it.str).width * size / 100, target = it.width * Math.hypot(m[0], m[1]);
        const sx = nat > 0 && target > 0 ? target / nat : 1;
        const s = document.createElement('span');
        s.textContent = it.str;
        s.style.cssText = `left:${(t[4] + 0.8 * size * Math.sin(ang)).toFixed(2)}px;top:${(t[5] - 0.8 * size * Math.cos(ang)).toFixed(2)}px;font-size:${size.toFixed(2)}px;transform:rotate(${ang.toFixed(4)}rad) scaleX(${sx.toFixed(4)})`;
        frag.appendChild(s);
      }
      p.tl.replaceChildren(frag);
    } catch (e) { /* page has no text */ }
    try {
      const links = await p.pdfPage.getLinks();
      if (gen !== this.gen || !p.built) return;
      const frag = document.createDocumentFragment();
      for (const l of links) {
        const [x0, y0] = vp1.convertToViewportPoint(l.rect.l, l.rect.b), [x1, y1] = vp1.convertToViewportPoint(l.rect.r, l.rect.t);
        const a = document.createElement('a');
        a.style.cssText = `left:${Math.min(x0, x1)}px;top:${Math.min(y0, y1)}px;width:${Math.abs(x1 - x0)}px;height:${Math.abs(y1 - y0)}px`;
        if (l.url) { a.href = l.url; a.rel = 'noopener noreferrer'; a.target = '_blank'; } else { a.href = '#'; a.dataset.page = String(l.pageIndex + 1); }
        frag.appendChild(a);
      }
      p.ll.replaceChildren(frag);
    } catch (e) { /* no links */ }
    try {
      await buildFormLayer(this.pdf, p.i, p.fl, vp1, () => { const s = this.pdf.annotationStorage; if (s.onSetModified) s.onSetModified(); this.bus.dispatch('formchanged', {}); });
    } catch (e) { /* no form */ }
  }

  // ------------------------------------------------------------------------------------ find
  _clearFind() {
    this.find.token++; this.find.q = ''; this.find.list = []; this.find.idx = -1;
    for (const p of this.pages) if (p.hl) p.hl.textContent = '';
  }
  async _find(e) {
    const q = (e.query || '').trim();
    if (!this.pdf || !q) return this._clearFind();
    const F = this.find;
    if (e.type === 'again' && q === F.q && F.list.length) {
      F.idx = (F.idx + (e.findPrevious ? -1 : 1) + F.list.length) % F.list.length;
      this._reportFind(); this._focusMatch(); return;
    }
    const token = ++F.token; F.q = q; F.list = []; F.idx = -1;
    this.bus.dispatch('updatefindcontrolstate', { state: 3, matchesCount: { current: 0, total: 0 } });
    const startPage = this.cur;
    for (let i = 0; i < this.pages.length; i++) {
      if (token !== F.token) return;
      const pg = await this.pdf.getPage(i + 1);
      const found = await pg.find(q, { matchCase: !!e.caseSensitive });
      for (const rects of found) F.list.push({ page: i, rects });
      if (i % 12 === 11) { await new Promise((r) => setTimeout(r, 0)); }
    }
    if (token !== F.token) return;
    F.idx = F.list.length ? Math.max(0, F.list.findIndex((m) => m.page >= startPage)) : -1;
    if (F.list.length && F.list.findIndex((m) => m.page >= startPage) < 0) F.idx = 0;
    this._reportFind(); this._focusMatch();
  }
  _reportFind() {
    const F = this.find, mc = { current: F.idx + 1, total: F.list.length };
    this.bus.dispatch('updatefindmatchescount', { matchesCount: mc });
    this.bus.dispatch('updatefindcontrolstate', { state: F.list.length ? 0 : 1, matchesCount: mc });
  }
  _focusMatch() {
    const F = this.find, m = F.list[F.idx];
    for (const p of this.pages) if (p.built) this._paintFind(p);
    if (!m) return;
    const p = this.pages[m.page];
    if (this._mode === 3) this.goTo(m.page + 1);
    const vp1 = this.pages[m.page].w0 ? null : null; void vp1;
    const r = m.rects[0], rot = this._rot(p);
    const [x0, y0] = rot.convertToViewportPoint(r.l, r.b), [x1, y1] = rot.convertToViewportPoint(r.r, r.t);
    const k = this.k, cx = (x0 + x1) / 2 * k, cy = Math.min(y0, y1) * k;
    const c = this.container;
    if (this._mode === 1) c.scrollLeft = this.offs[m.page] + cx - c.clientWidth / 2;
    else {
      if (this._mode !== 3) c.scrollTop = this.offs[m.page] + cy - c.clientHeight * 0.35; else c.scrollTop = cy - c.clientHeight * 0.35;
      const pr = p.div.offsetLeft;
      if (cx + pr < c.scrollLeft + 24 || cx + pr > c.scrollLeft + c.clientWidth - 24) c.scrollLeft = pr + cx - c.clientWidth / 2;
    }
    this._onScroll();
  }
  _rot(p) {
    const pg = p.pdfPage || null;
    if (pg) return pg.getViewport({ scale: 1, rotation: pg.rotate });
    return { convertToViewportPoint: (x, y) => [x, p.h0 - y] };
  }
  _paintFind(p) {
    if (!p.hl) return;
    p.hl.textContent = '';
    const F = this.find; if (!F.list.length || !p.pdfPage) return;
    const vp1 = p.pdfPage.getViewport({ scale: 1, rotation: p.pdfPage.rotate }), frag = document.createDocumentFragment();
    F.list.forEach((m, mi) => {
      if (m.page !== p.i) return;
      for (const r of m.rects) {
        const [x0, y0] = vp1.convertToViewportPoint(r.l, r.b), [x1, y1] = vp1.convertToViewportPoint(r.r, r.t);
        const d = document.createElement('div');
        d.className = 'hit' + (mi === F.idx ? ' cur' : '');
        d.style.cssText = `left:${Math.min(x0, x1)}px;top:${Math.min(y0, y1)}px;width:${Math.abs(x1 - x0)}px;height:${Math.abs(y1 - y0)}px`;
        frag.appendChild(d);
      }
    });
    p.hl.appendChild(frag);
  }
}
