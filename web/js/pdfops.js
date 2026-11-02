// PDF manipulation on top of pdf-lib (editing) and PDF.js (geometry / rasterising).
const { PDFDocument, PDFString, PDFHexString, PDFName, StandardFonts, rgb, degrees, BlendMode, LineCapStyle, LineJoinStyle,
  pushGraphicsState, popGraphicsState, setLineWidth, setLineCap, setLineJoin, moveTo, lineTo, stroke, setStrokingColor } = PDFLib;

import { scanText, setStdWidth, classifyFont } from './textops.js';

export const RTL_RE = /[֐-ࣿיִ-﷿ﹰ-﻿]/;

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '#000000') || ['', '000000'];
  const n = parseInt(m[1], 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

// ---- fonts / text layout ------------------------------------------------------------
const FONT_MAP = {
  helv: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'],
  times: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'],
  cour: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'],
};
const fontName = (it) => FONT_MAP[it.font || 'helv'][(it.bold ? 1 : 0) + (it.italic ? 2 : 0)];
export const fontKey = fontName;
const metricFonts = {};
let metricDoc = null;

export async function initMetrics() {
  metricDoc = await PDFDocument.create();
  for (const fam of Object.values(FONT_MAP)) {
    for (const n of fam) metricFonts[n] = await metricDoc.embedFont(StandardFonts[n]);
  }
  setStdWidth((baseFont, code) => {
    const c = classifyFont(baseFont);
    const f = metricFonts[FONT_MAP[c.font][(c.bold ? 1 : 0) + (c.italic ? 2 : 0)]];
    try { return f.widthOfTextAtSize(String.fromCharCode(code), 1000); } catch (e) { return 600; }
  });
}

const CSS_FAMILY = {
  helv: "'Noto Naskh Arabic','Noto Sans Arabic','Noto Sans',Roboto,'Helvetica Neue',Arial,sans-serif",
  times: "'Noto Naskh Arabic','Noto Serif',Georgia,'Times New Roman',serif",
  cour: "'Noto Sans Mono','Courier New',monospace",
};
let measureCtx = null;
function ctx2d() { if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d'); return measureCtx; }
const cssFont = (it, px) => `${it.italic ? 'italic ' : ''}${it.bold ? 'bold ' : ''}${px}px ${CSS_FAMILY[it.font || 'helv']}`;

function supportsLatin(it) {
  const f = metricFonts[fontName(it)];
  if (!f) return true;
  const set = new Set(f.getCharacterSet());
  for (const ch of it.text.replace(/[\n\t\r]/g, '')) if (!set.has(ch.codePointAt(0))) return false;
  return true;
}

/** Lays text out inside it.w; returns {lines, lh, h, raster, rtl}. */
export function layoutText(it) {
  const size = it.size;
  const raster = !supportsLatin(it);
  let width;
  if (raster) { const c = ctx2d(); c.font = cssFont(it, size); width = (s) => c.measureText(s).width; }
  else { const f = metricFonts[fontName(it)]; width = (s) => f.widthOfTextAtSize(s, size); }
  const maxW = Math.max(8, it.w);
  const lines = [];
  const text = it.text.replace(/\r/g, '').replace(/\t/g, '    ');
  for (const para of text.split('\n')) {
    if (para === '') { lines.push(''); continue; }
    const words = para.split(/(?<= )/);          // keep trailing spaces with the word
    let cur = '';
    for (const w of words) {
      if (width((cur + w).replace(/ +$/, '')) <= maxW || cur === '') {
        cur += w;
        // break overlong single words by characters
        while (width(cur.replace(/ +$/, '')) > maxW && cur.length > 1) {
          let cut = cur.length - 1;
          while (cut > 1 && width(cur.slice(0, cut)) > maxW) cut--;
          lines.push(cur.slice(0, cut));
          cur = cur.slice(cut);
        }
      } else { lines.push(cur.replace(/ +$/, '')); cur = w; }
    }
    lines.push(cur.replace(/ +$/, ''));
  }
  const lh = it.lh || size * 1.25;
  return { lines, lh, h: Math.max(lines.length, 1) * lh + 2, raster, rtl: RTL_RE.test(text) };
}

export const lineOffset = (it, lay, line, measure) => {
  const align = it.align === 'auto' || !it.align ? (lay.rtl ? 'right' : 'left') : it.align;
  if (align === 'left') return 0;
  const w = measure(line);
  return align === 'center' ? (it.w - w) / 2 : it.w - w;
};
export function measurer(it) {
  if (!supportsLatin(it)) { const c = ctx2d(); c.font = cssFont(it, it.size); return (s) => c.measureText(s).width; }
  const f = metricFonts[fontName(it)];
  return (s) => f.widthOfTextAtSize(s, it.size);
}

/** Renders a text item to a canvas (used for non-Latin scripts: Urdu, Arabic, CJK …). */
export function rasterText(it, lay, k = 3) {
  const c = document.createElement('canvas');
  c.width = Math.ceil(it.w * k); c.height = Math.ceil(lay.h * k);
  const g = c.getContext('2d');
  g.scale(k, k);
  g.font = cssFont(it, it.size);
  g.fillStyle = it.c || '#000';
  g.textBaseline = 'alphabetic';
  const align = it.align === 'auto' || !it.align ? (lay.rtl ? 'right' : 'left') : it.align;
  g.textAlign = align;
  const x = align === 'left' ? 0 : align === 'center' ? it.w / 2 : it.w;
  lay.lines.forEach((ln, i) => {
    g.direction = RTL_RE.test(ln) ? 'rtl' : 'ltr';
    g.fillText(ln, x, i * lay.lh + it.size * 0.95);
  });
  return c;
}

// ---- helpers --------------------------------------------------------------------------
export function dataUrlToBytes(url) {
  const b64 = url.slice(url.indexOf(',') + 1);
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}
const canvasPng = (c) => dataUrlToBytes(c.toDataURL('image/png'));

export const geomOf = (vp) => geom(vp);
function geom(vp) {
  const U = (x, y) => vp.convertToPdfPoint(x, y);
  const p0 = U(0, 0), p1 = U(1, 0);
  const ang = (Math.atan2(p1[1] - p0[1], p1[0] - p0[0]) * 180) / Math.PI;
  const bbox = (x, y, w, h) => {
    const a = U(x, y), b = U(x + w, y + h);
    return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
  };
  return { U, ang, bbox };
}

/** Draws all annotation items onto a pdf-lib document. items carry .p (page index). */
export async function applyAnnotations(pdfDoc, jsDoc, items) {
  const pages = pdfDoc.getPages();
  const fonts = {};
  const getFont = async (it) => { const n = fontName(it); return (fonts[n] = fonts[n] || (await pdfDoc.embedFont(StandardFonts[n]))); };
  const byPage = new Map();
  items.forEach((it) => { if (!byPage.has(it.p)) byPage.set(it.p, []); byPage.get(it.p).push(it); });
  for (const [pi, list] of byPage) {
    const page = pages[pi];
    if (!page) continue;
    const vp = (await jsDoc.getPage(pi + 1)).getViewport({ scale: 1 });
    const { U, ang, bbox } = geom(vp);
    // 1) really remove the original text that was replaced / deleted
    for (const it of list) {
      const rmList = it.t === 'redact' ? [{ x: it.x, y: it.y, w: it.w, h: it.h }] : it.rm;
      if (!rmList || !rmList.length) continue;
      const rects = rmList.map((r) => { const b = bbox(r.x, r.y, r.w, r.h); return { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h }; });
      const res = scanText(pdfDoc, pi, rects, { remove: true });
      if (!res.count && it.t !== 'redact') {            // not real text (scan / outlines): hide it instead
        for (const b of rects) page.drawRectangle({ x: b.x0, y: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0, color: hexToRgb(it.bg || '#ffffff'), borderWidth: 0 });
      }
    }
    for (const it of list) {
      const col = hexToRgb(it.c);
      switch (it.t) {
        case 'hl':
          for (const r of it.rects) {
            const b = bbox(r.x, r.y, r.w, r.h);
            page.drawRectangle({ x: b.x, y: b.y, width: b.w, height: b.h, color: col, opacity: it.o || 0.4, blendMode: BlendMode.Multiply, borderWidth: 0 });
          }
          break;
        case 'ul':
        case 'st':
          for (const r of it.rects) {
            const yy = r.y + r.h * (it.t === 'ul' ? 0.93 : 0.55);
            const a = U(r.x, yy), b = U(r.x + r.w, yy);
            page.drawLine({ start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, thickness: Math.max(0.8, r.h * 0.07), color: col });
          }
          break;
        case 'ink': {
          if (!it.pts.length) break;
          const ops = [pushGraphicsState(), setLineWidth(it.w), setLineCap(LineCapStyle.Round), setLineJoin(LineJoinStyle.Round), setStrokingColor(col)];
          const pts = it.pts.length === 1 ? [it.pts[0], [it.pts[0][0] + 0.01, it.pts[0][1]]] : it.pts;
          pts.forEach((p, i) => { const u = U(p[0], p[1]); ops.push(i ? lineTo(u[0], u[1]) : moveTo(u[0], u[1])); });
          ops.push(stroke(), popGraphicsState());
          page.pushOperators(...ops);
          break;
        }
        case 'rect': {
          const b = bbox(it.x, it.y, it.w, it.h);
          page.drawRectangle({ x: b.x, y: b.y, width: b.w, height: b.h, borderColor: col, borderWidth: it.w2, ...(it.fill ? { color: hexToRgb(it.fill), opacity: it.o ?? 1 } : {}) });
          break;
        }
        case 'redact': {
          const b = bbox(it.x, it.y, it.w, it.h);
          page.drawRectangle({ x: b.x, y: b.y, width: b.w, height: b.h, color: rgb(0, 0, 0), borderWidth: 0 });
          break;
        }
        case 'link': {
          if (!it.url && !it.page) break;
          const b = bbox(it.x, it.y, it.w, it.h);
          const ctx = pdfDoc.context;
          const action = it.url
            ? ctx.obj({ Type: 'Action', S: 'URI', URI: PDFString.of(it.url) })
            : ctx.obj({ S: 'GoTo', D: [pdfDoc.getPage(Math.max(0, Math.min(pdfDoc.getPageCount() - 1, it.page - 1))).ref, PDFName.of('Fit')] });
          const annot = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [b.x, b.y, b.x + b.w, b.y + b.h], Border: [0, 0, 0], A: action });
          page.node.addAnnot(ctx.register(annot));
          break;
        }
        case 'note': {
          const b = bbox(it.x, it.y, 22, 22);
          const ctx = pdfDoc.context;
          const annot = ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [b.x, b.y, b.x + b.w, b.y + b.h], Contents: PDFHexString.fromText(it.text || ''), Name: 'Comment', C: [1, 0.77, 0.24], F: 4, T: PDFHexString.fromText('Cyber Hayat Basirah') });
          page.node.addAnnot(ctx.register(annot));
          break;
        }
        case 'field': {
          const b = bbox(it.x, it.y, it.w, it.h);
          const form = pdfDoc.getForm();
          const name = (it.name || 'field') + '_' + it.id + '_' + Date.now().toString(36);
          const opts = { x: b.x, y: b.y, width: b.w, height: b.h, borderWidth: 1, borderColor: rgb(0.17, 0.42, 1) };
          if (it.kind === 'check') form.createCheckBox(name).addToPage(page, opts);
          else form.createTextField(name).addToPage(page, opts);
          break;
        }
        case 'cover': {
          const b = bbox(it.x, it.y, it.w, it.h);
          page.drawRectangle({ x: b.x, y: b.y, width: b.w, height: b.h, color: col, borderWidth: 0 });
          break;
        }
        case 'area': {
          const b = bbox(it.x, it.y, it.w, it.h);
          page.drawRectangle({ x: b.x, y: b.y, width: b.w, height: b.h, color: col, opacity: it.o || 0.4, blendMode: BlendMode.Multiply, borderWidth: 0 });
          break;
        }
        case 'ell': {
          const b = bbox(it.x, it.y, it.w, it.h);
          page.drawEllipse({ x: b.x + b.w / 2, y: b.y + b.h / 2, xScale: b.w / 2, yScale: b.h / 2, borderColor: col, borderWidth: it.w2 });
          break;
        }
        case 'line':
        case 'arrow': {
          const a = U(it.x1, it.y1), b = U(it.x2, it.y2);
          page.drawLine({ start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, thickness: it.w2, color: col, lineCap: LineCapStyle.Round });
          if (it.t === 'arrow') {
            const dx = it.x2 - it.x1, dy = it.y2 - it.y1, L = Math.hypot(dx, dy) || 1;
            const ux = dx / L, uy = dy / L, hl = Math.max(9, it.w2 * 4.2), sp = 0.45;
            for (const s of [sp, -sp]) {
              const hx = it.x2 - hl * (ux * Math.cos(s) - uy * Math.sin(s));
              const hy = it.y2 - hl * (uy * Math.cos(s) + ux * Math.sin(s));
              const h2 = U(hx, hy);
              page.drawLine({ start: { x: b[0], y: b[1] }, end: { x: h2[0], y: h2[1] }, thickness: it.w2, color: col, lineCap: LineCapStyle.Round });
            }
          }
          break;
        }
        case 'text': {
          if (!it.text.trim()) break;
          const lay = layoutText(it);
          if (lay.raster) {
            const png = await pdfDoc.embedPng(canvasPng(rasterText(it, lay, 3)));
            const o = U(it.x, it.y + lay.h);
            page.drawImage(png, { x: o[0], y: o[1], width: it.w, height: lay.h, rotate: degrees(ang) });
          } else {
            const font = await getFont(it);
            const m = measurer(it);
            lay.lines.forEach((ln, i) => {
              if (!ln) return;
              const o = U(it.x + lineOffset(it, lay, ln, m), it.y + i * lay.lh + it.size * 0.95);
              page.drawText(ln, { x: o[0], y: o[1], size: it.size, font, color: col, rotate: degrees(ang) });
            });
          }
          break;
        }
        case 'img': {
          const bytes = dataUrlToBytes(it.src);
          const img = it.src.startsWith('data:image/jpeg') ? await pdfDoc.embedJpg(bytes) : await pdfDoc.embedPng(bytes);
          const o = U(it.x, it.y + it.h);
          page.drawImage(img, { x: o[0], y: o[1], width: it.w, height: it.h, rotate: degrees(ang) });
          break;
        }
        default: break;
      }
    }
  }
}

// ---- document level operations -----------------------------------------------------------
export const loadLib = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
export async function saveLib(doc) { return doc.save({ useObjectStreams: true }); }

export async function mergePdfs(list, onProgress) {
  const out = await PDFDocument.create();
  let i = 0;
  for (const bytes of list) {
    const src = await loadLib(bytes);
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
    if (onProgress) onProgress(++i / list.length);
  }
  return saveLib(out);
}

export async function extractPages(bytes, indices) {
  const src = await loadLib(bytes);
  const out = await PDFDocument.create();
  const pages = await out.copyPages(src, indices);
  pages.forEach((p) => out.addPage(p));
  return saveLib(out);
}

/** Parses "1-3, 5, 8-" into zero-based index groups. Returns null if invalid. */
export function parseRanges(text, total) {
  const groups = [];
  for (const part of text.split(/[,;]+/).map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d+)?\s*-\s*(\d+)?$/.exec(part) || /^(\d+)$/.exec(part);
    if (!m) return null;
    let a, b;
    if (m.length === 2) a = b = parseInt(m[1], 10);
    else { a = m[1] ? parseInt(m[1], 10) : 1; b = m[2] ? parseInt(m[2], 10) : total; }
    if (!(a >= 1 && b >= a && b <= total)) return null;
    const g = []; for (let i = a; i <= b; i++) g.push(i - 1);
    groups.push(g);
  }
  return groups.length ? groups : null;
}

export async function addPageNumbers(pdfDoc, jsDoc, { format, position, start, size, color }) {
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const n = pdfDoc.getPageCount();
  for (let i = 0; i < n; i++) {
    const page = pdfDoc.getPage(i);
    const vp = (await jsDoc.getPage(i + 1)).getViewport({ scale: 1 });
    const { U, ang } = geom(vp);
    const txt = format.replace('{n}', String(start + i)).replace('{total}', String(n + start - 1));
    const w = font.widthOfTextAtSize(txt, size);
    const [vv, hh] = position.split('-');   // top|bottom - left|center|right
    const margin = 28;
    const vx = hh === 'left' ? margin : hh === 'right' ? vp.width - margin - w : (vp.width - w) / 2;
    const vy = vv === 'top' ? margin + size : vp.height - margin;
    const o = U(vx, vy);
    page.drawText(txt, { x: o[0], y: o[1], size, font, color: hexToRgb(color), rotate: degrees(ang) });
  }
}

export async function addWatermark(pdfDoc, jsDoc, { text, size, opacity, color, angle }) {
  const font = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const n = pdfDoc.getPageCount();
  const w = font.widthOfTextAtSize(text, size);
  for (let i = 0; i < n; i++) {
    const page = pdfDoc.getPage(i);
    const vp = (await jsDoc.getPage(i + 1)).getViewport({ scale: 1 });
    const { U, ang } = geom(vp);
    const c = U(vp.width / 2, vp.height / 2);
    const T = ((ang + angle) * Math.PI) / 180;
    const x = c[0] - (w / 2) * Math.cos(T) + size * 0.3 * Math.sin(T);
    const y = c[1] - (w / 2) * Math.sin(T) - size * 0.3 * Math.cos(T);
    page.drawText(text, { x, y, size, font, color: hexToRgb(color), opacity, rotate: degrees(ang + angle) });
  }
}

// ---- images ------------------------------------------------------------------------------------
/** Decodes any browser-supported image into JPEG/PNG bytes, honouring EXIF orientation. */
function sniffType(u8, fallback) {
  if (u8[0] === 0x89 && u8[1] === 0x50) return 'image/png';
  if (u8[0] === 0xff && u8[1] === 0xd8) return 'image/jpeg';
  if (u8[0] === 0x47 && u8[1] === 0x49) return 'image/gif';
  if (u8[0] === 0x52 && u8[1] === 0x49 && u8[8] === 0x57) return 'image/webp';
  return fallback || 'image/jpeg';
}

/** Decodes any picture the WebView can show: tries ImageBitmap (with and without options), then <img>. */
export async function decodeImage(file) {
  const u8 = new Uint8Array(await file.arrayBuffer());
  if (!u8.length) throw new Error('empty file');
  const type = sniffType(u8, file.type);
  const blob = new Blob([u8], { type });
  let src = null, lastErr;
  try { src = await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) { lastErr = e; }
  if (!src) { try { src = await createImageBitmap(blob); } catch (e) { lastErr = e; } }
  if (!src) {
    const url = URL.createObjectURL(blob);
    try {
      src = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(lastErr || new Error('decode failed')); im.src = url; });
    } finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
  }
  return { src, w: src.width || src.naturalWidth, h: src.height || src.naturalHeight, type };
}

export async function normalizeImage(blob, maxDim = 3000) {
  const d = await decodeImage(blob);
  const k = Math.min(1, maxDim / Math.max(d.w, d.h));
  const w = Math.max(1, Math.round(d.w * k)), h = Math.max(1, Math.round(d.h * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  const png = /png|gif|webp|svg/.test(d.type);
  if (!png) { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); }
  g.drawImage(d.src, 0, 0, w, h);
  if (d.src.close) d.src.close();
  const url = c.toDataURL(png ? 'image/png' : 'image/jpeg', 0.92);
  return { url, w, h, type: png ? 'png' : 'jpg' };
}

const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] };
export async function imagesToPdf(images, { size = 'a4', margin = 24, orientation = 'auto' } = {}) {
  const out = await PDFDocument.create();
  let hidden = null;
  for (const im of images) {
    const bytes = dataUrlToBytes(im.url);
    const emb = im.type === 'png' ? await out.embedPng(bytes) : await out.embedJpg(bytes);
    let pw, ph;
    if (size === 'fit') { pw = im.w; ph = im.h; if (Math.max(pw, ph) > 1200) { const k = 1200 / Math.max(pw, ph); pw *= k; ph *= k; } }
    else {
      [pw, ph] = PAGE_SIZES[size];
      const landscape = orientation === 'landscape' || (orientation === 'auto' && im.w > im.h);
      if (landscape) [pw, ph] = [ph, pw];
    }
    const m = size === 'fit' ? 0 : margin;
    const k = Math.min((pw - 2 * m) / im.w, (ph - 2 * m) / im.h);
    const dw = im.w * k, dh = im.h * k;
    const page = out.addPage([pw, ph]);
    const ox = (pw - dw) / 2, oy = (ph - dh) / 2;
    page.drawImage(emb, { x: ox, y: oy, width: dw, height: dh });
    if (im.words && im.words.length) {
      if (!hidden) hidden = await out.embedFont(StandardFonts.Helvetica);
      const f = k * (im.ocrScale || 1);
      addInvisibleWords(page, hidden, im.words, (x, y) => [ox + x * f, oy + dh - y * f], f);
    }
  }
  return saveLib(out);
}

/** Adds an invisible (but selectable / searchable) text layer. map(x,y) converts word-pixel coords to PDF points. */
export function addInvisibleWords(page, font, words, map, unit = 1, rotate) {
  const set = new Set(font.getCharacterSet());
  for (const w of words) {
    const t = w.text;
    if (!Array.from(t).every((ch) => set.has(ch.codePointAt(0)))) continue;   // standard fonts only cover Latin
    const bw = (w.x1 - w.x0) * unit, bh = (w.y1 - w.y0) * unit;
    const unitW = font.widthOfTextAtSize(t, 1);
    if (!(unitW > 0) || bw < 1) continue;
    let size = bw / unitW;
    size = Math.max(2, Math.min(size, bh * 1.6));
    const [x, y] = map(w.x0, w.y1 - (w.y1 - w.y0) * 0.2);
    try { page.drawText(t, { x, y, size, font, opacity: 0, ...(rotate ? { rotate } : {}) }); } catch (e) { /* unencodable */ }
  }
}

// ---- rendering ----------------------------------------------------------------------------------
export async function renderPage(jsDoc, pageNo, { width, scale, rotation } = {}) {
  const page = await jsDoc.getPage(pageNo);
  const base = page.getViewport({ scale: 1, rotation });
  const k = scale || width / base.width;
  const vp = page.getViewport({ scale: k, rotation });
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.floor(vp.width)); c.height = Math.max(1, Math.floor(vp.height));
  const g = c.getContext('2d', { alpha: false });
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: g, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
  return c;
}
export const canvasToBytes = (c, type, q) => new Promise((res) => c.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), type, q));

/** Builds a new PDF out of an ordered page plan. sources: {key: {lib: PDFDocument(promise-able)}} */
export async function buildFromPlan(plan, getSourceLib, onProgress) {
  const out = await PDFDocument.create();
  let i = 0;
  for (const e of plan) {
    if (e.blank) {
      const p = out.addPage([e.blank.w, e.blank.h]);
      if (e.rot) p.setRotation(degrees(e.rot % 360));
    } else if (e.img) {
      const bytes = dataUrlToBytes(e.img.url);
      const emb = e.img.type === 'png' ? await out.embedPng(bytes) : await out.embedJpg(bytes);
      let pw = e.img.w, ph = e.img.h; const mx = Math.max(pw, ph);
      if (mx > 1200 || mx < 400) { const k = 1000 / mx; pw *= k; ph *= k; }
      const p = out.addPage([pw, ph]);
      p.drawImage(emb, { x: 0, y: 0, width: pw, height: ph });
      if (e.rot) p.setRotation(degrees(e.rot % 360));
    } else {
      const src = await getSourceLib(e.src);
      const [cp] = await out.copyPages(src, [e.idx]);
      const base = cp.getRotation().angle || 0;
      cp.setRotation(degrees((((base + (e.rot || 0)) % 360) + 360) % 360));
      out.addPage(cp);
    }
    if (onProgress) onProgress(++i / plan.length);
  }
  return saveLib(out);
}
