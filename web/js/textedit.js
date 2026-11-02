// "Edit text" tool: finds the real text on a page, groups it into editable lines / paragraphs and turns
// a tap into a text item that *replaces* the original (the original glyphs are removed on save, see textops.js).
import { S } from './app.js';
import * as Annots from './annots.js';
import { toast } from './ui.js';
import { pdfViewer } from './viewer.js';
import { loadLib } from './pdfops.js';
import { scanText, classifyFont } from './textops.js';

const pdfjsLib = window.pdfjsLib;
const cache = new WeakMap();             // pdf document -> Map(page -> blocks)
let libCache = { bytes: null, lib: null };

function rotationOf(n) {
  const pv = pdfViewer.getPageView(n - 1);
  return pv && pv.viewport ? pv.viewport.rotation : 0;
}

async function getLib() {
  const bytes = S.doc.bytes;
  if (libCache.bytes !== bytes) libCache = { bytes, lib: await loadLib(bytes) };
  return libCache.lib;
}

/** Text of a page grouped into lines, then wrapped lines merged into paragraphs. Coordinates: page units. */
export async function detectBlocks(pageNumber) {
  const doc = S.doc;
  if (!doc || !doc.pdf) return [];
  let perDoc = cache.get(doc.pdf);
  if (!perDoc) { perDoc = new Map(); cache.set(doc.pdf, perDoc); }
  if (perDoc.has(pageNumber)) return perDoc.get(pageNumber);
  const page = await doc.pdf.getPage(pageNumber);
  const blocks = await computeBlocks(page, rotationOf(pageNumber));
  perDoc.set(pageNumber, blocks);
  return blocks;
}

/** Pure text-structure analysis of one pdf.js page (also used by the PDF -> Word converter). */
export async function computeBlocks(page, rotation = 0) {
  const vp = page.getViewport({ scale: 1, rotation });
  const tc = await page.getTextContent();
  const raw = [];
  for (const it of tc.items) {
    if (typeof it.str !== 'string' || !it.str.length) continue;
    const t = pdfjsLib.Util.transform(vp.transform, it.transform);
    const size = Math.hypot(t[2], t[3]);
    if (!(size > 1) || Math.abs(t[1]) > 0.05 * size || Math.abs(t[2]) > 0.05 * size || t[0] <= 0 || t[3] >= 0) continue;   // upright text only
    raw.push({ font: it.fontName, str: it.str, x: t[4], base: t[5], w: it.width * Math.hypot(vp.transform[0], vp.transform[1]), size });
  }
  // 1) baseline clusters
  raw.sort((a, b) => a.base - b.base || a.x - b.x);
  const clusters = [];
  for (const r of raw) {
    const c = clusters[clusters.length - 1];
    if (c && Math.abs(r.base - c.base) < 0.4 * Math.min(r.size, c.size)) { c.items.push(r); c.base = (c.base * (c.items.length - 1) + r.base) / c.items.length; }
    else clusters.push({ base: r.base, items: [r] });
  }
  // 2) split clusters into lines at wide gaps (columns, tabs)
  const lines = [];
  for (const c of clusters) {
    c.items.sort((a, b) => a.x - b.x);
    let cur = null;
    for (const r of c.items) {
      const gapLimit = Math.max(1.4 * r.size, 14);
      if (cur && r.x - (cur.x + cur.w) <= gapLimit) {
        const gap = r.x - (cur.x + cur.w);
        const needSpace = gap > 0.12 * r.size && !/\s$/.test(cur.text) && !/^\s/.test(r.str);
        cur.text += (needSpace ? ' ' : '') + r.str;
        cur.w = Math.max(cur.w, r.x + r.w - cur.x);
        cur.size = Math.max(cur.size, r.size);
      } else {
        cur = { x: r.x, base: c.base, w: r.w, size: r.size, text: r.str, font: r.font };
        lines.push(cur);
      }
    }
  }
  lines.forEach((l) => { l.text = l.text.replace(/\s+$/, ''); });
  const real = lines.filter((l) => l.text.trim());
  // 3) wrapped lines -> paragraphs
  real.sort((a, b) => a.base - b.base || a.x - b.x);
  const colRight = (l) => {
    let m = l.x + l.w;
    for (const o of real) if (Math.abs(o.x - l.x) < 1.5 * l.size && Math.abs(o.size - l.size) < 0.12 * l.size) m = Math.max(m, o.x + o.w);
    return m;
  };
  const used = new Set();
  const blocks = [];
  for (const l of real) {
    if (used.has(l)) continue;
    used.add(l);
    const group = [l];
    let last = l;
    for (;;) {
      const right = colRight(last);
      const nxt = real.find((o) => !used.has(o) && o.base - last.base > 0.9 * last.size && o.base - last.base < 1.9 * last.size
        && Math.abs(o.size - last.size) < 0.12 * last.size && o.x >= last.x - 1.5 * last.size && o.x <= last.x + 2.5 * last.size
        && last.x + last.w >= right - 3 * last.size && !/^[••●\-–]\s/.test(o.text));
      if (!nxt) break;
      used.add(nxt); group.push(nxt); last = nxt;
    }
    const x = Math.min(...group.map((g) => g.x));
    const right = Math.max(...group.map((g) => g.x + g.w));
    const size = group[0].size;
    const top = group[0].base - 0.85 * size, bottom = group[group.length - 1].base + 0.25 * size;
    let text = group[0].text;
    for (let i = 1; i < group.length; i++) text += (/[-­]$/.test(text) ? '' : ' ') + group[i].text;
    blocks.push({
      x, y: top, w: right - x, h: bottom - top, size, text, lines: group,
      lh: group.length > 1 ? (group[group.length - 1].base - group[0].base) / (group.length - 1) : null,
      base0: group[0].base, font: group[0].font,
    });
  }
  return blocks;
}

function lineRects(block) {
  return block.lines.map((l) => ({ x: l.x - 1, y: l.base - 0.85 * l.size, w: l.w + 2, h: 1.1 * l.size }));
}

/** Median colour of the pixels just outside the block, so the temporary cover blends in. */
function sampleBackground(pageNumber, block, W) {
  try {
    const pv = pdfViewer.getPageView(pageNumber - 1);
    const cv = pv && pv.canvas;
    if (!cv) return '#ffffff';
    const rg = pv.region || { fx0: 0, fy0: 0, fw: 1, fh: 1 };
    const k = cv.width / (W * rg.fw), ox = rg.fx0 * W * k, oy = rg.fy0 * (cv.height / rg.fh / k) * k;
    const g = cv.getContext('2d');
    const pts = [];
    const x0 = Math.max(0, Math.floor((block.x - 2) * k - ox)), x1 = Math.min(cv.width - 1, Math.ceil((block.x + block.w + 2) * k - ox));
    const y0 = Math.max(0, Math.floor((block.y - 2) * k - oy)), y1 = Math.min(cv.height - 1, Math.ceil((block.y + block.h + 2) * k - oy));
    if (x1 <= x0 || y1 <= y0) return '#ffffff';
    for (let x = x0; x <= x1; x += 3) { pts.push([x, y0], [x, y1]); }
    for (let y = y0; y <= y1; y += 3) { pts.push([x0, y], [x1, y]); }
    const rs = [], gs = [], bs = [];
    for (const [x, y] of pts) { const d = g.getImageData(x, y, 1, 1).data; rs.push(d[0]); gs.push(d[1]); bs.push(d[2]); }
    const med = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1] || 255; };
    return '#' + [med(rs), med(gs), med(bs)].map((v) => v.toString(16).padStart(2, '0')).join('');
  } catch (e) { return '#ffffff'; }
}

const inRect = (r, x, y, pad = 2) => x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;

export function initTextEdit(openTextEditor) {
  Annots.hooks.loadBlocks = (n) => detectBlocks(n);
  Annots.hooks.editBlock = async ({ p, x, y, W }) => {
    // tapping something already replaced re-opens it
    const existing = Annots.getItems().find((i) => i.rm && i.p === p && i.rm.some((r) => inRect(r, x, y, 3)));
    if (existing) { openTextEditor(existing, false); return; }
    const blocks = await detectBlocks(p + 1);
    const block = blocks.find((b) => inRect(b, x, y, 3));
    if (!block) { toast('No editable text here. Tap a highlighted block.'); return; }
    const vp = (await S.doc.pdf.getPage(p + 1)).getViewport({ scale: 1, rotation: rotationOf(p + 1) });
    const rm = lineRects(block);
    const rects = rm.map((r) => {
      const a = vp.convertToPdfPoint(r.x, r.y), b = vp.convertToPdfPoint(r.x + r.w, r.y + r.h);
      return { x0: Math.min(a[0], b[0]), y0: Math.min(a[1], b[1]), x1: Math.max(a[0], b[0]), y1: Math.max(a[1], b[1]) };
    });
    let info = { count: 0, baseFont: '', color: '#000000', size: 0 };
    try { info = scanText(await getLib(), p, rects, { remove: false }); } catch (e) { /* fall back to defaults */ }
    if (!info.count) toast('This text is part of an image or drawing, so it will be covered instead of removed.', { ms: 4500 });
    const cls = classifyFont(info.baseFont);
    const size = Math.round((info.size > 1 ? info.size : block.size) * 10) / 10;
    const single = block.lines.length === 1;
    const w = single ? Math.min(Math.max(block.w * 1.3, block.w + 24), Math.max(block.w, W - block.x - 12)) : block.w * 1.04 + 2;
    const it = Annots.addItem({
      t: 'text', p, x: block.x, y: block.base0 - size * 0.95, w, h: 24, text: block.text, size,
      c: info.color || '#000000', font: cls.font, bold: cls.bold, italic: cls.italic, align: 'auto', lh: block.lh || undefined,
      rm, bg: sampleBackground(p + 1, block, W), orig: block.text,
      o0: { size, c: info.color || '#000000', font: cls.font, bold: cls.bold, italic: cls.italic },
    }, { select: false });
    openTextEditor(Annots.getItems().find((i) => i.id === it.id), false, { fresh: true });
  };
}
