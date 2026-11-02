// Document utilities: PDF → Excel, compare, headers / footers / Bates, hidden-data cleaning, flattening, annotation listing.
import { geomOf, hexToRgb } from './pdfops.js';

const { StandardFonts, degrees, PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFString, PDFHexString, PDFNumber, concatTransformationMatrix, drawObject, pushGraphicsState, popGraphicsState } = PDFLib;

// ===================================================================================== text rows
/** Rows of {x, w, str} cells for one page, top to bottom (PDF units). */
export async function pageRows(page) {
  const tc = await page.getTextContent();
  const its = tc.items.filter((i) => i.str && i.str.trim()).map((i) => ({ str: i.str, x: i.transform[4], y: i.transform[5], w: i.width || 0, size: Math.abs(i.transform[3]) || 10 }));
  its.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const it of its) {
    const r = rows[rows.length - 1];
    if (r && Math.abs(r.y - it.y) < Math.max(2, r.size * 0.5)) { r.items.push(it); r.size = Math.max(r.size, it.size); } else rows.push({ y: it.y, size: it.size, items: [it] });
  }
  for (const r of rows) {
    r.items.sort((a, b) => a.x - b.x);
    const cells = [];
    for (const it of r.items) {
      const c = cells[cells.length - 1];
      if (c && it.x - (c.x + c.w) < r.size * 0.9) { const gap = it.x - (c.x + c.w); c.str += (gap > r.size * 0.12 ? ' ' : '') + it.str; c.w = it.x + it.w - c.x; }
      else cells.push({ x: it.x, w: it.w, str: it.str });
    }
    cells.forEach((c) => { c.str = c.str.trim(); });
    r.cells = cells;
  }
  return rows;
}

export async function pageLines(pdf, onProgress = () => {}) {
  const out = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const rows = await pageRows(await pdf.getPage(n));
    out.push(rows.map((r) => r.cells.map((c) => c.str).join(' ').replace(/\s+/g, ' ').trim()).filter(Boolean));
    onProgress(n / pdf.numPages);
  }
  return out;
}

// ===================================================================================== PDF → Excel
const colName = (i) => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
const xesc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

/** Lays text out in a grid per page: cells that line up vertically become columns. Returns [{name, grid}]. */
export async function pdfToGrids(pdf, onProgress = () => {}) {
  const sheets = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const rows = await pageRows(await pdf.getPage(n));
    onProgress((n - 1) / pdf.numPages, `Page ${n}`);
    if (!rows.length) continue;
    const multi = rows.filter((r) => r.cells.length > 1);
    const tol = Math.max(6, (multi[0] || rows[0]).size * 1.1);
    const starts = [].concat(...multi.map((r) => r.cells.map((c) => c.x))).sort((a, b) => a - b);
    const cols = [];
    for (const x of starts) { const l = cols[cols.length - 1]; if (l && x - l.max < tol) { l.max = x; l.sum += x; l.n++; } else cols.push({ min: x, max: x, sum: x, n: 1 }); }
    const anchors = cols.filter((c) => c.n >= Math.max(2, Math.min(3, multi.length * 0.3))).map((c) => c.sum / c.n);
    if (!anchors.length) anchors.push(rows[0].cells[0].x);
    const grid = rows.map((r) => {
      const line = [];
      if (r.cells.length === 1 && multi.length) { line[0] = r.cells[0].str; return line; }
      for (const c of r.cells) {
        let k = 0; for (let i = 0; i < anchors.length; i++) if (anchors[i] <= c.x + tol * 0.6) k = i;
        while (line[k] !== undefined && line[k] !== '') k++;
        line[k] = c.str;
      }
      return line;
    });
    sheets.push({ name: 'Page ' + n, grid });
  }
  return sheets;
}

export async function gridsToXlsx(sheets) {
  const zip = new JSZip();
  const list = sheets.length ? sheets : [{ name: 'Sheet1', grid: [['']] }];
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`);
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${list.map((s, i) => `<sheet name="${xesc(s.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  zip.file('xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>');
  list.forEach((s, i) => {
    const w = [];
    s.grid.forEach((r) => r.forEach((v, c) => { if (v) w[c] = Math.max(w[c] || 8, Math.min(60, String(v).length + 2)); }));
    const rowsXml = s.grid.map((r, ri) => {
      const cells = [];
      for (let c = 0; c < r.length; c++) {
        const v = r[c]; if (v === undefined || v === '') continue;
        const ref = colName(c) + (ri + 1), plain = String(v).replace(/[,\s]/g, '');
        if (/^-?\d{1,15}(\.\d+)?$/.test(plain) && !/^0\d/.test(plain) && /^-?[\d,]+(\.\d+)?$/.test(String(v).trim())) cells.push(`<c r="${ref}"><v>${plain}</v></c>`);
        else cells.push(`<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xesc(v)}</t></is></c>`);
      }
      return `<row r="${ri + 1}">${cells.join('')}</row>`;
    }).join('');
    zip.file(`xl/worksheets/sheet${i + 1}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${w.map((x, c) => (x ? `<col min="${c + 1}" max="${c + 1}" width="${x}" customWidth="1"/>` : '')).join('')}</cols><sheetData>${rowsXml}</sheetData></worksheet>`);
  });
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

// ===================================================================================== compare
/** Line diff of two documents. Returns {ops:[{t:'=' | '+' | '-', text, page}], added, removed, pagesChanged:Set}. */
export function diffLines(a, b) {
  const A = [], B = [];
  a.forEach((pg, i) => pg.forEach((l) => A.push({ text: l, page: i + 1 })));
  b.forEach((pg, i) => pg.forEach((l) => B.push({ text: l, page: i + 1 })));
  const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  let s = 0; while (s < A.length && s < B.length && norm(A[s].text) === norm(B[s].text)) s++;
  let ea = A.length, eb = B.length; while (ea > s && eb > s && norm(A[ea - 1].text) === norm(B[eb - 1].text)) { ea--; eb--; }
  const ops = []; for (let i = 0; i < s; i++) ops.push({ t: '=', text: A[i].text, pa: A[i].page, pb: B[i].page });
  const n = ea - s, m = eb - s;
  const mid = [];
  if (n * m > 16e6) { A.slice(s, ea).forEach((x) => mid.push({ t: '-', text: x.text, pa: x.page })); B.slice(s, eb).forEach((x) => mid.push({ t: '+', text: x.text, pb: x.page })); }
  else {
    const W = m + 1, L = new Uint16Array((n + 1) * W);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * W + j] = norm(A[s + i].text) === norm(B[s + j].text) ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (norm(A[s + i].text) === norm(B[s + j].text)) { mid.push({ t: '=', text: A[s + i].text, pa: A[s + i].page, pb: B[s + j].page }); i++; j++; }
      else if (L[(i + 1) * W + j] >= L[i * W + j + 1]) { mid.push({ t: '-', text: A[s + i].text, pa: A[s + i].page }); i++; }
      else { mid.push({ t: '+', text: B[s + j].text, pb: B[s + j].page }); j++; }
    }
    while (i < n) { mid.push({ t: '-', text: A[s + i].text, pa: A[s + i].page }); i++; }
    while (j < m) { mid.push({ t: '+', text: B[s + j].text, pb: B[s + j].page }); j++; }
  }
  ops.push(...mid);
  for (let i = ea; i < A.length; i++) ops.push({ t: '=', text: A[i].text, pa: A[i].page, pb: B[eb + i - ea].page });
  const changed = ops.filter((o) => o.t !== '=');
  return { ops, added: changed.filter((o) => o.t === '+').length, removed: changed.filter((o) => o.t === '-').length,
    pagesA: new Set(changed.filter((o) => o.t === '-').map((o) => o.pa)), pagesB: new Set(changed.filter((o) => o.t === '+').map((o) => o.pb)) };
}

export function diffReport(d, nameA, nameB) {
  const out = [`Comparison of "${nameA}" (old) and "${nameB}" (new)`, `${d.removed} line(s) removed, ${d.added} line(s) added`, ''];
  let ctx = 0;
  d.ops.forEach((o, i) => {
    if (o.t === '=') { const near = d.ops.slice(Math.max(0, i - 1), i + 2).some((x) => x.t !== '='); if (near && ctx < 4000) out.push('    ' + o.text); return; }
    out.push((o.t === '-' ? '−  [old p.' + o.pa + '] ' : '+  [new p.' + o.pb + '] ') + o.text);
  });
  return out.join('\n');
}

// ===================================================================================== header / footer / Bates
export async function addHeaderFooter(pdfDoc, jsDoc, o) {
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const n = pdfDoc.getPageCount();
  const today = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  const safe = (t) => Array.from(t).filter((ch) => font.getCharacterSet().includes(ch.codePointAt(0))).join('');
  const fill = (tpl, i) => safe(tpl
    .replace(/\{n\}/g, String(o.start + i)).replace(/\{total\}/g, String(n + o.start - 1)).replace(/\{date\}/g, today).replace(/\{name\}/g, o.name || '')
    .replace(/\{bates\}/g, o.bates ? o.bates.prefix + String(o.bates.start + i).padStart(o.bates.digits, '0') + (o.bates.suffix || '') : ''));
  const slots = [['top', 'left', o.hl], ['top', 'center', o.hc], ['top', 'right', o.hr], ['bottom', 'left', o.fl], ['bottom', 'center', o.fc], ['bottom', 'right', o.fr]];
  for (let i = 0; i < n; i++) {
    const page = pdfDoc.getPage(i);
    const vp = (await jsDoc.getPage(i + 1)).getViewport({ scale: 1 });
    const { U, ang } = geomOf(vp);
    for (const [v, hz, tpl] of slots) {
      if (!tpl) continue;
      const txt = fill(tpl, i); if (!txt) continue;
      const w = font.widthOfTextAtSize(txt, o.size), m = o.margin;
      const vx = hz === 'left' ? m : hz === 'right' ? vp.width - m - w : (vp.width - w) / 2;
      const vy = v === 'top' ? m + o.size : vp.height - m;
      const p = U(vx, vy);
      page.drawText(txt, { x: p[0], y: p[1], size: o.size, font, color: hexToRgb(o.color), rotate: degrees(ang) });
    }
  }
}

// ===================================================================================== hidden data
const nameOf = (lib, key) => { try { const i = lib.context.lookup(lib.context.trailerInfo.Info); const v = i && i.lookup(PDFName.of(key)); return v ? (v.decodeText ? v.decodeText() : String(v)) : ''; } catch (e) { return ''; } };

/** Looks at what a file would reveal. Returns a list of {label, value}. */
export function inspectHidden(lib) {
  const found = [];
  for (const [k, l] of [['Author', 'Author'], ['Creator', 'Created with'], ['Producer', 'Produced by'], ['Title', 'Title'], ['Subject', 'Subject'], ['Keywords', 'Keywords'], ['CreationDate', 'Created on'], ['ModDate', 'Last changed']]) {
    const v = nameOf(lib, k); if (v) found.push({ label: l, value: v.replace(/^D:(\d{4})(\d\d)(\d\d).*/, '$1-$2-$3') });
  }
  const cat = lib.catalog;
  if (cat.get(PDFName.of('Metadata'))) found.push({ label: 'XMP metadata', value: 'embedded' });
  const names = cat.lookupMaybe(PDFName.of('Names'), PDFDict);
  if (names && names.get(PDFName.of('EmbeddedFiles'))) found.push({ label: 'Attached files', value: 'present' });
  if ((names && names.get(PDFName.of('JavaScript'))) || cat.get(PDFName.of('OpenAction'))) found.push({ label: 'Scripts / auto-actions', value: 'present' });
  let authors = new Set(), count = 0;
  for (const p of lib.getPages()) {
    const an = p.node.Annots(); if (!an) continue;
    for (let i = 0; i < an.size(); i++) { const a = an.lookupMaybe(i, PDFDict); if (!a) continue; count++; const t = a.lookupMaybe(PDFName.of('T'), PDFString, PDFHexString); if (t) authors.add(t.decodeText()); }
  }
  if (authors.size) found.push({ label: 'Comment authors', value: Array.from(authors).join(', ') });
  if (count) found.push({ label: 'Comments / annotations', value: String(count) });
  return found;
}

export function cleanHidden(lib, { annotations = false } = {}) {
  lib.setTitle(''); lib.setAuthor(''); lib.setSubject(''); lib.setKeywords([]); lib.setCreator(''); lib.setProducer('');
  try { const info = lib.context.lookup(lib.context.trailerInfo.Info); if (info) for (const k of ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate', 'Trapped']) info.delete(PDFName.of(k)); } catch (e) { /* ignore */ }
  const cat = lib.catalog;
  for (const k of ['Metadata', 'PieceInfo', 'OpenAction', 'AA', 'Threads', 'StructTreeRoot', 'MarkInfo']) { if (cat.get(PDFName.of(k))) cat.delete(PDFName.of(k)); }
  const names = cat.lookupMaybe(PDFName.of('Names'), PDFDict);
  if (names) { names.delete(PDFName.of('JavaScript')); names.delete(PDFName.of('EmbeddedFiles')); }
  for (const p of lib.getPages()) {
    p.node.delete(PDFName.of('PieceInfo')); p.node.delete(PDFName.of('Metadata'));
    const an = p.node.Annots(); if (!an) continue;
    if (annotations) { p.node.delete(PDFName.of('Annots')); continue; }
    for (let i = 0; i < an.size(); i++) { const a = an.lookupMaybe(i, PDFDict); if (!a) continue; a.delete(PDFName.of('T')); a.delete(PDFName.of('M')); a.delete(PDFName.of('CreationDate')); a.delete(PDFName.of('NM')); }
  }
  try { lib.setCreationDate(new Date()); lib.setModificationDate(new Date()); } catch (e) { /* ignore */ }
}

// ===================================================================================== flatten
const num = (arr, i) => { const v = arr.lookup(i); return v && v.asNumber ? v.asNumber() : 0; };
/** Prints form fields and visible comments (highlights, notes, stamps, ink…) permanently into the page. Returns how many were merged. */
export function flattenAll(lib) {
  let merged = 0;
  try { const f = lib.getForm(); if (f.getFields().length) { f.flatten(); merged += 1; } } catch (e) { console.warn('form flatten', e); }
  const ctx = lib.context;
  let k = 0;
  for (const page of lib.getPages()) {
    const an = page.node.Annots(); if (!an) continue;
    const keep = [];
    for (let i = 0; i < an.size(); i++) {
      const ref = an.get(i), a = an.lookupMaybe(i, PDFDict);
      if (!a) continue;
      const st = a.lookup(PDFName.of('Subtype')); const sub = st ? st.toString() : '';
      if (sub === '/Link' || sub === '/Popup') { keep.push(ref); continue; }
      const fl = a.lookup(PDFName.of('F')); const flags = fl && fl.asNumber ? fl.asNumber() : 0;
      if (flags & 2 || flags & 32) { continue; }
      const ap = a.lookupMaybe(PDFName.of('AP'), PDFDict);
      const nRef = ap && ap.get(PDFName.of('N'));
      const nObj = nRef && (nRef instanceof PDFRef ? ctx.lookup(nRef) : nRef);
      const rect = a.lookupMaybe(PDFName.of('Rect'), PDFArray);
      if (!(nObj instanceof PDFStream) || !rect) { keep.push(ref); continue; }
      const r = [num(rect, 0), num(rect, 1), num(rect, 2), num(rect, 3)], rx = Math.min(r[0], r[2]), ry = Math.min(r[1], r[3]), rw = Math.abs(r[2] - r[0]), rh = Math.abs(r[3] - r[1]);
      const bb = nObj.dict.lookupMaybe(PDFName.of('BBox'), PDFArray);
      const b = bb ? [num(bb, 0), num(bb, 1), num(bb, 2), num(bb, 3)] : [0, 0, rw, rh];
      const bw = Math.abs(b[2] - b[0]) || 1, bh = Math.abs(b[3] - b[1]) || 1, bx = Math.min(b[0], b[2]), by = Math.min(b[1], b[3]);
      const sx = rw / bw, sy = rh / bh;
      const xo = nRef instanceof PDFRef ? nRef : ctx.register(nObj);
      const key = page.node.newXObject('FolioFlat' + (k++), xo);
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(sx, 0, 0, sy, rx - bx * sx, ry - by * sy), drawObject(key), popGraphicsState());
      merged++;
    }
    if (keep.length) page.node.set(PDFName.of('Annots'), ctx.obj(keep)); else page.node.delete(PDFName.of('Annots'));
  }
  return merged;
}

// ===================================================================================== annotations list
const dec = (v) => (v && v.decodeText ? v.decodeText() : '');
/** Highlights, notes, underlines, free text… from a saved file. Returns [{page, kind, note, text, author}] */
export async function listAnnotations(lib, jsDoc) {
  const out = [];
  const pages = lib.getPages();
  for (let pi = 0; pi < pages.length; pi++) {
    const an = pages[pi].node.Annots(); if (!an) continue;
    let items = null;
    for (let i = 0; i < an.size(); i++) {
      const a = an.lookupMaybe(i, PDFDict); if (!a) continue;
      const sub = (a.lookup(PDFName.of('Subtype')) || '').toString().replace('/', '');
      if (!['Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Text', 'FreeText', 'Stamp', 'Ink', 'Square', 'Circle', 'Line'].includes(sub)) continue;
      const note = dec(a.lookupMaybe(PDFName.of('Contents'), PDFString, PDFHexString)), author = dec(a.lookupMaybe(PDFName.of('T'), PDFString, PDFHexString));
      let text = '';
      if (['Highlight', 'Underline', 'StrikeOut', 'Squiggly'].includes(sub) && jsDoc) {
        const rect = a.lookupMaybe(PDFName.of('Rect'), PDFArray);
        if (rect) {
          if (!items) items = (await (await jsDoc.getPage(pi + 1)).getTextContent()).items;
          const x0 = Math.min(num(rect, 0), num(rect, 2)), x1 = Math.max(num(rect, 0), num(rect, 2)), y0 = Math.min(num(rect, 1), num(rect, 3)), y1 = Math.max(num(rect, 1), num(rect, 3));
          text = items.filter((t) => { const cx = t.transform[4] + (t.width || 0) / 2, cy = t.transform[5] + Math.abs(t.transform[3]) * 0.3; return cx >= x0 - 1 && cx <= x1 + 1 && cy >= y0 - 2 && cy <= y1 + 2; })
            .sort((p, q) => q.transform[5] - p.transform[5] || p.transform[4] - q.transform[4]).map((t) => t.str).join(' ').replace(/\s+/g, ' ').trim();
        }
      }
      if (!note && !text && !['Stamp', 'Ink', 'Square', 'Circle', 'Line'].includes(sub)) continue;
      out.push({ page: pi + 1, kind: sub, note, text, author });
    }
  }
  return out;
}
void PDFNumber;

// ===================================================================================== compare report (PDF)
/** Side-by-side rows from a diff: same lines (green) and changed lines (red, old vs new paired). */
export function compareRows(d) {
  const rows = []; let rem = [], add = [];
  const toks = (t) => new Set(t.toLowerCase().split(/\W+/).filter(Boolean));
  const sim = (a, b) => { const A = toks(a), B = toks(b); let c = 0; A.forEach((x) => { if (B.has(x)) c++; }); return A.size + B.size - c ? c / (A.size + B.size - c) : 0; };
  const flush = () => {
    let j = 0;
    for (const r of rem) {
      let best = -1, bs = 0.34;
      for (let k = j; k < add.length; k++) { const v = sim(r.text, add[k].text); if (v >= bs) { bs = v; best = k; } }
      if (best >= 0) {
        for (; j < best; j++) rows.push({ kind: 'diff', l: null, r: { text: add[j].text, page: add[j].pb } });
        rows.push({ kind: 'diff', l: { text: r.text, page: r.pa }, r: { text: add[best].text, page: add[best].pb } }); j = best + 1;
      } else rows.push({ kind: 'diff', l: { text: r.text, page: r.pa }, r: null });
    }
    for (; j < add.length; j++) rows.push({ kind: 'diff', l: null, r: { text: add[j].text, page: add[j].pb } });
    rem = []; add = [];
  };
  for (const o of d.ops) {
    if (o.t === '-') rem.push(o); else if (o.t === '+') add.push(o);
    else { flush(); rows.push({ kind: 'same', l: { text: o.text, page: o.pa }, r: { text: o.text, page: o.pb } }); }
  }
  flush();
  return rows;
}

export function compareStats(d, nA, nB) {
  const rows = compareRows(d);
  const same = rows.filter((r) => r.kind === 'same').length;
  const changed = rows.filter((r) => r.kind === 'diff' && r.l && r.r).length;
  const removed = rows.filter((r) => r.kind === 'diff' && r.l && !r.r).length;
  const added = rows.filter((r) => r.kind === 'diff' && !r.l && r.r).length;
  const linesA = same + changed + removed, linesB = same + changed + added;
  const pages = [];
  const N = Math.max(nA, nB);
  for (let p = 1; p <= N; p++) pages.push({ p, oldSame: 0, oldChg: 0, newSame: 0, newChg: 0 });
  rows.forEach((r) => {
    if (r.l) { const x = pages[r.l.page - 1]; if (x) { if (r.kind === 'same') x.oldSame++; else x.oldChg++; } }
    if (r.r) { const x = pages[r.r.page - 1]; if (x) { if (r.kind === 'same') x.newSame++; else x.newChg++; } }
  });
  const sim = linesA + linesB ? Math.round((2 * same / (linesA + linesB)) * 1000) / 10 : 100;
  return { rows, same, changed, removed, added, linesA, linesB, pages, sim, nA, nB };
}

/** A4 landscape report: both documents side by side, green bar = same, red bar = different; summary tables at the end. */
export async function buildCompareReport(d, { nameA, nameB, nA, nB }) {
  const st = compareStats(d, nA, nB);
  const doc = await PDFLib.PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const { rgb } = PDFLib;
  const W = 841.89, H = 595.28, M = 34, GAP = 16, COLW = (W - 2 * M - GAP) / 2, FS = 8.6, LEAD = 11;
  const GREEN = rgb(0.12, 0.6, 0.27), RED = rgb(0.85, 0.19, 0.15), GREENBG = rgb(0.91, 0.97, 0.93), REDBG = rgb(1, 0.92, 0.91), INK = rgb(0.1, 0.1, 0.13), DIM = rgb(0.4, 0.42, 0.48), LINE = rgb(0.8, 0.82, 0.86);
  const cs = new Set(font.getCharacterSet());
  const safe = (t) => Array.from(String(t).normalize('NFKC')).map((c) => (cs.has(c.codePointAt(0)) ? c : '?')).join('');
  const wrap = (t, f, size, w) => {
    const out = []; let cur = '';
    for (const word of safe(t).split(/\s+/).filter(Boolean)) {
      let wd = word;
      while (f.widthOfTextAtSize(wd, size) > w) { let k = wd.length; while (k > 1 && f.widthOfTextAtSize(wd.slice(0, k), size) > w) k--; if (cur) { out.push(cur); cur = ''; } out.push(wd.slice(0, k)); wd = wd.slice(k); }
      const test = cur ? cur + ' ' + wd : wd;
      if (f.widthOfTextAtSize(test, size) > w && cur) { out.push(cur); cur = wd; } else cur = test;
    }
    if (cur) out.push(cur);
    return out.length ? out : [''];
  };
  let page = null, y = 0, section = '';
  const newPage = () => {
    page = doc.addPage([W, H]); y = H - M;
    page.drawText(safe('Comparison report'), { x: M, y: H - 22, size: 8, font: bold, color: DIM });
    page.drawText(safe(`${nameA}  vs  ${nameB}`).slice(0, 110), { x: M + 90, y: H - 22, size: 8, font, color: DIM });
    page.drawLine({ start: { x: M, y: H - 27 }, end: { x: W - M, y: H - 27 }, thickness: 0.5, color: LINE });
    y = H - 42;
  };
  const need = (h) => { if (!page || y - h < M + 14) { newPage(); return true; } return false; };
  const heading = (t, size = 14, gap = 8) => { need(size + gap + 30); page.drawText(safe(t), { x: M, y: y - size, size, font: bold, color: INK }); y -= size + gap; };

  // ---- title + overview
  newPage();
  page.drawText('Comparison report', { x: M, y: y - 22, size: 24, font: bold, color: INK }); y -= 34;
  page.drawText(safe(`Generated ${new Date().toLocaleString()}`), { x: M, y: y - 9, size: 9, font, color: DIM }); y -= 22;
  const box = (x, label, name, pages, lines) => { page.drawRectangle({ x, y: y - 58, width: COLW, height: 58, color: rgb(0.96, 0.97, 0.99), borderColor: LINE, borderWidth: 0.6 }); page.drawText(label, { x: x + 10, y: y - 16, size: 8, font: bold, color: DIM }); page.drawText(safe(name).slice(0, 70), { x: x + 10, y: y - 31, size: 11, font: bold, color: INK }); page.drawText(`${pages} page${pages === 1 ? '' : 's'}  ·  ${lines} lines of text`, { x: x + 10, y: y - 47, size: 9, font, color: DIM }); };
  box(M, 'OLD VERSION', nameA, nA, st.linesA); box(M + COLW + GAP, 'NEW VERSION', nameB, nB, st.linesB); y -= 76;
  const verdict = st.removed + st.added + st.changed === 0 ? 'The two documents contain the same text.' : `${st.changed + st.removed + st.added} difference${st.changed + st.removed + st.added === 1 ? '' : 's'} found — ${st.sim}% of the text matches.`;
  page.drawText(safe(verdict), { x: M, y: y - 12, size: 13, font: bold, color: st.removed + st.added + st.changed ? RED : GREEN }); y -= 28;
  // legend
  page.drawRectangle({ x: M, y: y - 9, width: 5, height: 11, color: GREEN }); page.drawText('Same text in both documents', { x: M + 12, y: y - 7, size: 9, font, color: INK });
  page.drawRectangle({ x: M + 190, y: y - 9, width: 5, height: 11, color: RED }); page.drawText('Different: changed, removed or added', { x: M + 202, y: y - 7, size: 9, font, color: INK }); y -= 26;

  // ---- side by side detail
  heading('Both documents, line by line');
  const colHead = () => { need(24); page.drawRectangle({ x: M, y: y - 16, width: COLW, height: 16, color: rgb(0.93, 0.94, 0.97) }); page.drawRectangle({ x: M + COLW + GAP, y: y - 16, width: COLW, height: 16, color: rgb(0.93, 0.94, 0.97) });
    page.drawText(safe('OLD  ' + nameA).slice(0, 80), { x: M + 8, y: y - 11.5, size: 8, font: bold, color: INK }); page.drawText(safe('NEW  ' + nameB).slice(0, 80), { x: M + COLW + GAP + 8, y: y - 11.5, size: 8, font: bold, color: INK }); y -= 20; };
  colHead();
  for (const r of st.rows) {
    const tw = COLW - 22;
    const L = r.l ? wrap(r.l.text, font, FS, tw) : [], R = r.r ? wrap(r.r.text, font, FS, tw) : [];
    const h = Math.max(L.length, R.length, 1) * LEAD + 5;
    if (need(h + 2)) colHead();
    const color = r.kind === 'same' ? GREEN : RED, bg = r.kind === 'same' ? GREENBG : REDBG;
    for (const [x, side, lines] of [[M, r.l, L], [M + COLW + GAP, r.r, R]]) {
      if (!side) { page.drawRectangle({ x, y: y - h + 1, width: COLW, height: h - 1, color: rgb(0.97, 0.97, 0.98) }); continue; }
      page.drawRectangle({ x, y: y - h + 1, width: COLW, height: h - 1, color: bg });
      page.drawRectangle({ x, y: y - h + 1, width: 4, height: h - 1, color });
      lines.forEach((ln, i) => page.drawText(ln, { x: x + 10, y: y - 9 - i * LEAD, size: FS, font, color: INK }));
      const tag = 'p.' + side.page; page.drawText(tag, { x: x + COLW - 4 - font.widthOfTextAtSize(tag, 6.5), y: y - 8, size: 6.5, font, color: DIM });
    }
    y -= h + 1.5;
  }

  // ---- tables
  const table = (title, cols, rows, opts = {}) => {
    y -= 10; if (opts.fresh) newPage(); heading(title);
    const widths = cols.map((c) => c.w), total = widths.reduce((a, b) => a + b, 0), TW = W - 2 * M, ws = widths.map((w) => (w / total) * TW);
    const head = () => { need(26); page.drawRectangle({ x: M, y: y - 18, width: TW, height: 18, color: rgb(0.2, 0.25, 0.4) }); let x = M; cols.forEach((c, i) => { page.drawText(c.t, { x: x + 5, y: y - 12.5, size: 8, font: bold, color: rgb(1, 1, 1) }); x += ws[i]; }); y -= 18; };
    head();
    rows.forEach((row, ri) => {
      const cells = row.cells.map((t, i) => wrap(t, cols[i].b ? bold : font, 8.2, ws[i] - 10));
      const h = Math.max(...cells.map((c) => c.length)) * 10.5 + 6;
      if (need(h)) head();
      page.drawRectangle({ x: M, y: y - h, width: TW, height: h, color: row.bg || (ri % 2 ? rgb(0.975, 0.98, 0.99) : rgb(1, 1, 1)) });
      let x = M;
      cells.forEach((c, i) => { c.forEach((ln, k) => page.drawText(ln, { x: x + 5, y: y - 9 - k * 10.5, size: 8.2, font: cols[i].b ? bold : font, color: row.cc && row.cc[i] ? row.cc[i] : INK })); x += ws[i]; });
      page.drawLine({ start: { x: M, y: y - h }, end: { x: M + TW, y: y - h }, thickness: 0.4, color: LINE });
      y -= h;
    });
    page.drawLine({ start: { x: M, y }, end: { x: M + TW, y }, thickness: 0.4, color: LINE });
    void opts;
  };
  table('Summary: what is the same and what is different', [{ t: 'Measure', w: 5 }, { t: 'Old version', w: 2 }, { t: 'New version', w: 2 }], [
    { cells: ['Pages', String(nA), String(nB)] }, { cells: ['Lines of text', String(st.linesA), String(st.linesB)] },
    { cells: ['Same in both (green)', String(st.same), String(st.same)], bg: GREENBG, cc: [GREEN, GREEN, GREEN] },
    { cells: ['Changed (old line replaced by new line)', String(st.changed), String(st.changed)], bg: REDBG, cc: [RED, RED, RED] },
    { cells: ['Only in this version: removed from old / added in new', String(st.removed), String(st.added)], bg: REDBG, cc: [RED, RED, RED] },
    { cells: ['Text match', st.sim + '%', st.sim + '%'], bg: rgb(0.94, 0.95, 0.98) },
  ], { fresh: true });
  table('Page by page', [{ t: 'Page', w: 1 }, { t: 'Old: same', w: 2 }, { t: 'Old: different', w: 2 }, { t: 'New: same', w: 2 }, { t: 'New: different', w: 2 }, { t: 'Result', w: 3 }],
    st.pages.map((p) => { const diff = p.oldChg + p.newChg > 0 || p.p > nA || p.p > nB; return { cells: [String(p.p), p.p <= nA ? String(p.oldSame) : '—', p.p <= nA ? String(p.oldChg) : '—', p.p <= nB ? String(p.newSame) : '—', p.p <= nB ? String(p.newChg) : '—', p.p > nA ? 'Only in new' : p.p > nB ? 'Only in old' : diff ? 'Different' : 'Identical'], cc: [null, null, null, null, null, diff ? RED : GREEN] }; }));
  const diffs = st.rows.filter((r) => r.kind === 'diff');
  if (diffs.length) table('List of differences', [{ t: '#', w: 0.8 }, { t: 'Type', w: 1.6 }, { t: 'Old p.', w: 1 }, { t: 'New p.', w: 1 }, { t: 'Old text', w: 7 }, { t: 'New text', w: 7 }],
    diffs.map((r, i) => ({ cells: [String(i + 1), r.l && r.r ? 'Changed' : r.l ? 'Removed' : 'Added', r.l ? String(r.l.page) : '—', r.r ? String(r.r.page) : '—', r.l ? r.l.text : '—', r.r ? r.r.text : '—'], cc: [null, RED, null, null, null, null] })));

  const pages = doc.getPages();
  pages.forEach((p, i) => { const t = `Page ${i + 1} of ${pages.length}`; p.drawText(t, { x: W - M - font.widthOfTextAtSize(t, 8), y: 16, size: 8, font, color: DIM }); });
  return doc.save({ useObjectStreams: true });
}
