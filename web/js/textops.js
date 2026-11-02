// Content-stream level text removal.
//
// The editor lets a user retype text that already exists in a PDF.  To really replace it (and not just paint a
// white box over it) the original glyphs have to leave the page's content stream.  This module walks the
// stream with a small interpreter that tracks the CTM and text state, works out where every glyph lands,
// and rewrites the string operators so glyphs inside the target rectangles disappear while every other
// glyph stays exactly where it was (removed glyphs are replaced by a TJ spacing adjustment).
//
// It has no DOM dependency; PDFLib must be available as a global.
const PL = globalThis.PDFLib;
const { PDFName, PDFDict, PDFArray, PDFNumber, PDFRef, PDFRawStream, decodePDFRawStream } = PL;

let stdWidth = () => 600;
/** (baseFontName, code) -> advance in 1/1000 em, for the 14 standard fonts that carry no /Widths. */
export function setStdWidth(fn) { stdWidth = fn; }

// ------------------------------------------------------------------------------------------- tokenizer
const isWS = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
const isDelim = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
const NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)$/;

function tokenize(b) {
  const n = b.length;
  let i = 0;

  function skipWs() {
    while (i < n) {
      const c = b[i];
      if (isWS(c)) i++;
      else if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; }
      else break;
    }
  }
  function readString() {
    const s = i; i++;
    let depth = 1;
    const bytes = [];
    while (i < n && depth > 0) {
      let c = b[i++];
      if (c === 92) {
        c = b[i++];
        switch (c) {
          case 110: bytes.push(10); break;
          case 114: bytes.push(13); break;
          case 116: bytes.push(9); break;
          case 98: bytes.push(8); break;
          case 102: bytes.push(12); break;
          case 13: if (b[i] === 10) i++; break;
          case 10: break;
          default:
            if (c >= 48 && c <= 55) {
              let v = c - 48;
              for (let k = 0; k < 2 && b[i] >= 48 && b[i] <= 55; k++) v = v * 8 + (b[i++] - 48);
              bytes.push(v & 255);
            } else bytes.push(c);
        }
      } else if (c === 40) { depth++; bytes.push(c); }
      else if (c === 41) { depth--; if (depth > 0) bytes.push(c); }
      else bytes.push(c);
    }
    return { t: 'str', bytes: Uint8Array.from(bytes), s, e: i };
  }
  const hexVal = (c) => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);
  function readHex() {
    const s = i; i++;
    const d = [];
    while (i < n && b[i] !== 62) { const v = hexVal(b[i++]); if (v >= 0) d.push(v); }
    i++;
    if (d.length % 2) d.push(0);
    const bytes = new Uint8Array(d.length / 2);
    for (let k = 0; k < bytes.length; k++) bytes[k] = d[2 * k] * 16 + d[2 * k + 1];
    return { t: 'str', bytes, s, e: i };
  }
  function skipDict() {
    const s = i; i += 2;
    let depth = 1;
    while (i < n && depth > 0) {
      if (b[i] === 40) { readString(); continue; }
      if (b[i] === 60 && b[i + 1] === 60) { depth++; i += 2; continue; }
      if (b[i] === 62 && b[i + 1] === 62) { depth--; i += 2; continue; }
      i++;
    }
    return { t: 'dict', s, e: i };
  }
  function readName() {
    const s = i; i++;
    let v = '';
    while (i < n && !isWS(b[i]) && !isDelim(b[i])) {
      if (b[i] === 35 && hexVal(b[i + 1]) >= 0 && hexVal(b[i + 2]) >= 0) { v += String.fromCharCode(hexVal(b[i + 1]) * 16 + hexVal(b[i + 2])); i += 3; }
      else v += String.fromCharCode(b[i++]);
    }
    return { t: 'name', v, s, e: i };
  }
  function readWord() {
    const s = i;
    while (i < n && !isWS(b[i]) && !isDelim(b[i])) i++;
    const w = String.fromCharCode.apply(null, b.subarray(s, i));
    if (NUM_RE.test(w)) return { t: 'num', v: parseFloat(w), s, e: i };
    return { t: 'op', v: w, s, e: i };
  }
  function readInlineImage(start) {
    // after BI: find "ID", then the matching EI
    let p = i;
    let idPos = -1;
    while (p < n - 2) {
      if (b[p] === 73 && b[p + 1] === 68 && isWS(b[p - 1]) && (isWS(b[p + 2]) || p + 2 >= n)) { idPos = p; break; }
      p++;
    }
    if (idPos < 0) { i = n; return { t: 'op', v: 'BI', s: start, e: n }; }
    p = idPos + 3;
    while (p < n - 1) {
      if (b[p] === 69 && b[p + 1] === 73 && isWS(b[p - 1]) && (p + 2 >= n || isWS(b[p + 2]) || isDelim(b[p + 2]))) { break; }
      p++;
    }
    i = Math.min(n, p + 2);
    return { t: 'op', v: 'BI', s: start, e: i };
  }
  function next() {
    skipWs();
    if (i >= n) return null;
    const c = b[i];
    if (c === 40) return readString();
    if (c === 47) return readName();
    if (c === 91) {
      const s = i; i++;
      const items = [];
      for (;;) {
        skipWs();
        if (i >= n) break;
        if (b[i] === 93) { i++; break; }
        const t = next();
        if (!t) break;
        items.push(t);
      }
      return { t: 'arr', items, s, e: i };
    }
    if (c === 60) return b[i + 1] === 60 ? skipDict() : readHex();
    if (c === 62 || c === 41 || c === 93 || c === 123 || c === 125) { i++; return { t: 'junk', s: i - 1, e: i }; }
    const t = readWord();
    if (t.t === 'op' && t.v === 'BI') return readInlineImage(t.s);
    return t;
  }
  return { next };
}

// ------------------------------------------------------------------------------------------- matrices
const mul = (a, b) => [
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
];
const ID = [1, 0, 0, 1, 0, 0];

// ------------------------------------------------------------------------------------------- pdf objects
const lookup = (lib, o) => (o instanceof PDFRef ? lib.context.lookup(o) : o);
const nameOf = (o) => (o && o.asString ? o.asString().replace(/^\//, '') : '');
const numOf = (o, d = 0) => (o instanceof PDFNumber ? o.asNumber() : d);

function inherited(node, key) {
  let n = node;
  for (let k = 0; n && k < 32; k++) {
    const v = n.lookup ? n.lookup(PDFName.of(key)) : undefined;
    if (v) return v;
    n = n.lookup(PDFName.of('Parent'));
  }
  return undefined;
}

function decodeStream(s) {
  if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode();
  if (s && s.getUnencodedContents) return s.getUnencodedContents();
  throw new Error('unsupported stream');
}

const fontCache = new WeakMap();
function fontInfo(lib, fontDict) {
  if (!fontDict) return null;
  let fi = fontCache.get(fontDict);
  if (fi) return fi;
  const subtype = nameOf(fontDict.lookup(PDFName.of('Subtype')));
  const baseFont = nameOf(fontDict.lookup(PDFName.of('BaseFont'))).replace(/^[A-Z]{6}\+/, '');
  if (subtype === 'Type0') {
    const desc = fontDict.lookup(PDFName.of('DescendantFonts'));
    const cf = desc instanceof PDFArray ? desc.lookup(0) : null;
    const dw = cf ? numOf(cf.lookup(PDFName.of('DW')), 1000) : 1000;
    const map = new Map();
    const W = cf ? cf.lookup(PDFName.of('W')) : null;
    if (W instanceof PDFArray) {
      for (let i = 0; i < W.size();) {
        const first = W.lookup(i);
        const second = W.lookup(i + 1);
        if (second instanceof PDFArray) {
          const c0 = numOf(first);
          for (let k = 0; k < second.size(); k++) map.set(c0 + k, numOf(second.lookup(k)));
          i += 2;
        } else {
          const c0 = numOf(first), c1 = numOf(second), w = numOf(W.lookup(i + 2));
          if (c1 - c0 < 70000) for (let c = c0; c <= c1; c++) map.set(c, w);
          i += 3;
        }
      }
    }
    fi = { baseFont, bpc: 2, width: (code) => (map.has(code) ? map.get(code) : dw) };
  } else {
    const first = numOf(fontDict.lookup(PDFName.of('FirstChar')), 0);
    const W = fontDict.lookup(PDFName.of('Widths'));
    const fd = fontDict.lookup(PDFName.of('FontDescriptor'));
    const missing = fd instanceof PDFDict ? numOf(fd.lookup(PDFName.of('MissingWidth')), 0) : 0;
    let scale = 1;
    if (subtype === 'Type3') {
      const fm = fontDict.lookup(PDFName.of('FontMatrix'));
      if (fm instanceof PDFArray) scale = numOf(fm.lookup(0), 0.001) * 1000;
    }
    if (W instanceof PDFArray) {
      const arr = [];
      for (let k = 0; k < W.size(); k++) arr.push(numOf(W.lookup(k)));
      fi = { baseFont, bpc: 1, width: (code) => ((code - first >= 0 && code - first < arr.length ? arr[code - first] : missing) * scale) };
    } else {
      fi = { baseFont, bpc: 1, width: (code) => stdWidth(baseFont, code) };
    }
  }
  fontCache.set(fontDict, fi);
  return fi;
}

// ------------------------------------------------------------------------------------------- colour
function toHex(r, g, b) {
  const h = (v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return '#' + h(r) + h(g) + h(b);
}
function colourFrom(nums) {
  if (nums.length === 1) return toHex(nums[0], nums[0], nums[0]);
  if (nums.length === 3) return toHex(nums[0], nums[1], nums[2]);
  if (nums.length === 4) { const k = 1 - nums[3]; return toHex((1 - nums[0]) * k, (1 - nums[1]) * k, (1 - nums[2]) * k); }
  return null;
}

// ------------------------------------------------------------------------------------------- interpreter
const fmt = (v) => (Math.round(v * 1000) / 1000).toString();
const hexOf = (codes, bpc) => {
  let s = '';
  for (const c of codes) s += bpc === 2 ? c.toString(16).padStart(4, '0') : c.toString(16).padStart(2, '0');
  return s;
};

function cloneGs(g) { return Object.assign({}, g); }

function run(lib, buf, res, ctx, init, depth) {
  const edits = [];
  const tk = tokenize(buf);
  let gs = init;
  const stack = [];
  let tm = ID, tlm = ID;
  let operands = [];

  const fonts = res ? res.lookup(PDFName.of('Font')) : null;
  const xobjs = res ? res.lookup(PDFName.of('XObject')) : null;

  function glyphInside(A, w, fs) {
    const half = (w / 1000) * fs * gs.th * 0.5;
    const up = 0.3 * fs + gs.ts;
    const cx = A[4] + half * A[0] + up * A[2];
    const cy = A[5] + half * A[1] + up * A[3];
    for (const r of ctx.rects) if (cx >= r.x0 && cx <= r.x1 && cy >= r.y0 && cy <= r.y1) return true;
    return false;
  }

  /** Processes one string/array operand; returns replacement TJ text or null when nothing was removed. */
  function show(items) {
    const f = gs.font;
    const fs = gs.fs;
    const bpc = f ? f.bpc : 1;
    const out = [];            // {codes:[]} | {num}
    let removedAny = false;
    const pushCodes = (c) => { const l = out[out.length - 1]; if (l && l.codes) l.codes.push(c); else out.push({ codes: [c] }); };
    const pushNum = (v) => { const l = out[out.length - 1]; if (l && l.num !== undefined) l.num += v; else out.push({ num: v }); };
    for (const it of items) {
      if (it.t === 'num') { tm = mul([1, 0, 0, 1, (-it.v / 1000) * fs * gs.th, 0], tm); pushNum(it.v); continue; }
      if (it.t !== 'str') continue;
      const b = it.bytes;
      for (let k = 0; k < b.length; k += bpc) {
        const code = bpc === 2 ? (b[k] << 8) | (b[k + 1] || 0) : b[k];
        const w = f ? f.width(code) : 600;
        const A = mul(tm, gs.ctm);
        const spacing = gs.tc + (bpc === 1 && code === 32 ? gs.tw : 0);
        const inside = fs !== 0 && ctx.rects.length > 0 && glyphInside(A, w, fs);
        if (inside) {
          ctx.count++;
          const key = (f ? f.baseFont : '') + '|' + gs.fill + '|' + fmt(fs * Math.hypot(A[2], A[3]));
          ctx.hits.set(key, (ctx.hits.get(key) || 0) + 1);
          if (ctx.remove) { removedAny = true; pushNum(-(w + (spacing * 1000) / fs)); }
          else pushCodes(code);
        } else pushCodes(code);
        tm = mul([1, 0, 0, 1, ((w / 1000) * fs + spacing) * gs.th, 0], tm);
      }
    }
    if (!removedAny) return null;
    ctx.removed++;
    return '[' + out.map((o) => (o.codes ? '<' + hexOf(o.codes, bpc) + '>' : fmt(o.num))).join(' ') + '] TJ';
  }

  function nl() { tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm); tm = tlm; }

  for (let t = tk.next(); t; t = tk.next()) {
    if (t.t !== 'op') { operands.push(t); continue; }
    const op = t.v;
    const nums = operands.filter((o) => o.t === 'num').map((o) => o.v);
    try {
      switch (op) {
        case 'q': stack.push(cloneGs(gs)); break;
        case 'Q': if (stack.length) gs = stack.pop(); break;
        case 'cm': if (nums.length === 6) gs.ctm = mul(nums, gs.ctm); break;
        case 'BT': tm = ID; tlm = ID; break;
        case 'Tc': gs.tc = nums[0] || 0; break;
        case 'Tw': gs.tw = nums[0] || 0; break;
        case 'Tz': gs.th = (nums[0] === undefined ? 100 : nums[0]) / 100; break;
        case 'TL': gs.tl = nums[0] || 0; break;
        case 'Ts': gs.ts = nums[0] || 0; break;
        case 'Tf': {
          const nm = operands.find((o) => o.t === 'name');
          gs.fs = nums[0] || 0;
          gs.font = null;
          if (nm && fonts instanceof PDFDict) {
            const fd = fonts.lookup(PDFName.of(nm.v));
            if (fd instanceof PDFDict) gs.font = fontInfo(lib, fd);
          }
          break;
        }
        case 'Td': tlm = mul([1, 0, 0, 1, nums[0] || 0, nums[1] || 0], tlm); tm = tlm; break;
        case 'TD': gs.tl = -(nums[1] || 0); tlm = mul([1, 0, 0, 1, nums[0] || 0, nums[1] || 0], tlm); tm = tlm; break;
        case 'Tm': if (nums.length === 6) { tlm = nums.slice(); tm = tlm; } break;
        case 'T*': nl(); break;
        case 'g': case 'rg': case 'k': { const c = colourFrom(nums); if (c) gs.fill = c; break; }
        case 'sc': case 'scn': { if (!operands.some((o) => o.t === 'name')) { const c = colourFrom(nums); if (c) gs.fill = c; } break; }
        case 'Tj': case 'TJ': {
          const o = operands[operands.length - 1];
          if (!o) break;
          const items = o.t === 'arr' ? o.items : [o];
          const rep = show(items);
          if (rep) edits.push({ s: o.s, e: t.e, text: rep });
          break;
        }
        case "'": case '"': {
          const strTok = operands[operands.length - 1];
          if (op === '"' && nums.length >= 2) { gs.tw = nums[0]; gs.tc = nums[1]; }
          nl();
          if (!strTok || strTok.t !== 'str') break;
          const rep = show([strTok]);
          if (rep) {
            const first = operands[0];
            const pre = op === '"' ? `${fmt(gs.tw)} Tw ${fmt(gs.tc)} Tc ` : '';
            edits.push({ s: first.s, e: t.e, text: pre + 'T* ' + rep });
          }
          break;
        }
        case 'Do': {
          const nm = operands.find((o) => o.t === 'name');
          if (!nm || !(xobjs instanceof PDFDict) || depth > 6) break;
          const ref = xobjs.get(PDFName.of(nm.v));
          const xo = lookup(lib, ref);
          if (!xo || !xo.dict || nameOf(xo.dict.lookup(PDFName.of('Subtype'))) !== 'Form') break;
          const key = ref instanceof PDFRef ? ref.toString() : null;
          if (key && ctx.visited.has(key)) break;
          if (key) ctx.visited.add(key);
          let fb;
          try { fb = decodeStream(xo); } catch (e) { break; }
          const mArr = xo.dict.lookup(PDFName.of('Matrix'));
          let m = ID;
          if (mArr instanceof PDFArray && mArr.size() === 6) m = Array.from({ length: 6 }, (_, k) => numOf(mArr.lookup(k)));
          const fres = xo.dict.lookup(PDFName.of('Resources')) || res;
          const sub = cloneGs(gs);
          sub.ctm = mul(m, gs.ctm);
          const r = run(lib, fb, fres, ctx, sub, depth + 1);
          if (r.edits.length && ctx.remove && ref instanceof PDFRef) {
            const nb = applyEdits(fb, r.edits);
            const entries = {};
            xo.dict.entries().forEach(([k, v]) => {
              const kn = k.asString();
              if (kn !== '/Filter' && kn !== '/DecodeParms' && kn !== '/Length') entries[kn.slice(1)] = v;
            });
            lib.context.assign(ref, lib.context.flateStream(nb, entries));
          }
          break;
        }
        default: break;
      }
    } catch (e) { /* a malformed operator must never abort the whole page */ }
    operands = [];
  }
  return { edits };
}

function applyEdits(buf, edits) {
  const enc = new TextEncoder();
  const parts = [];
  let pos = 0;
  edits.sort((a, b) => a.s - b.s);
  for (const e of edits) {
    if (e.s < pos) continue;
    parts.push(buf.subarray(pos, e.s), enc.encode(e.text));
    pos = e.e;
  }
  parts.push(buf.subarray(pos));
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ------------------------------------------------------------------------------------------- public API
function pageContents(lib, node) {
  const c = node.lookup(PDFName.of('Contents'));
  const streams = [];
  if (c instanceof PDFArray) { for (let i = 0; i < c.size(); i++) streams.push(c.lookup(i)); }
  else if (c) streams.push(c);
  const bufs = streams.map((s) => decodeStream(s));
  let len = 0;
  for (const b of bufs) len += b.length + 1;
  const out = new Uint8Array(len);
  let o = 0;
  for (const b of bufs) { out.set(b, o); o += b.length; out[o++] = 10; }
  return out;
}

/**
 * rects: [{x0,y0,x1,y1}] in PDF user space.
 * remove=false only reports what lies there (font, size, colour); remove=true also deletes the glyphs.
 * Returns {count, removed, baseFont, size, color}
 */
export function scanText(lib, pageIndex, rects, { remove = false } = {}) {
  const none = { count: 0, removed: 0, baseFont: '', size: 0, color: '#000000' };
  try {
    const page = lib.getPage(pageIndex);
    const node = page.node;
    const buf = pageContents(lib, node);
    const res = inherited(node, 'Resources');
    const ctx = { rects, remove, count: 0, removed: 0, hits: new Map(), visited: new Set() };
    const gs0 = { ctm: ID, font: null, fs: 0, tc: 0, tw: 0, th: 1, tl: 0, ts: 0, fill: '#000000' };
    const { edits } = run(lib, buf, res, ctx, gs0, 0);
    if (remove && edits.length) {
      const nb = applyEdits(buf, edits);
      const ref = lib.context.register(lib.context.flateStream(nb));
      node.set(PDFName.of('Contents'), ref);
    }
    let best = null, bestN = 0;
    ctx.hits.forEach((n, k) => { if (n > bestN) { best = k; bestN = n; } });
    if (!best) return Object.assign(none, { count: ctx.count, removed: ctx.removed });
    const [baseFont, color, size] = best.split('|');
    return { count: ctx.count, removed: ctx.removed, baseFont, color, size: parseFloat(size) };
  } catch (e) {
    return none;
  }
}

/** Maps a PDF BaseFont name onto the three bundled families. */
export function classifyFont(baseFont) {
  const n = (baseFont || '').toLowerCase();
  const bold = /bold|black|heavy|semibold|demi|extrab/.test(n);
  const italic = /italic|oblique|ital\b|-it\b|slanted/.test(n);
  let font = 'helv';
  if (/courier|mono|consol|typewriter|menlo|lucidacon/.test(n)) font = 'cour';
  else if (/sans|arial|helvet|calibri|verdana|tahoma|segoe|roboto|open|inter|gothic/.test(n)) font = 'helv';
  else if (/times|serif|georgia|garamond|cambria|minion|palatino|bookman|century|roman|book|song|ming/.test(n)) font = 'times';
  return { font, bold, italic };
}
