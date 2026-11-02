// Word (.docx) -> PDF.  A compact layout engine: reads the OOXML, resolves styles / numbering, wraps text with
// real font metrics and draws pages with pdf-lib.  Handles paragraphs, runs (bold / italic / underline / colour /
// size / font family), alignment, spacing, indents, lists, tables, inline pictures, page breaks, headers/footers
// and right-to-left / non-Latin text (drawn as pictures because the standard PDF fonts only cover Latin).
import { decodeImage } from './pdfops.js';

const { PDFDocument, StandardFonts, rgb } = PDFLib;
const NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const FAMILY = { helv: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'], times: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'], cour: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'] };

// ------------------------------------------------------------------------------------------- xml helpers
const kids = (el, name) => (el ? Array.from(el.children).filter((c) => c.localName === name) : []);
const kid = (el, name) => kids(el, name)[0] || null;
const wattr = (el, name) => (el ? el.getAttributeNS(NS_W, name) ?? el.getAttribute('w:' + name) : null);
const parseXml = (s) => new DOMParser().parseFromString(s, 'application/xml');
const onOff = (el) => { if (!el) return undefined; const v = wattr(el, 'val'); return !(v === '0' || v === 'false' || v === 'off'); };
const num = (v, d) => (v === null || v === undefined || v === '' || isNaN(+v) ? d : +v);

function familyOf(name) {
  const n = (name || '').toLowerCase();
  if (/courier|consol|mono|lucida console|menlo/.test(n)) return 'cour';
  if (/times|serif|georgia|garamond|cambria|palatino|book|minion|century|roman|nastaliq|naskh|traditional arabic/.test(n) && !/sans/.test(n)) return 'times';
  return 'helv';
}

function colorOf(v) { return v && /^[0-9a-f]{6}$/i.test(v) ? '#' + v : null; }
function hexRgb(hex) { const n = parseInt((hex || '#000000').slice(1), 16); return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); }

// ------------------------------------------------------------------------------------------- properties
function readR(rPr) {
  const r = {};
  if (!rPr) return r;
  const b = onOff(kid(rPr, 'b')); if (b !== undefined) r.b = b;
  const i = onOff(kid(rPr, 'i')); if (i !== undefined) r.i = i;
  const u = kid(rPr, 'u'); if (u) r.u = wattr(u, 'val') !== 'none';
  const s = onOff(kid(rPr, 'strike')); if (s !== undefined) r.strike = s;
  const sz = kid(rPr, 'sz'); if (sz) r.sz = num(wattr(sz, 'val'), 22) / 2;
  const c = kid(rPr, 'color'); if (c) { const v = wattr(c, 'val'); r.color = v === 'auto' ? '#000000' : colorOf(v); }
  const f = kid(rPr, 'rFonts'); if (f) r.font = wattr(f, 'ascii') || wattr(f, 'hAnsi') || wattr(f, 'cs');
  const va = kid(rPr, 'vertAlign'); if (va) r.va = wattr(va, 'val');
  const caps = onOff(kid(rPr, 'caps')); if (caps !== undefined) r.caps = caps;
  const hl = kid(rPr, 'highlight'); if (hl) r.hl = wattr(hl, 'val');
  const sh = kid(rPr, 'shd'); if (sh && colorOf(wattr(sh, 'fill'))) r.shd = colorOf(wattr(sh, 'fill'));
  return r;
}
const HL = { yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff', red: '#ff0000', lightGray: '#d3d3d3', darkYellow: '#808000' };

function readP(pPr) {
  const p = {};
  if (!pPr) return p;
  const jc = kid(pPr, 'jc'); if (jc) p.jc = wattr(jc, 'val');
  const sp = kid(pPr, 'spacing');
  if (sp) {
    if (wattr(sp, 'before') !== null) p.before = num(wattr(sp, 'before'), 0) / 20;
    if (wattr(sp, 'after') !== null) p.after = num(wattr(sp, 'after'), 0) / 20;
    if (wattr(sp, 'line') !== null) { p.line = num(wattr(sp, 'line'), 240); p.lineRule = wattr(sp, 'lineRule') || 'auto'; }
  }
  const ind = kid(pPr, 'ind');
  if (ind) {
    const l = wattr(ind, 'left') ?? wattr(ind, 'start'), r = wattr(ind, 'right') ?? wattr(ind, 'end');
    if (l !== null) p.left = num(l, 0) / 20;
    if (r !== null) p.right = num(r, 0) / 20;
    if (wattr(ind, 'firstLine') !== null) p.first = num(wattr(ind, 'firstLine'), 0) / 20;
    if (wattr(ind, 'hanging') !== null) p.first = -num(wattr(ind, 'hanging'), 0) / 20;
  }
  const np = kid(pPr, 'numPr');
  if (np) { const id = kid(np, 'numId'), lv = kid(np, 'ilvl'); if (id) p.numId = wattr(id, 'val'); p.ilvl = lv ? num(wattr(lv, 'val'), 0) : 0; }
  if (kid(pPr, 'pageBreakBefore') && onOff(kid(pPr, 'pageBreakBefore')) !== false) p.pageBreakBefore = true;
  const sh = kid(pPr, 'shd'); if (sh && colorOf(wattr(sh, 'fill'))) p.shd = colorOf(wattr(sh, 'fill'));
  if (kid(pPr, 'bidi') && onOff(kid(pPr, 'bidi')) !== false) p.bidi = true;
  const rp = kid(pPr, 'rPr'); if (rp) p.rPr = readR(rp);
  return p;
}

const merge = (a, b) => Object.assign({}, a, Object.fromEntries(Object.entries(b || {}).filter(([, v]) => v !== undefined)));

// ------------------------------------------------------------------------------------------- package
class Docx {
  constructor(zip) { this.zip = zip; this.styles = new Map(); this.def = { r: { sz: 11, font: 'Calibri' }, p: { after: 0, line: 240 } }; this.defaultPStyle = null; this.num = new Map(); this.counters = new Map(); this.rels = new Map(); this.images = new Map(); }

  async text(path) { const f = this.zip.file(path); return f ? f.async('string') : null; }

  async load() {
    const doc = await this.text('word/document.xml');
    if (!doc) throw new Error('This is not a valid Word (.docx) file.');
    this.doc = parseXml(doc);
    const rels = await this.text('word/_rels/document.xml.rels');
    if (rels) {
      for (const r of parseXml(rels).getElementsByTagName('Relationship')) this.rels.set(r.getAttribute('Id'), { target: r.getAttribute('Target'), type: r.getAttribute('Type') });
    }
    const st = await this.text('word/styles.xml');
    if (st) this.readStyles(parseXml(st));
    const nm = await this.text('word/numbering.xml');
    if (nm) this.readNumbering(parseXml(nm));
  }

  readStyles(x) {
    const root = x.documentElement;
    const dd = kid(root, 'docDefaults');
    if (dd) {
      const r = readR(kid(kid(dd, 'rPrDefault'), 'rPr')); const p = readP(kid(kid(dd, 'pPrDefault'), 'pPr'));
      this.def = { r: merge(this.def.r, r), p: merge(this.def.p, p) };
    }
    for (const s of kids(root, 'style')) {
      const id = wattr(s, 'styleId');
      const based = kid(s, 'basedOn');
      const o = { id, type: wattr(s, 'type'), based: based ? wattr(based, 'val') : null, p: readP(kid(s, 'pPr')), r: readR(kid(s, 'rPr')), name: (wattr(kid(s, 'name'), 'val') || '') };
      this.styles.set(id, o);
      if (o.type === 'paragraph' && wattr(s, 'default') === '1') this.defaultPStyle = id;
    }
  }

  resolveStyle(id, depth = 0) {
    const s = id && this.styles.get(id);
    if (!s || depth > 12) return { p: {}, r: {} };
    const base = s.based ? this.resolveStyle(s.based, depth + 1) : { p: {}, r: {} };
    return { p: merge(base.p, s.p), r: merge(base.r, s.r) };
  }

  readNumbering(x) {
    const root = x.documentElement;
    const abs = new Map();
    for (const a of kids(root, 'abstractNum')) {
      const lv = new Map();
      for (const l of kids(a, 'lvl')) {
        const ind = readP(kid(l, 'pPr'));
        lv.set(num(wattr(l, 'ilvl'), 0), {
          fmt: wattr(kid(l, 'numFmt'), 'val') || 'decimal', text: wattr(kid(l, 'lvlText'), 'val') || '', start: num(wattr(kid(l, 'start'), 'val'), 1), left: ind.left, first: ind.first, r: readR(kid(l, 'rPr')),
        });
      }
      abs.set(wattr(a, 'abstractNumId'), lv);
    }
    for (const n of kids(root, 'num')) {
      const a = kid(n, 'abstractNumId');
      this.num.set(wattr(n, 'numId'), abs.get(a ? wattr(a, 'val') : null) || new Map());
    }
  }

  listPrefix(numId, ilvl) {
    const lv = this.num.get(numId);
    if (!lv) return null;
    const level = lv.get(ilvl);
    if (!level) return null;
    let c = this.counters.get(numId);
    if (!c) { c = []; this.counters.set(numId, c); }
    c[ilvl] = (c[ilvl] === undefined ? level.start : c[ilvl] + 1);
    c.length = ilvl + 1;
    if (level.fmt === 'bullet') return { text: /[-]/.test(level.text) || !level.text ? '•' : level.text, level };
    const fmtN = (n, f) => {
      if (f === 'lowerLetter') return String.fromCharCode(96 + ((n - 1) % 26) + 1);
      if (f === 'upperLetter') return String.fromCharCode(64 + ((n - 1) % 26) + 1);
      if (f === 'lowerRoman' || f === 'upperRoman') {
        const t = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
        let s = ''; let v = n;
        for (const [k, r] of t) while (v >= k) { s += r; v -= k; }
        return f === 'upperRoman' ? s.toUpperCase() : s;
      }
      return String(n);
    };
    const text = level.text.replace(/%(\d)/g, (_, d) => {
      const li = +d - 1;
      const lvl = lv.get(li);
      const val = c[li] === undefined ? (lvl ? lvl.start : 1) : c[li];
      return fmtN(val, lvl ? lvl.fmt : 'decimal');
    });
    return { text, level };
  }

  async image(rid) {
    if (this.images.has(rid)) return this.images.get(rid);
    const rel = this.rels.get(rid);
    let out = null;
    if (rel) {
      const path = 'word/' + rel.target.replace(/^\/?(word\/)?/, '');
      const f = this.zip.file(path) || this.zip.file(rel.target.replace(/^\//, ''));
      if (f) {
        const bytes = await f.async('uint8array');
        const isPng = bytes[0] === 0x89 && bytes[1] === 0x50, isJpg = bytes[0] === 0xff && bytes[1] === 0xd8;
        if (isPng || isJpg) out = { bytes, kind: isPng ? 'png' : 'jpg' };
        else {
          try {
            const d = await decodeImage(new Blob([bytes]));
            const c = document.createElement('canvas'); c.width = d.w; c.height = d.h;
            c.getContext('2d').drawImage(d.src, 0, 0);
            const u = c.toDataURL('image/png').split(',')[1];
            const bin = atob(u); const b = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k++) b[k] = bin.charCodeAt(k);
            out = { bytes: b, kind: 'png' };
          } catch (e) { out = null; }
        }
      }
    }
    this.images.set(rid, out);
    return out;
  }
}

// ------------------------------------------------------------------------------------------- model
async function parseRuns(dx, pEl, base, out, ctx) {
  for (const ch of Array.from(pEl.children)) {
    const n = ch.localName;
    if (n === 'r') await parseRun(dx, ch, base, out, ctx);
    else if (n === 'hyperlink' || n === 'ins' || n === 'smartTag' || n === 'sdt' || n === 'sdtContent' || n === 'fldSimple') {
      if (n === 'fldSimple') {
        const instr = (wattr(ch, 'instr') || '').trim().split(/\s+/)[0];
        if (instr === 'PAGE' || instr === 'NUMPAGES') { out.push({ text: '\u0001' + instr + '\u0001', st: base }); continue; }
      }
      await parseRuns(dx, ch, n === 'hyperlink' ? merge(base, { color: base.color || '#0563c1', u: true }) : base, out, ctx);
    }
  }
}

async function parseRun(dx, rEl, base, out, ctx) {
  const rs = merge(base, readR(kid(rEl, 'rPr')));
  const rStyle = kid(kid(rEl, 'rPr'), 'rStyle');
  const st = rStyle ? merge(dx.resolveStyle(wattr(rStyle, 'val')).r, readR(kid(rEl, 'rPr'))) : rs;
  const eff = rStyle ? merge(base, st) : rs;
  for (const c of Array.from(rEl.children)) {
    switch (c.localName) {
      case 't': out.push({ text: c.textContent, st: eff }); break;
      case 'tab': out.push({ tab: true, st: eff }); break;
      case 'br': out.push(wattr(c, 'type') === 'page' ? { pageBreak: true, st: eff } : { br: true, st: eff }); break;
      case 'noBreakHyphen': out.push({ text: '-', st: eff }); break;
      case 'instrText': { const k = (c.textContent || '').trim().split(/\s+/)[0]; if (k === 'PAGE' || k === 'NUMPAGES') out.push({ text: '\u0001' + k + '\u0001', st: eff, field: true }); break; }
      case 'drawing': {
        const ext = c.getElementsByTagNameNS(NS_WP, 'extent')[0];
        const blip = c.getElementsByTagNameNS(NS_A, 'blip')[0];
        if (ext && blip) {
          const rid = blip.getAttributeNS(NS_R, 'embed') || blip.getAttribute('r:embed');
          const img = rid ? await dx.image(rid) : null;
          if (img) out.push({ img, w: num(ext.getAttribute('cx'), 0) / 12700, h: num(ext.getAttribute('cy'), 0) / 12700, st: eff });
        }
        break;
      }
      default: break;
    }
  }
}

async function parseBlocks(dx, parent, ctx) {
  const blocks = [];
  for (const el of Array.from(parent.children)) {
    if (el.localName === 'p') blocks.push(await parseParagraph(dx, el, ctx));
    else if (el.localName === 'tbl') blocks.push(await parseTable(dx, el, ctx));
    else if (el.localName === 'sdt') { const c = kid(el, 'sdtContent'); if (c) blocks.push(...(await parseBlocks(dx, c, ctx))); }
  }
  return blocks;
}

async function parseParagraph(dx, pEl, ctx) {
  const pPr = kid(pEl, 'pPr');
  const direct = readP(pPr);
  const sid = wattr(kid(pPr, 'pStyle'), 'val') || dx.defaultPStyle;
  const sty = dx.resolveStyle(sid);
  let props = merge(merge(dx.def.p, sty.p), direct);
  let baseR = merge(dx.def.r, sty.r);
  baseR = merge(baseR, direct.rPr);
  const runs = [];
  await parseRuns(dx, pEl, baseR, runs, ctx);
  let prefix = null;
  if (props.numId && props.numId !== '0') {
    const pf = dx.listPrefix(props.numId, props.ilvl || 0);
    if (pf) {
      prefix = pf;
      if (pf.level.left !== undefined && direct.left === undefined) props = merge(props, { left: pf.level.left });
      if (pf.level.first !== undefined && direct.first === undefined) props = merge(props, { first: pf.level.first });
    }
  }
  const sect = kid(pPr, 'sectPr');
  return { t: 'p', props, runs, base: baseR, prefix, sect: sect ? readSect(sect) : null };
}

function readSect(s) {
  const o = {};
  const sz = kid(s, 'pgSz'); if (sz) { o.w = num(wattr(sz, 'w'), 11906) / 20; o.h = num(wattr(sz, 'h'), 16838) / 20; if (wattr(sz, 'orient') === 'landscape' && o.w < o.h) [o.w, o.h] = [o.h, o.w]; }
  const m = kid(s, 'pgMar'); if (m) o.m = { t: num(wattr(m, 'top'), 1440) / 20, b: num(wattr(m, 'bottom'), 1440) / 20, l: num(wattr(m, 'left'), 1440) / 20, r: num(wattr(m, 'right'), 1440) / 20, hd: num(wattr(m, 'header'), 720) / 20, ft: num(wattr(m, 'footer'), 720) / 20 };
  o.headerRid = (() => { const e = kids(s, 'headerReference').find((x) => (wattr(x, 'type') || 'default') === 'default'); return e ? e.getAttributeNS(NS_R, 'id') || e.getAttribute('r:id') : null; })();
  o.footerRid = (() => { const e = kids(s, 'footerReference').find((x) => (wattr(x, 'type') || 'default') === 'default'); return e ? e.getAttributeNS(NS_R, 'id') || e.getAttribute('r:id') : null; })();
  return o;
}

async function parseTable(dx, tEl, ctx) {
  const tPr = kid(tEl, 'tblPr');
  const style = wattr(kid(tPr, 'tblStyle'), 'val') || '';
  const styleName = (dx.styles.get(style) || {}).name || style;
  const borders = kid(tPr, 'tblBorders');
  let grid = !!(borders && kids(borders).length === 0 ? false : borders && Array.from(borders.children).some((b) => !['nil', 'none'].includes(wattr(b, 'val'))));
  if (!borders && /grid/i.test(styleName + style)) grid = true;
  const cols = kids(kid(tEl, 'tblGrid'), 'gridCol').map((g) => num(wattr(g, 'w'), 2000) / 20);
  const mar = kid(tPr, 'tblCellMar');
  const padL = mar && kid(mar, 'left') ? num(wattr(kid(mar, 'left'), 'w'), 108) / 20 : 5.4;
  const padR = mar && kid(mar, 'right') ? num(wattr(kid(mar, 'right'), 'w'), 108) / 20 : 5.4;
  const rows = [];
  for (const tr of kids(tEl, 'tr')) {
    const cells = [];
    let ci = 0;
    for (const tc of kids(tr, 'tc')) {
      const tcPr = kid(tc, 'tcPr');
      const span = tcPr && kid(tcPr, 'gridSpan') ? num(wattr(kid(tcPr, 'gridSpan'), 'val'), 1) : 1;
      const shd = kid(tcPr, 'shd');
      const cb = kid(tcPr, 'tcBorders');
      const noBorder = cb && Array.from(cb.children).every((b) => ['nil', 'none'].includes(wattr(b, 'val')));
      const w = cols.slice(ci, ci + span).reduce((a, b) => a + b, 0) || num(wattr(kid(tcPr, 'tcW'), 'w'), 2000) / 20;
      cells.push({ blocks: await parseBlocks(dx, tc, ctx), w, shade: shd ? colorOf(wattr(shd, 'fill')) : null, border: noBorder ? false : grid || (cb && !noBorder), vmerge: tcPr && kid(tcPr, 'vMerge') ? (wattr(kid(tcPr, 'vMerge'), 'val') || 'cont') : null });
      ci += span;
    }
    rows.push({ cells });
  }
  return { t: 'tbl', rows, cols, padL, padR };
}

// ------------------------------------------------------------------------------------------- layout
class Fonts {
  constructor(pdf) { this.pdf = pdf; this.cache = new Map(); this.sets = new Map(); }
  async get(family, b, i) {
    const name = FAMILY[family][(b ? 1 : 0) + (i ? 2 : 0)];
    if (!this.cache.has(name)) {
      const f = await this.pdf.embedFont(StandardFonts[name]);
      this.cache.set(name, f);
      this.sets.set(name, new Set(f.getCharacterSet()));
    }
    return { font: this.cache.get(name), set: this.sets.get(name) };
  }
}

let mctx = null;
const cssFamily = (fam) => (fam === 'times' ? "'Noto Naskh Arabic','Noto Nastaliq Urdu','Noto Serif',Georgia,serif" : fam === 'cour' ? "'Noto Sans Mono','Courier New',monospace" : "'Noto Naskh Arabic','Noto Sans Arabic','Noto Sans',Roboto,Arial,sans-serif");
function measureRaster(text, st, size) {
  if (!mctx) mctx = document.createElement('canvas').getContext('2d');
  mctx.font = `${st.i ? 'italic ' : ''}${st.b ? 'bold ' : ''}${size}px ${cssFamily(familyOf(st.font))}`;
  return mctx.measureText(text).width;
}
function renderRaster(text, st, size, color) {
  const k = 3;
  const w = Math.max(1, Math.ceil(measureRaster(text, st, size) + 2));
  const h = Math.ceil(size * 1.5);
  const c = document.createElement('canvas'); c.width = w * k; c.height = h * k;
  const g = c.getContext('2d'); g.scale(k, k);
  g.font = `${st.i ? 'italic ' : ''}${st.b ? 'bold ' : ''}${size}px ${cssFamily(familyOf(st.font))}`;
  g.fillStyle = color || '#000'; g.textBaseline = 'alphabetic';
  g.direction = RTL.test(text) ? 'rtl' : 'ltr';
  g.textAlign = g.direction === 'rtl' ? 'right' : 'left';
  g.fillText(text, g.direction === 'rtl' ? w - 1 : 1, size * 1.1);
  return { c, w, h };
}

export async function docxToPdf(bytes, onProgress = () => {}) {
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error('This is an old .doc file. Open it in Word or Google Docs, save it as .docx, then convert it here.');
  const zip = await JSZip.loadAsync(bytes);
  const dx = new Docx(zip);
  await dx.load();
  const body = dx.doc.getElementsByTagNameNS(NS_W, 'body')[0];
  if (!body) throw new Error('The document is empty.');
  const ctx = {};
  const blocks = await parseBlocks(dx, body, ctx);
  let sect = null;
  const bs = kid(body, 'sectPr');
  if (bs) sect = readSect(bs);
  for (const b of blocks) if (b.sect && !sect) sect = b.sect;
  const PW = (sect && sect.w) || 595.28, PH = (sect && sect.h) || 841.89;
  const M = (sect && sect.m) || { t: 72, b: 72, l: 72, r: 72, hd: 36, ft: 36 };

  const pdf = await PDFDocument.create();
  const fonts = new Fonts(pdf);
  const imgCache = new Map();
  const embedImg = async (img) => { if (!imgCache.has(img)) imgCache.set(img, img.kind === 'png' ? await pdf.embedPng(img.bytes) : await pdf.embedJpg(img.bytes)); return imgCache.get(img); };

  let headerBlocks = null, footerBlocks = null;
  const loadHF = async (rid) => {
    const rel = rid && dx.rels.get(rid);
    if (!rel) return null;
    const xml = await dx.text('word/' + rel.target.replace(/^\/?(word\/)?/, ''));
    if (!xml) return null;
    return parseBlocks(dx, parseXml(xml).documentElement, ctx);
  };
  if (sect) { headerBlocks = await loadHF(sect.headerRid); footerBlocks = await loadHF(sect.footerRid); }

  // ---- paragraph -> lines -------------------------------------------------------------------
  async function layoutParagraph(p, width, state = {}) {
    const props = p.props;
    const rtl = !!props.bidi || (p.runs.some((r) => r.text && RTL.test(r.text)) && !p.runs.some((r) => r.text && /[A-Za-z]{4,}/.test(r.text)));
    const left = (props.left || 0), right = props.right || 0;
    let first = props.first || 0;
    const toks = [];
    // list marker
    let markerTok = null;
    if (p.prefix) {
      const st = merge(p.base, p.prefix.level.r || {});
      markerTok = { text: p.prefix.text, st, marker: true };
    }
    for (const r of p.runs) {
      if (r.pageBreak) { toks.push({ pageBreak: true }); continue; }
      if (r.br) { toks.push({ br: true, st: r.st }); continue; }
      if (r.tab) { toks.push({ tab: true, st: r.st }); continue; }
      if (r.img) { toks.push({ img: r.img, w: r.w, h: r.h, st: r.st }); continue; }
      if (!r.text) continue;
      const text = r.st.caps ? r.text.toUpperCase() : r.text;
      for (const m of text.matchAll(/\s+|\S+/g)) toks.push({ text: m[0], st: r.st, space: /^\s/.test(m[0]) });
    }
    // measure
    for (const t of toks.concat(markerTok ? [markerTok] : [])) {
      if (!t.st) continue;
      let size = t.st.sz || 11;
      if (t.st.va === 'superscript' || t.st.va === 'subscript') size *= 0.65;
      t.size = size;
      if (t.text !== undefined) {
        const fam = familyOf(t.st.font);
        const { font, set } = await fonts.get(fam, t.st.b, t.st.i);
        const plain = t.text.replace(/\u0001\w+\u0001/g, '88');
        const latin = Array.from(plain).every((ch) => set.has(ch.codePointAt(0)) || ch === ' ' || ch === '\t');
        t.fontObj = font;
        t.raster = !latin;
        t.w = t.raster ? measureRaster(plain, t.st, size) : font.widthOfTextAtSize(plain.replace(/ /g, ' '), size);
      }
    }
    let markerX = left + Math.min(first, 0);
    if (markerTok && first >= 0) { markerX = left + first; first += markerTok.w + 6; }
    else if (markerTok) first = 0;     // hanging indent: the marker sits in the hanging space, text starts at `left`
    // wrap
    const lines = [];
    let cur = { toks: [], w: 0 };
    const startX = () => left + (lines.length === 0 ? first : 0);
    const maxW = () => width - right - startX();
    const pushLine = (hard) => { lines.push({ toks: cur.toks, w: cur.w, hard }); cur = { toks: [], w: 0 }; };
    let tabPos = 0;
    for (const t of toks) {
      if (t.pageBreak) { pushLine(true); lines[lines.length - 1].pageBreakAfter = true; continue; }
      if (t.br) { pushLine(true); continue; }
      if (t.tab) {
        const x = startX() + cur.w;
        const stop = Math.floor(x / 36 + 1) * 36;
        t.w = Math.max(4, stop - x); t.size = t.st.sz || 11; cur.toks.push(t); cur.w += t.w; continue;
      }
      if (t.img) {
        let { w, h } = t;
        const mw = Math.max(20, width - left - right);
        if (w > mw) { h *= mw / w; w = mw; }
        t.w = w; t.h = h;
        if (cur.toks.length && cur.w + w > maxW()) pushLine(false);
        cur.toks.push(t); cur.w += w; continue;
      }
      if (t.space) { if (cur.toks.length) { cur.toks.push(t); cur.w += t.w; } continue; }
      if (cur.toks.length && cur.w + t.w > maxW() + 0.01) {
        while (cur.toks.length && cur.toks[cur.toks.length - 1].space) { cur.w -= cur.toks[cur.toks.length - 1].w; cur.toks.pop(); }
        pushLine(false);
      }
      if (t.w > maxW() && t.text.length > 1) {
        // break an over-long word by characters
        let rest = t.text;
        while (rest) {
          let n = rest.length;
          const wOf = (s) => (t.raster ? measureRaster(s, t.st, t.size) : t.fontObj.widthOfTextAtSize(s, t.size));
          while (n > 1 && wOf(rest.slice(0, n)) > maxW() - cur.w) n--;
          const piece = rest.slice(0, n);
          cur.toks.push(Object.assign({}, t, { text: piece, w: wOf(piece) })); cur.w += wOf(piece);
          rest = rest.slice(n);
          if (rest) pushLine(false);
        }
        continue;
      }
      cur.toks.push(t); cur.w += t.w;
    }
    if (cur.toks.length || !lines.length) pushLine(true); else lines[lines.length - 1].hard = true;
    // line geometry
    const lineMult = props.lineRule === 'auto' || !props.lineRule ? (props.line || 240) / 240 : 1;
    const fixed = props.lineRule && props.lineRule !== 'auto' ? (props.line || 240) / 20 : 0;
    const baseSize = (p.base && p.base.sz) || 11;
    for (const ln of lines) {
      let maxSize = 0, maxImg = 0;
      for (const t of ln.toks) { if (t.img) maxImg = Math.max(maxImg, t.h); else if (t.size) maxSize = Math.max(maxSize, t.size); }
      if (!maxSize && !maxImg) maxSize = baseSize;
      ln.size = maxSize || baseSize;
      const textH = ln.size * 1.2 * lineMult;
      ln.h = fixed ? Math.max(fixed, maxImg) : Math.max(textH, maxImg + 2);
      ln.base = fixed ? fixed * 0.8 : Math.max(textH * 0.78, maxImg);
      if (maxImg && !fixed) ln.base = Math.max(textH * 0.78, maxImg + 1);
    }
    const j = props.jc || (rtl ? 'right' : 'left');
    const jc = j === 'start' ? (rtl ? 'right' : 'left') : j === 'end' ? (rtl ? 'left' : 'right') : j;
    const out = [];
    lines.forEach((ln, li) => {
      const x0 = left + (li === 0 ? first : 0);
      const aw = width - right - x0;
      out.push({
        h: ln.h, pageBreakAfter: ln.pageBreakAfter,
        draw: (page, ox, top, ph, pageNo) => {
          const freeW = aw - ln.w;
          let x = ox + x0;
          let order = ln.toks;
          let spaceExtra = 0;
          if (jc === 'center') x += freeW / 2;
          else if (jc === 'right') x += freeW;
          else if (jc === 'both' && !ln.hard && li < lines.length - 1) {
            const sp = ln.toks.filter((t) => t.space).length;
            if (sp) spaceExtra = freeW / sp;
          }
          if (rtl) order = ln.toks.slice().reverse();
          const baseY = ph - (top + ln.base);
          if (li === 0 && markerTok) drawTok(page, markerTok, rtl ? ox + width - right - markerTok.w : ox + markerX, baseY, pageNo, true);
          for (const t of order) {
            drawTok(page, t, x, baseY, pageNo, false, rtl);
            x += t.w + (t.space ? spaceExtra : 0);
          }
        },
        shade: props.shd,
      });
    });
    // marker placement for hanging indents is handled in drawTok via markerX
    return { lines: out, before: props.before || 0, after: props.after || 0, pageBreakBefore: props.pageBreakBefore, width, left, shd: props.shd, p, first };
  }

  const pending = [];     // raster draws awaiting async image embed
  function drawTok(page, t, x, baseY, pageNo, isMarker) {
    if (t.img) { pending.push(async () => { const e = await embedImg(t.img); page.drawImage(e, { x, y: baseY - 1, width: t.w, height: t.h }); }); return; }
    if (t.text === undefined || t.space) {
      if (t.space && t.st && (t.st.u || t.st.strike) && t.st.u) page.drawLine({ start: { x, y: baseY - 1.2 }, end: { x: x + t.w, y: baseY - 1.2 }, thickness: Math.max(0.5, t.size / 18), color: hexRgb(t.st.color) });
      return;
    }
    let tx = x, ty = baseY;
    if (t.st.va === 'superscript') ty += t.size * 0.55; else if (t.st.va === 'subscript') ty -= t.size * 0.2;
    const col = t.st.color || '#000000';
    const shd = t.st.shd || (t.st.hl && HL[t.st.hl]);
    if (shd) page.drawRectangle({ x: tx, y: ty - t.size * 0.25, width: t.w, height: t.size * 1.2, color: hexRgb(shd), borderWidth: 0 });
    const txt = t.text.replace(/\u0001(\w+)\u0001/g, (_, k) => (k === 'PAGE' ? String(pageNo) : String(state.total || '')));
    if (t.raster) {
      const rr = renderRaster(txt, t.st, t.size, col);
      pending.push(async () => { const png = await pdf.embedPng(dataToBytes(rr.c.toDataURL('image/png'))); page.drawImage(png, { x: tx - 1, y: ty - t.size * 1.1 + t.size * 0.0 - (rr.h - t.size * 1.5), width: rr.w, height: rr.h }); });
    } else if (txt.trim() || isMarker) {
      page.drawText(txt.replace(/ /g, ' ').replace(/[\t]/g, ' '), { x: tx, y: ty, size: t.size, font: t.fontObj, color: hexRgb(col) });
    }
    if (t.st.u) page.drawLine({ start: { x: tx, y: ty - t.size * 0.12 }, end: { x: tx + t.w, y: ty - t.size * 0.12 }, thickness: Math.max(0.5, t.size / 18), color: hexRgb(col) });
    if (t.st.strike) page.drawLine({ start: { x: tx, y: ty + t.size * 0.28 }, end: { x: tx + t.w, y: ty + t.size * 0.28 }, thickness: Math.max(0.5, t.size / 18), color: hexRgb(col) });
  }
  const state = { total: 0 };
  function dataToBytes(url) { const bin = atob(url.split(',')[1]); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }

  // ---- blocks -> boxes --------------------------------------------------------------------------
  async function layoutBlocks(list, width) {
    const boxes = [];
    for (const b of list) {
      if (b.t === 'p') boxes.push(await layoutParagraph(b, width));
      else if (b.t === 'tbl') boxes.push(...(await layoutTable(b, width)));
    }
    return boxes;
  }

  async function layoutTable(t, width) {
    const total = t.cols.reduce((a, c) => a + c, 0) || width;
    const k = total > width ? width / total : 1;
    const out = [];
    for (const row of t.rows) {
      const cells = [];
      let h = 0;
      for (const c of row.cells) {
        const cw = c.w * k;
        const inner = await layoutBlocks(c.blocks, Math.max(10, cw - t.padL - t.padR));
        let ch = 3;
        for (const bx of inner) ch += bx.before + bx.lines.reduce((a, l) => a + l.h, 0) + bx.after;
        cells.push({ c, cw, inner, ch });
        h = Math.max(h, ch);
      }
      out.push({
        row: true, h, before: 0, after: 0, lines: [{ h, draw: (page, ox, top, ph, pageNo) => {
          let x = ox;
          for (const cell of cells) {
            if (cell.c.shade) page.drawRectangle({ x, y: ph - top - h, width: cell.cw, height: h, color: hexRgb(cell.c.shade), borderWidth: 0 });
            if (cell.c.border) page.drawRectangle({ x, y: ph - top - h, width: cell.cw, height: h, borderColor: rgb(0.1, 0.1, 0.1), borderWidth: 0.5 });
            let y = top + 1.5;
            for (const bx of cell.inner) {
              y += bx.before;
              for (const ln of bx.lines) { ln.draw(page, x + t.padL, y, ph, pageNo); y += ln.h; }
              y += bx.after;
            }
            x += cell.cw;
          }
        } }],
      });
    }
    return out;
  }

  // ---- paging -------------------------------------------------------------------------------------
  const CW = PW - M.l - M.r;
  onProgress(0.15);
  const boxes = await layoutBlocks(blocks, CW);
  const hdrBoxes = headerBlocks ? await layoutBlocks(headerBlocks, CW) : [];
  const ftrBoxes = footerBlocks ? await layoutBlocks(footerBlocks, CW) : [];
  const bottom = PH - M.b;
  const pages = [];
  let page = null, y = 0;
  const newPage = () => { page = pdf.addPage([PW, PH]); pages.push(page); y = M.t; };
  newPage();
  let n = 0;
  for (const bx of boxes) {
    n++;
    if (n % 40 === 0) onProgress(0.15 + 0.6 * (n / boxes.length));
    if (bx.pageBreakBefore && y > M.t) newPage();
    y += bx.before;
    for (const ln of bx.lines) {
      if (y + ln.h > bottom + 0.5 && y > M.t) newPage();
      if (bx.shd && !bx.row) page.drawRectangle({ x: M.l + (bx.left || 0), y: PH - y - ln.h, width: CW - (bx.left || 0), height: ln.h, color: hexRgb(bx.shd), borderWidth: 0 });
      ln.draw(page, M.l, y, PH, pages.length);
      y += ln.h;
      if (ln.pageBreakAfter) newPage();
    }
    y += bx.after;
  }
  state.total = pages.length;
  // headers and footers
  const drawHF = (bxs, top, pageNo, pg) => {
    let yy = top;
    for (const bx of bxs) { yy += bx.before; for (const ln of bx.lines) { ln.draw(pg, M.l, yy, PH, pageNo); yy += ln.h; } yy += bx.after; }
  };
  pages.forEach((pg, i) => {
    if (hdrBoxes.length) drawHF(hdrBoxes, M.hd, i + 1, pg);
    if (ftrBoxes.length) {
      const hgt = ftrBoxes.reduce((a, bx) => a + bx.before + bx.after + bx.lines.reduce((s, l) => s + l.h, 0), 0);
      drawHF(ftrBoxes, PH - M.ft - hgt, i + 1, pg);
    }
  });
  onProgress(0.8);
  for (const job of pending) await job();
  onProgress(0.95);
  return pdf.save({ useObjectStreams: true });
}

/** Plain text -> PDF through the same engine (one paragraph per line). */
export async function textToPdf(text, { size = 11, mono = false } = {}) {
  const pdf = await PDFDocument.create();
  void pdf;
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const paras = text.replace(/\r\n?/g, '\n').split('\n').map((l) => `<w:p><w:pPr><w:spacing w:after="0"/></w:pPr><w:r><w:rPr><w:sz w:val="${size * 2}"/>${mono ? '<w:rFonts w:ascii="Courier New"/>' : ''}</w:rPr><w:t xml:space="preserve">${esc(l)}</w:t></w:r></w:p>`).join('');
  const zip = new JSZip();
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${NS_W}"><w:body>${paras}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567"/></w:sectPr></w:body></w:document>`);
  return docxToPdf(await zip.generateAsync({ type: 'uint8array' }));
}
