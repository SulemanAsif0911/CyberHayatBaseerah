// PDFium (WebAssembly) engine with a small PDF.js-compatible facade, so the rest of the app can ask
// for pages, viewports, rendered bitmaps, text runs, links and outlines without caring who draws them.
import { init } from './vendor/pdfium/index.browser.js';

let M = null, initP = null, SC = 0;
export function ready() {
  return initP || (initP = (async () => {
    const res = await fetch(new URL('vendor/pdfium/pdfium.wasm', import.meta.url));
    M = await init({ wasmBinary: await res.arrayBuffer() });
    M.PDFiumExt_Init();
    SC = M.pdfium._malloc(512);          // scratch for out-parameters
    return M;
  })());
}

const P = () => M.pdfium;
const heap = () => P().HEAPU8;
const mal = (n) => P()._malloc(n), fre = (p) => P()._free(p);
const f64 = (p) => P().getValue(p, 'double'), f32 = (p) => P().getValue(p, 'float'), i32 = (p) => P().getValue(p, 'i32');
const cstr = (s) => { const n = s.length * 3 + 1, p = mal(n); P().stringToUTF8(s, p, n); return p; };
const utf16le = (p, bytes) => { const e = bytes - 2; return e > 0 ? new TextDecoder('utf-16le').decode(heap().subarray(p, p + e)) : ''; };
function readUtf16(call) {            // call(buf, len) -> byte length incl. terminator
  const n = call(0, 0);
  if (!(n > 2)) return '';
  const b = mal(n); call(b, n);
  const s = utf16le(b, n); fre(b); return s;
}
export const AnnotationMode = { DISABLE: 0, ENABLE: 1, ENABLE_FORMS: 2, ENABLE_STORAGE: 3 };

// ---- geometry (same maths as PDF.js' PageViewport) -----------------------------------------------
class Viewport {
  constructor(viewBox, scale, rotation) {
    this.viewBox = viewBox; this.scale = scale; this.rotation = rotation;
    const [x0, y0, x1, y1] = viewBox, cx = (x1 + x0) / 2, cy = (y1 + y0) / 2;
    let a, b, c, d;
    switch (((rotation % 360) + 360) % 360) {
      case 90: a = 0; b = 1; c = 1; d = 0; break;
      case 180: a = -1; b = 0; c = 0; d = 1; break;
      case 270: a = 0; b = -1; c = -1; d = 0; break;
      default: a = 1; b = 0; c = 0; d = -1;
    }
    let ox, oy;
    if (a === 0) { ox = Math.abs(cy - y0) * scale; oy = Math.abs(cx - x0) * scale; this.width = Math.abs(y1 - y0) * scale; this.height = Math.abs(x1 - x0) * scale; }
    else { ox = Math.abs(cx - x0) * scale; oy = Math.abs(cy - y0) * scale; this.width = Math.abs(x1 - x0) * scale; this.height = Math.abs(y1 - y0) * scale; }
    this.transform = [a * scale, b * scale, c * scale, d * scale, ox - a * scale * cx - c * scale * cy, oy - b * scale * cx - d * scale * cy];
  }
  convertToViewportPoint(x, y) { const m = this.transform; return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]]; }
  convertToPdfPoint(x, y) {
    const m = this.transform, d = m[0] * m[3] - m[1] * m[2];
    const px = x - m[4], py = y - m[5];
    return [(px * m[3] - py * m[2]) / d, (-px * m[1] + py * m[0]) / d];
  }
  clone(o = {}) { return new Viewport(this.viewBox, o.scale ?? this.scale, o.rotation ?? this.rotation); }
}
const transform = (m1, m2) => [
  m1[0] * m2[0] + m1[2] * m2[1], m1[1] * m2[0] + m1[3] * m2[1], m1[0] * m2[2] + m1[2] * m2[3], m1[1] * m2[2] + m1[3] * m2[3],
  m1[0] * m2[4] + m1[2] * m2[5] + m1[4], m1[1] * m2[4] + m1[3] * m2[5] + m1[5]];

// ---- document ---------------------------------------------------------------------------------------
class PdfiumDoc {
  constructor(handle, dataPtr, bytesLen) {
    this.h = handle; this.dataPtr = dataPtr; this.size = bytesLen;
    this.numPages = M.FPDF_GetPageCount(handle);
    this.pages = new Map(); this.open = new Map(); this.destroyed = false;
    this.fingerprints = [String(bytesLen)];
    this.formValues = new Map();
    const that = this;
    this.annotationStorage = { get size() { return that.formValues.size; }, onSetModified: null, onResetModified: null };
    const rev = M.FPDF_GetSecurityHandlerRevision(handle);
    this.isEncrypted = rev !== -1 && rev !== 0xFFFFFFFF;
  }
  /** Page handle, cached (small LRU). Safe because every use is synchronous. */
  _ph(i) {
    let h = this.open.get(i);
    if (h) { this.open.delete(i); this.open.set(i, h); return h; }
    h = M.FPDF_LoadPage(this.h, i);
    if (!h) throw new Error('Could not load page ' + (i + 1));
    this.open.set(i, h);
    if (this.open.size > 6) { const k = this.open.keys().next().value; M.FPDF_ClosePage(this.open.get(k)); this.open.delete(k); }
    return h;
  }
  async getPage(n) {
    if (n < 1 || n > this.numPages) throw new Error('Invalid page request.');
    let p = this.pages.get(n);
    if (!p) { p = new PdfiumPage(this, n - 1); this.pages.set(n, p); }
    return p;
  }
  /** Displayed size (points, rotation applied) of every page, without loading them. */
  pageSizes() {
    const out = [];
    for (let i = 0; i < this.numPages; i++) {
      if (M.FPDF_GetPageSizeByIndexF(this.h, i, SC)) out.push({ w: f32(SC), h: f32(SC + 4) });
      else out.push({ w: 595, h: 842 });
    }
    return out;
  }
  async getPageIndex(ref) { return ref && ref.pageIndex !== undefined ? ref.pageIndex : 0; }
  async getMetadata() {
    const info = {};
    const keys = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate'];
    for (const k of keys) {
      const v = readUtf16((b, l) => M.FPDF_GetMetaText(this.h, k, b, l));
      if (v) info[k] = v;
    }
    const ver = SC; if (M.FPDF_GetFileVersion(this.h, ver)) { const v = i32(ver); info.PDFFormatVersion = (v / 10).toFixed(1); }
    return { info };
  }
  async getOutline() {
    const walk = (bm) => {
      const out = [];
      for (let b = M.FPDFBookmark_GetFirstChild(this.h, bm); b; b = M.FPDFBookmark_GetNextSibling(this.h, b)) {
        const title = readUtf16((buf, len) => M.FPDFBookmark_GetTitle(b, buf, len));
        let dest = M.FPDFBookmark_GetDest(this.h, b), url = null;
        const act = M.FPDFBookmark_GetAction(b);
        if (!dest && act) {
          const t = M.FPDFAction_GetType(act);
          if (t === 1) dest = M.FPDFAction_GetDest(this.h, act);
          else if (t === 3) url = this._uri(act);
        }
        let pageIndex = null;
        if (dest) { const pi = M.FPDFDest_GetDestPageIndex(this.h, dest); if (pi >= 0) pageIndex = pi; }
        out.push({ title, pageIndex, url, items: walk(b) });
      }
      return out;
    };
    const o = walk(0);
    return o.length ? o : null;
  }
  _uri(act) {
    const n = M.FPDFAction_GetURIPath(this.h, act, 0, 0);
    if (!(n > 1)) return '';
    const b = mal(n); M.FPDFAction_GetURIPath(this.h, act, b, n);
    const s = new TextDecoder().decode(heap().subarray(b, b + n - 1)); fre(b); return s;
  }
  hasForm() { try { return M.FPDF_GetFormType(this.h) > 0; } catch (e) { return false; } }
  /** Applies values typed into form fields (viewer overlay) and returns new PDF bytes. */
  async saveDocument(srcBytes) {
    const { PDFDocument } = window.PDFLib;
    const doc = await PDFDocument.load(srcBytes || this.srcBytes, { ignoreEncryption: true, updateMetadata: false });
    const form = doc.getForm();
    for (const [name, v] of this.formValues) {
      try {
        const f = form.getField(name), L = window.PDFLib;
        if (f instanceof L.PDFTextField) f.setText(String(v));
        else if (f instanceof L.PDFCheckBox) { v ? f.check() : f.uncheck(); }
        else if (f instanceof L.PDFRadioGroup || f instanceof L.PDFDropdown) f.select(String(v));
        else if (f instanceof L.PDFOptionList) f.select(Array.isArray(v) ? v : [String(v)]);
      } catch (e) { /* unknown field */ }
    }
    return doc.save();
  }
  destroy() {
    if (this.destroyed) return; this.destroyed = true;
    for (const h of this.open.values()) { try { M.FPDF_ClosePage(h); } catch (e) { /* closed */ } }
    this.open.clear(); this.pages.clear();
    try { M.FPDF_CloseDocument(this.h); } catch (e) { /* closed */ }
    if (this.dataPtr) fre(this.dataPtr); this.dataPtr = 0;
  }
}

const RENDER_FLAGS = 0x01 | 0x10 | 0x200;   // annotations, RGBA byte order, limited image cache
const BAND_PIXELS = 4_000_000;

class PdfiumPage {
  constructor(doc, idx) {
    this.doc = doc; this.idx = idx; this.pageNumber = idx + 1;
    const h = doc._ph(idx);
    this.rotate = (M.FPDFPage_GetRotation(h) * 90) % 360;
    const f = SC;
    let ok = M.FPDFPage_GetCropBox(h, f, f + 4, f + 8, f + 12);
    let box = ok ? [f32(f), f32(f + 4), f32(f + 8), f32(f + 12)] : null;
    if (!box || !(box[2] > box[0]) || !(box[3] > box[1])) {
      ok = M.FPDFPage_GetMediaBox(h, f, f + 4, f + 8, f + 12);
      box = ok ? [f32(f), f32(f + 4), f32(f + 8), f32(f + 12)] : null;
    }
    if (!box || !(box[2] > box[0]) || !(box[3] > box[1])) box = [0, 0, 612, 792];
    this.view = [Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.max(box[0], box[2]), Math.max(box[1], box[3])];
    this._text = null; this._links = null;
  }
  getViewport({ scale = 1, rotation } = {}) { return new Viewport(this.view, scale, rotation === undefined || rotation === null ? this.rotate : rotation); }

  /** Draws into canvasContext. opts.clip = {x,y,w,h}: only that window of the viewport (device px) is drawn at the canvas origin. */
  render({ canvasContext, viewport, clip, background = '#ffffff' }) {
    let cancelled = false;
    const promise = (async () => {
      const cv = canvasContext.canvas;
      const W = clip ? clip.w : cv.width, H = clip ? clip.h : cv.height;
      const cx = clip ? clip.x : 0, cy = clip ? clip.y : 0;
      const sizeX = Math.round(viewport.width), sizeY = Math.round(viewport.height);
      const extra = ((((viewport.rotation - this.rotate) / 90) % 4) + 4) % 4;
      const rows = Math.max(16, Math.min(H, Math.floor(BAND_PIXELS / Math.max(1, W))));
      for (let y0 = 0; y0 < H; y0 += rows) {
        if (cancelled) return;
        const bh = Math.min(rows, H - y0);
        const h = this.doc._ph(this.idx);
        const bmp = M.FPDFBitmap_Create(W, bh, 1);
        if (!bmp) throw new Error('Out of memory while drawing the page.');
        M.FPDFBitmap_FillRect(bmp, 0, 0, W, bh, 0xFFFFFFFF);
        M.FPDF_RenderPageBitmap(bmp, h, -cx, -(cy + y0), sizeX, sizeY, extra, RENDER_FLAGS);
        const ptr = M.FPDFBitmap_GetBuffer(bmp), stride = M.FPDFBitmap_GetStride(bmp);
        const src = new Uint8ClampedArray(heap().buffer, ptr, stride * bh);
        let img;
        if (stride === W * 4) img = new ImageData(new Uint8ClampedArray(src), W, bh);
        else { const o = new Uint8ClampedArray(W * 4 * bh); for (let r = 0; r < bh; r++) o.set(src.subarray(r * stride, r * stride + W * 4), r * W * 4); img = new ImageData(o, W, bh); }
        M.FPDFBitmap_Destroy(bmp);
        canvasContext.putImageData(img, 0, y0);
        if (rows < H) await new Promise((r) => setTimeout(r, 0));   // let the UI breathe between bands
      }
    })();
    return { promise, cancel() { cancelled = true; } };
  }

  _textPage() {
    const h = this.doc._ph(this.idx);
    return M.FPDFText_LoadPage(h);
  }
  /** PDF.js-style text runs: {str, transform, width, height, fontName, hasEOL}. */
  async getTextContent() {
    if (this._text) return this._text;
    const tp = this._textPage();
    const items = [];
    if (tp) {
      const n = M.FPDFText_CountChars(tp);
      const fb = mal(256);
      let run = null, lastFont = '', lastIdx = -1;
      const flush = (eol) => { if (run) { run.hasEOL = !!eol; items.push(run); } run = null; };
      for (let i = 0; i < n; i++) {
        const u = M.FPDFText_GetUnicode(tp, i);
        if (u === 10 || u === 13 || u === 0) { flush(true); continue; }
        const gen = M.FPDFText_IsGenerated(tp, i);
        const size = M.FPDFText_GetFontSize(tp, i);
        M.FPDFText_GetCharOrigin(tp, i, SC, SC + 8);
        const ox = f64(SC), oy = f64(SC + 8);
        M.FPDFText_GetCharBox(tp, i, SC + 16, SC + 24, SC + 32, SC + 40);
        const bl = f64(SC + 16), br = f64(SC + 24);
        const ang = M.FPDFText_GetCharAngle(tp, i);
        const ch = String.fromCodePoint(u);
        if (gen) { if (run) run.str += ch; continue; }
        if (size !== size || size <= 0) { if (run) run.str += ch; continue; }
        let font = lastFont;
        { const nlen = M.FPDFText_GetFontInfo(tp, i, fb, 256, SC + 48); if (nlen > 1) font = new TextDecoder().decode(heap().subarray(fb, fb + Math.min(nlen, 256) - 1)); }
        const cos = Math.cos(ang), sin = Math.sin(ang);
        if (run) {
          const dx = ox - run.endX, dy = oy - run.endY;
          const along = dx * cos + dy * sin, across = -dx * sin + dy * cos;
          if (Math.abs(ang - run.ang) > 0.02 || Math.abs(size - run.size) > 0.08 * run.size || Math.abs(across) > 0.3 * run.size || along > 0.7 * run.size || along < -0.4 * run.size || font !== run.fontName) flush(false);
        }
        if (!run) run = { str: '', transform: [cos * size, sin * size, -sin * size, cos * size, ox, oy], width: 0, height: size, fontName: font, dir: 'ltr', hasEOL: false, ang, size, endX: ox, endY: oy, x0: ox, y0: oy };
        run.str += ch;
        const adv = Math.max(0, br - bl);
        run.endX = (Math.abs(cos) > 0.7 ? Math.max(bl, ox) + adv : ox + adv * cos);
        run.endY = Math.abs(cos) > 0.7 ? oy : oy + adv * sin;
        if (Math.abs(cos) > 0.7) run.endX = (cos >= 0 ? br : bl);
        run.width = Math.hypot(run.endX - run.x0, run.endY - run.y0);
        lastFont = font; lastIdx = i;
      }
      flush(true);
      fre(fb);
      M.FPDFText_ClosePage(tp);
    }
    for (const it of items) { delete it.ang; delete it.size; delete it.endX; delete it.endY; delete it.x0; delete it.y0; }
    this._text = { items, styles: {} };
    return this._text;
  }

  /** Search: array of matches; each is an array of rects {l,b,r,t} in user space. */
  async find(query, { matchCase = false, wholeWord = false } = {}) {
    const tp = this._textPage(); const out = [];
    if (!tp) return out;
    const q = new Uint16Array(query.length + 1);
    for (let i = 0; i < query.length; i++) q[i] = query.charCodeAt(i);
    const qp = mal(q.byteLength); heap().set(new Uint8Array(q.buffer), qp);
    const hnd = M.FPDFText_FindStart(tp, qp, (matchCase ? 1 : 0) | (wholeWord ? 2 : 0), 0);
    if (hnd) {
      while (M.FPDFText_FindNext(hnd)) {
        const st = M.FPDFText_GetSchResultIndex(hnd), cnt = M.FPDFText_GetSchCount(hnd);
        const rc = M.FPDFText_CountRects(tp, st, cnt), rects = [];
        for (let r = 0; r < rc; r++) {
          M.FPDFText_GetRect(tp, r, SC, SC + 8, SC + 16, SC + 24);
          rects.push({ l: f64(SC), t: f64(SC + 8), r: f64(SC + 16), b: f64(SC + 24) });
        }
        if (rects.length) out.push(rects);
        if (out.length > 2000) break;
      }
      M.FPDFText_FindClose(hnd);
    }
    fre(qp); M.FPDFText_ClosePage(tp);
    return out;
  }

  /** Links: [{rect:{l,b,r,t}, url?, pageIndex?, y?}] in user space (annotation links + plain-text URLs). */
  async getLinks() {
    if (this._links) return this._links;
    const h = this.doc._ph(this.idx), doc = this.doc.h, out = [];
    const sp = mal(8), lp = mal(8);
    M.FPDFPage_GetAnnotCount; // (keeps tree-shakers honest)
    P().setValue(sp, 0, 'i32');
    while (M.FPDFLink_Enumerate(h, sp, lp)) {
      const link = i32(lp);
      if (!M.FPDFLink_GetAnnotRect(link, SC)) continue;
      const rect = { l: f32(SC), b: f32(SC + 4), r: f32(SC + 8), t: f32(SC + 12) };
      const act = M.FPDFLink_GetAction(link);
      let dest = M.FPDFLink_GetDest(doc, link), url = null;
      if (act) { const t = M.FPDFAction_GetType(act); if (t === 3) url = this.doc._uri(act); else if (t === 1 && !dest) dest = M.FPDFAction_GetDest(doc, act); }
      const e = { rect };
      if (url) e.url = url;
      else if (dest) { const pi = M.FPDFDest_GetDestPageIndex(doc, dest); if (pi >= 0) { e.pageIndex = pi; } else continue; }
      else continue;
      out.push(e);
    }
    fre(sp); fre(lp);
    const tp = this._textPage();
    if (tp) {
      const wl = M.FPDFLink_LoadWebLinks(tp);
      if (wl) {
        const nl = M.FPDFLink_CountWebLinks(wl);
        for (let k = 0; k < nl; k++) {
          const bl = mal(2048);
          const len = M.FPDFLink_GetURL(wl, k, bl, 1024);
          const url = len > 1 ? utf16le(bl, len * 2) : ''; fre(bl);
          if (!/^(https?:|mailto:|tel:|www\.)/i.test(url)) continue;
          const rc = M.FPDFLink_CountRects(wl, k);
          for (let r = 0; r < rc; r++) {
            M.FPDFLink_GetRect(wl, k, r, SC, SC + 8, SC + 16, SC + 24);
            out.push({ rect: { l: f64(SC), t: f64(SC + 8), r: f64(SC + 16), b: f64(SC + 24) }, url: /^www\./i.test(url) ? 'https://' + url : url });
          }
        }
        M.FPDFLink_CloseWebLinks(wl);
      }
      M.FPDFText_ClosePage(tp);
    }
    this._links = out;
    return out;
  }
}

// ---- entry point (PDF.js-shaped) --------------------------------------------------------------------
class LoadTask {
  constructor(params) {
    this.onPassword = null; this._params = params; this._doc = null; this._destroyed = false;
    this.promise = this._run();
  }
  async _run() {
    await ready();
    const src = this._params.data;
    const bytes = src instanceof Uint8Array ? src : new Uint8Array(src);
    let pw = this._params.password;
    for (let attempt = 0; ; attempt++) {
      if (this._destroyed) throw new Error('Loading aborted');
      const dp = mal(bytes.length); heap().set(bytes, dp);
      const h = M.FPDF_LoadMemDocument(dp, bytes.length, pw || 0);
      if (h) { this._doc = new PdfiumDoc(h, dp, bytes.length); this._doc.srcBytes = bytes; return this._doc; }
      const err = M.FPDF_GetLastError(); fre(dp);
      if (err === 4) {
        const e = new Error(pw ? 'Incorrect password' : 'Password required'); e.name = 'PasswordException'; e.code = pw ? 2 : 1;
        if (!this.onPassword) throw e;
        pw = await new Promise((res, rej) => { this._rej = rej; this.onPassword((p) => res(p), e.code); });
        if (pw === undefined) throw e;
        continue;
      }
      const e = new Error(err === 3 ? 'Unsupported security scheme' : 'This file is not a valid PDF.'); e.name = 'InvalidPDFException'; throw e;
    }
  }
  destroy() {
    this._destroyed = true;
    if (this._rej) { const e = new Error('Password entry cancelled'); e.name = 'PasswordException'; this._rej(e); }
    if (this._doc) this._doc.destroy();
  }
}
export const getDocument = (params) => new LoadTask(params);
export const Util = { transform };
export const pdfiumLib = { getDocument, AnnotationMode, Util, GlobalWorkerOptions: {} };
export { Viewport };
