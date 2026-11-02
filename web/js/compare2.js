// Word-level PDF comparison: finds what is the same / different, highlights it on the real pages, builds a professional report.
import { pageRows } from './pdfx.js';
import { renderPage, canvasToBytes } from './pdfops.js';

const { PDFDocument, StandardFonts, rgb, BlendMode } = PDFLib;
const openPdf = (bytes) => window.pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;

// ===================================================================================== reading
export async function readWords(pdf, onProgress = () => {}) {
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n), vp = page.getViewport({ scale: 1 });
    const rows = await pageRows(page), words = [];
    for (const r of rows) for (const c of r.cells) {
      const len = Math.max(1, c.str.length), re = /\S+/g; let m;
      while ((m = re.exec(c.str))) {
        const n2 = m[0].toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''); if (!n2) continue;
        words.push({ t: m[0], n: n2, x0: c.x + c.w * (m.index / len), x1: c.x + c.w * ((m.index + m[0].length) / len), y: r.y, size: r.size, st: '' });
      }
    }
    pages.push({ words, w: vp.width, h: vp.height });
    onProgress(n / pdf.numPages);
  }
  return pages;
}

// ===================================================================================== Myers diff
function myers(a, b) {
  let s = 0; while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length; while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const A = a.slice(s, ea), B = b.slice(s, eb), N = A.length, M = B.length, ops = [];
  for (let i = 0; i < s; i++) ops.push(['=', i, i]);
  const mid = [];
  if (N === 0) for (let j = 0; j < M; j++) mid.push(['+', -1, j]);
  else if (M === 0) for (let i = 0; i < N; i++) mid.push(['-', i, -1]);
  else {
    const MAX = Math.min(N + M, 2200), off = MAX + 1; let V = new Int32Array(2 * MAX + 3); const trace = []; let D = -1;
    outer: for (let d = 0; d <= MAX; d++) {
      trace.push(V.slice());
      for (let k = -d; k <= d; k += 2) {
        let x = (k === -d || (k !== d && V[off + k - 1] < V[off + k + 1])) ? V[off + k + 1] : V[off + k - 1] + 1, y = x - k;
        while (x < N && y < M && A[x] === B[y]) { x++; y++; }
        V[off + k] = x;
        if (x >= N && y >= M) { D = d; break outer; }
      }
    }
    if (D < 0) { for (let i = 0; i < N; i++) mid.push(['-', i, -1]); for (let j = 0; j < M; j++) mid.push(['+', -1, j]); }
    else {
      let x = N, y = M; const rev = [];
      for (let d = D; d >= 0; d--) {
        const v = trace[d], k = x - y;
        const pk = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? k + 1 : k - 1;
        const px = d === 0 ? 0 : v[off + pk], py = d === 0 ? 0 : px - pk;
        while (x > px && y > py) { rev.push(['=', x - 1, y - 1]); x--; y--; }
        if (d > 0) { if (x === px) rev.push(['+', -1, y - 1]); else rev.push(['-', x - 1, -1]); }
        x = px; y = py;
      }
      rev.reverse().forEach((o) => mid.push(o));
    }
  }
  mid.forEach((o) => ops.push([o[0], o[1] < 0 ? -1 : o[1] + s, o[2] < 0 ? -1 : o[2] + s]));
  for (let i = ea; i < a.length; i++) ops.push(['=', i, eb + i - ea]);
  return ops;
}

// ===================================================================================== compare
export function compareWords(pagesA, pagesB) {
  const flat = (pages) => { const t = []; pages.forEach((p, i) => p.words.forEach((w) => t.push({ w, page: i + 1 }))); return t; };
  const TA = flat(pagesA), TB = flat(pagesB), ids = new Map();
  const id = (s) => { let v = ids.get(s); if (v === undefined) { v = ids.size; ids.set(s, v); } return v; };
  const ops = myers(TA.map((x) => id(x.w.n)), TB.map((x) => id(x.w.n)));
  let same = 0, removed = 0, added = 0;
  for (const [t, i, j] of ops) { if (t === '=') { TA[i].w.st = 'same'; TB[j].w.st = 'same'; same++; } else if (t === '-') { TA[i].w.st = 'diff'; removed++; } else { TB[j].w.st = 'diff'; added++; } }
  // segments → hunks (small unchanged gaps between changes are folded in) and matching passages
  const segs = []; let cur = null;
  for (const [t, i, j] of ops) {
    const kind = t === '=' ? 'same' : 'diff';
    if (!cur || cur.kind !== kind) { cur = { kind, a: [], b: [] }; segs.push(cur); }
    if (t === '=') { cur.a.push(i); cur.b.push(j); } else if (t === '-') cur.a.push(i); else cur.b.push(j);
  }
  const hunks = [], blocks = [];
  for (let s = 0; s < segs.length; s++) {
    const g = segs[s];
    if (g.kind === 'same') { if (g.a.length >= 6) blocks.push({ len: g.a.length, text: g.a.map((i) => TA[i].w.t).join(' '), pa: TA[g.a[0]].page, pb: TB[g.b[0]].page }); continue; }
    let a = g.a.slice(), b = g.b.slice();
    while (segs[s + 1] && segs[s + 1].kind === 'same' && segs[s + 1].a.length <= 2 && segs[s + 2] && segs[s + 2].kind === 'diff') { a = a.concat(segs[s + 1].a, segs[s + 2].a); b = b.concat(segs[s + 1].b, segs[s + 2].b); s += 2; }
    hunks.push({ type: a.length && b.length ? 'Changed' : a.length ? 'Removed' : 'Added', old: a.map((i) => TA[i].w.t).join(' '), nu: b.map((i) => TB[i].w.t).join(' '), pa: a.length ? TA[a[0]].page : 0, pb: b.length ? TB[b[0]].page : 0 });
  }
  blocks.sort((x, y) => y.len - x.len);
  const per = (pages) => pages.map((p, i) => ({ p: i + 1, same: p.words.filter((w) => w.st === 'same').length, diff: p.words.filter((w) => w.st === 'diff').length }));
  const nA = TA.length, nB = TB.length;
  return { same, removed, added, wordsA: nA, wordsB: nB, sim: nA + nB ? Math.round((2 * same / (nA + nB)) * 1000) / 10 : 100, hunks, blocks, perA: per(pagesA), perB: per(pagesB), pagesA, pagesB };
}

// ===================================================================================== highlighting
const GREEN = [30, 160, 70], RED = [225, 40, 30];
/** Merged highlight boxes per page: [{x0,x1,y,size,st}] (PDF units, baseline y). */
function boxes(words) {
  const out = []; let c = null;
  for (const w of words) {
    if (!w.st) continue;
    if (c && c.st === w.st && Math.abs(c.y - w.y) < 1.5 && w.x0 - c.x1 < w.size * 1.4 && w.x0 >= c.x0) { c.x1 = Math.max(c.x1, w.x1); c.size = Math.max(c.size, w.size); }
    else { c = { x0: w.x0, x1: w.x1, y: w.y, size: w.size, st: w.st }; out.push(c); }
  }
  return out;
}

/** The real PDF with green / red highlights drawn over its text. */
export async function highlightedCopy(bytes, pages) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const ps = doc.getPages();
  pages.forEach((pg, i) => {
    const page = ps[i]; if (!page) return;
    for (const b of boxes(pg.words)) {
      const col = b.st === 'same' ? GREEN : RED;
      page.drawRectangle({ x: b.x0 - 1, y: b.y - b.size * 0.22, width: b.x1 - b.x0 + 2, height: b.size * 1.18, color: rgb(col[0] / 255, col[1] / 255, col[2] / 255), opacity: 0.3, blendMode: BlendMode.Multiply, borderWidth: 0 });
    }
  });
  doc.setTitle('Highlighted copy — green: same text, red: different text');
  return doc.save({ useObjectStreams: true });
}

async function highlightedImage(jsDoc, n, words, k, quality) {
  const c = await renderPage(jsDoc, n, { scale: k });
  const g = c.getContext('2d'), vp = (await jsDoc.getPage(n)).getViewport({ scale: k });
  for (const b of boxes(words)) {
    const [x0, y0] = vp.convertToViewportPoint(b.x0 - 1, b.y), [x1] = vp.convertToViewportPoint(b.x1 + 1, b.y);
    const col = b.st === 'same' ? GREEN : RED;
    g.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${b.st === 'same' ? 0.3 : 0.38})`;
    g.fillRect(Math.min(x0, x1), y0 - b.size * k * 0.98, Math.abs(x1 - x0), b.size * k * 1.2);
  }
  return canvasToBytes(c, 'image/jpeg', quality);
}

// ===================================================================================== report
export async function buildReport(res, { nameA, nameB, bytesA, bytesB, onProgress = () => {} }) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 841.89, H = 595.28, M = 34, GAP = 16, COLW = (W - 2 * M - GAP) / 2;
  const cG = rgb(0.12, 0.63, 0.27), cR = rgb(0.88, 0.16, 0.12), gBG = rgb(0.91, 0.97, 0.93), rBG = rgb(1, 0.92, 0.91), INK = rgb(0.1, 0.1, 0.13), DIM = rgb(0.4, 0.42, 0.48), LINE = rgb(0.8, 0.82, 0.86);
  const cs = new Set(font.getCharacterSet());
  const safe = (t) => Array.from(String(t).normalize('NFKC')).map((c) => (cs.has(c.codePointAt(0)) ? c : '?')).join('');
  const wrap = (t, f, size, w) => {
    const out = []; let cur = '';
    for (let word of safe(t).split(/\s+/).filter(Boolean)) {
      while (f.widthOfTextAtSize(word, size) > w) { let k = word.length; while (k > 1 && f.widthOfTextAtSize(word.slice(0, k), size) > w) k--; if (cur) { out.push(cur); cur = ''; } out.push(word.slice(0, k)); word = word.slice(k); }
      const test = cur ? cur + ' ' + word : word;
      if (f.widthOfTextAtSize(test, size) > w && cur) { out.push(cur); cur = word; } else cur = test;
    }
    if (cur) out.push(cur);
    return out.length ? out : [''];
  };
  let page = null, y = 0;
  const newPage = () => {
    page = doc.addPage([W, H]);
    page.drawText('Comparison report', { x: M, y: H - 22, size: 8, font: bold, color: DIM });
    page.drawText(safe(`${nameA}  vs  ${nameB}`).slice(0, 120), { x: M + 90, y: H - 22, size: 8, font, color: DIM });
    page.drawLine({ start: { x: M, y: H - 27 }, end: { x: W - M, y: H - 27 }, thickness: 0.5, color: LINE });
    y = H - 42;
  };
  const need = (h) => { if (!page || y - h < M + 14) { newPage(); return true; } return false; };
  const heading = (t, size = 14) => { need(size + 40); page.drawText(safe(t), { x: M, y: y - size, size, font: bold, color: INK }); y -= size + 8; };
  const nA = res.pagesA.length, nB = res.pagesB.length, tot = res.removed + res.added;

  // ---- cover
  newPage();
  page.drawText('Comparison report', { x: M, y: y - 24, size: 26, font: bold, color: INK }); y -= 36;
  page.drawText(safe(`Generated ${new Date().toLocaleString()}  ·  word-by-word comparison, ignoring capitals, punctuation and line breaks`), { x: M, y: y - 9, size: 9, font, color: DIM }); y -= 24;
  const box = (x, label, name, pages, words) => { page.drawRectangle({ x, y: y - 60, width: COLW, height: 60, color: rgb(0.96, 0.97, 0.99), borderColor: LINE, borderWidth: 0.6 }); page.drawText(label, { x: x + 10, y: y - 16, size: 8, font: bold, color: DIM }); page.drawText(safe(name).slice(0, 62), { x: x + 10, y: y - 33, size: 12, font: bold, color: INK }); page.drawText(`${pages} page${pages === 1 ? '' : 's'}  ·  ${words} words`, { x: x + 10, y: y - 49, size: 9, font, color: DIM }); };
  box(M, 'OLD VERSION', nameA, nA, res.wordsA); box(M + COLW + GAP, 'NEW VERSION', nameB, nB, res.wordsB); y -= 80;
  page.drawText(safe(tot === 0 ? 'The two documents contain exactly the same words.' : `${res.sim}% of the text is the same — ${res.hunks.length} place${res.hunks.length === 1 ? '' : 's'} differ.`), { x: M, y: y - 14, size: 15, font: bold, color: tot ? cR : cG }); y -= 32;
  // match bar
  const bw = W - 2 * M, gw = bw * (res.sim / 100);
  page.drawRectangle({ x: M, y: y - 14, width: bw, height: 14, color: rBG }); page.drawRectangle({ x: M, y: y - 14, width: gw, height: 14, color: cG });
  y -= 32;
  page.drawRectangle({ x: M, y: y - 10, width: 14, height: 12, color: cG, opacity: 0.45 }); page.drawText('GREEN = same text in both documents', { x: M + 20, y: y - 8, size: 9.5, font: bold, color: INK });
  page.drawRectangle({ x: M + 280, y: y - 10, width: 14, height: 12, color: cR, opacity: 0.5 }); page.drawText('RED = different (changed, removed or added)', { x: M + 300, y: y - 8, size: 9.5, font: bold, color: INK }); y -= 28;
  page.drawText(safe('The real pages of both PDFs follow, with the highlighting drawn on their text. Summary tables are at the end.'), { x: M, y: y - 9, size: 9.5, font, color: DIM });
  page.drawText(safe('Both original PDFs are attached to this report (PDF viewers show them under "Attachments").'), { x: M, y: y - 23, size: 9.5, font, color: DIM });

  // ---- real pages with highlights
  const jsA = await openPdf(bytesA), jsB = await openPdf(bytesB);
  try {
    const N = Math.max(nA, nB), cap = Math.min(N, 150), k = N > 40 ? 1.1 : N > 15 ? 1.4 : 1.8, q = N > 40 ? 0.6 : 0.72;
    for (let p = 1; p <= cap; p++) {
      onProgress((p - 1) / cap, `Drawing page ${p} of ${N}`);
      newPage();
      const area = { top: y, h: y - M - 26 };
      for (const [side, js, pages, cnt, name, x] of [['OLD', jsA, res.pagesA, res.perA, nameA, M], ['NEW', jsB, res.pagesB, res.perB, nameB, M + COLW + GAP]]) {
        page.drawRectangle({ x, y: area.top - 16, width: COLW, height: 16, color: rgb(0.2, 0.25, 0.4) });
        const st = cnt[p - 1];
        page.drawText(safe(`${side} · ${name} · page ${p}` + (st ? `  ·  ${st.same} same / ${st.diff} different` : '')).slice(0, 100), { x: x + 6, y: area.top - 11.5, size: 8, font: bold, color: rgb(1, 1, 1) });
        if (!pages[p - 1]) { page.drawRectangle({ x, y: area.top - 24 - 120, width: COLW, height: 120, color: rBG }); page.drawText('This page does not exist in this version', { x: x + 12, y: area.top - 24 - 62, size: 10, font: bold, color: cR }); continue; }
        const img = await doc.embedJpg(await highlightedImage(js, p, pages[p - 1].words, k, q));
        const sc = Math.min(COLW / img.width, (area.h - 22) / img.height), dw = img.width * sc, dh = img.height * sc;
        page.drawImage(img, { x: x + (COLW - dw) / 2, y: area.top - 22 - dh, width: dw, height: dh });
        page.drawRectangle({ x: x + (COLW - dw) / 2, y: area.top - 22 - dh, width: dw, height: dh, borderColor: LINE, borderWidth: 0.6 });
      }
    }
    if (N > cap) { newPage(); page.drawText(safe(`Pages ${cap + 1}–${N} are not drawn here (report limit). They are included in the tables and in the attached files.`), { x: M, y: y - 12, size: 10, font, color: DIM }); y -= 24; }
  } finally { jsA.destroy(); jsB.destroy(); }

  // ---- tables
  const table = (title, cols, rows, fresh) => {
    y -= 10; if (fresh) newPage(); heading(title);
    const total = cols.reduce((a, c) => a + c.w, 0), TW = W - 2 * M, ws = cols.map((c) => (c.w / total) * TW);
    const head = () => { need(30); page.drawRectangle({ x: M, y: y - 18, width: TW, height: 18, color: rgb(0.2, 0.25, 0.4) }); let x = M; cols.forEach((c, i) => { page.drawText(c.t, { x: x + 5, y: y - 12.5, size: 8, font: bold, color: rgb(1, 1, 1) }); x += ws[i]; }); y -= 18; };
    head();
    rows.forEach((row, ri) => {
      const cells = row.cells.map((t, i) => wrap(t, font, 8.2, ws[i] - 10)), h = Math.max(...cells.map((c) => c.length)) * 10.5 + 6;
      if (need(h)) head();
      page.drawRectangle({ x: M, y: y - h, width: bw, height: h, color: row.bg || (ri % 2 ? rgb(0.975, 0.98, 0.99) : rgb(1, 1, 1)) });
      let x = M; cells.forEach((c, i) => { c.forEach((ln, k2) => page.drawText(ln, { x: x + 5, y: y - 9 - k2 * 10.5, size: 8.2, font, color: row.cc && row.cc[i] ? row.cc[i] : INK })); x += ws[i]; });
      page.drawLine({ start: { x: M, y: y - h }, end: { x: M + bw, y: y - h }, thickness: 0.4, color: LINE }); y -= h;
    });
  };
  table('Summary: what is the same and what is different', [{ t: 'Measure', w: 5 }, { t: 'Old version', w: 2 }, { t: 'New version', w: 2 }], [
    { cells: ['Pages', String(nA), String(nB)] }, { cells: ['Words', String(res.wordsA), String(res.wordsB)] },
    { cells: ['Same words (green)', String(res.same), String(res.same)], bg: gBG, cc: [cG, cG, cG] },
    { cells: ['Different words (red): only in old / only in new', String(res.removed), String(res.added)], bg: rBG, cc: [cR, cR, cR] },
    { cells: ['Places that differ', String(res.hunks.length), String(res.hunks.length)], bg: rBG, cc: [cR, cR, cR] },
    { cells: ['Text match', res.sim + '%', res.sim + '%'], bg: rgb(0.94, 0.95, 0.98) },
  ], true);
  const N = Math.max(nA, nB), pr = [];
  for (let p = 1; p <= N; p++) { const a = res.perA[p - 1], b = res.perB[p - 1]; const d = (a ? a.diff : 0) + (b ? b.diff : 0); pr.push({ cells: [String(p), a ? String(a.same) : '—', a ? String(a.diff) : '—', b ? String(b.same) : '—', b ? String(b.diff) : '—', !a ? 'Only in new' : !b ? 'Only in old' : d ? 'Different' : 'Identical'], cc: [null, cG, cR, cG, cR, !a || !b || d ? cR : cG] }); }
  table('Page by page (number of words)', [{ t: 'Page', w: 1 }, { t: 'Old: same', w: 2 }, { t: 'Old: different', w: 2 }, { t: 'New: same', w: 2 }, { t: 'New: different', w: 2 }, { t: 'Result', w: 3 }], pr);
  if (res.blocks.length) table('What is the same: largest matching passages', [{ t: '#', w: 0.7 }, { t: 'Words', w: 1 }, { t: 'Old p.', w: 1 }, { t: 'New p.', w: 1 }, { t: 'Text', w: 13 }],
    res.blocks.slice(0, 12).map((b, i) => ({ cells: [String(i + 1), String(b.len), String(b.pa), String(b.pb), b.text.length > 260 ? b.text.slice(0, 257) + '…' : b.text], bg: i % 2 ? gBG : rgb(0.95, 0.985, 0.96), cc: [null, cG, null, null, null] })));
  if (res.hunks.length) {
    const cap = 400, shown = res.hunks.slice(0, cap);
    table('What is different: every change', [{ t: '#', w: 0.8 }, { t: 'Type', w: 1.5 }, { t: 'Old p.', w: 1 }, { t: 'New p.', w: 1 }, { t: 'Old text', w: 7 }, { t: 'New text', w: 7 }],
      shown.map((h, i) => ({ cells: [String(i + 1), h.type, h.pa || '—', h.pb || '—', h.old ? (h.old.length > 300 ? h.old.slice(0, 297) + '…' : h.old) : '—', h.nu ? (h.nu.length > 300 ? h.nu.slice(0, 297) + '…' : h.nu) : '—'].map(String), cc: [null, cR, null, null, null, null] })));
    if (res.hunks.length > cap) { y -= 6; need(16); page.drawText(safe(`…and ${res.hunks.length - cap} more changes. Open the highlighted copies to see all of them.`), { x: M, y: y - 10, size: 9, font, color: DIM }); }
  }
  const all = doc.getPages();
  all.forEach((p, i) => { const t = `Page ${i + 1} of ${all.length}`; p.drawText(t, { x: W - M - font.widthOfTextAtSize(t, 8), y: 16, size: 8, font, color: DIM }); });
  try {
    await doc.attach(bytesA, 'OLD - ' + nameA, { mimeType: 'application/pdf', description: 'Original old version' });
    await doc.attach(bytesB, 'NEW - ' + nameB, { mimeType: 'application/pdf', description: 'Original new version' });
  } catch (e) { console.warn('attach', e); }
  doc.setTitle(`Comparison: ${nameA} vs ${nameB}`);
  return doc.save({ useObjectStreams: true });
}
