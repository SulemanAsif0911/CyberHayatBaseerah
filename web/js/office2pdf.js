// Excel, PowerPoint and web pages -> PDF. Each is turned into an in-memory .docx and drawn by the Word engine.
import { docxToPdf } from './docx2pdf.js';

const NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const parse = (s) => new DOMParser().parseFromString(s, 'application/xml');
const kids = (el, name) => Array.from(el.children).filter((c) => c.localName === name);
const kid = (el, name) => (el ? kids(el, name)[0] || null : null);
const all = (el, name) => Array.from(el.getElementsByTagNameNS('*', name));

// ---- docx building blocks ------------------------------------------------------------------------
const run = (t, o = {}) => `<w:r><w:rPr>${o.font ? `<w:rFonts w:ascii="${o.font}" w:hAnsi="${o.font}" w:cs="${o.font}"/>` : ''}${o.b ? '<w:b/>' : ''}${o.i ? '<w:i/>' : ''}${o.u ? '<w:u w:val="single"/>' : ''}${o.color ? `<w:color w:val="${o.color}"/>` : ''}${o.sz ? `<w:sz w:val="${Math.round(o.sz * 2)}"/>` : ''}${/[֐-ࣿ]/.test(t) ? '<w:rtl/>' : ''}</w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;
const br = '<w:r><w:br/></w:r>';
const para = (runs, o = {}) => `<w:p><w:pPr>${o.pb ? '<w:pageBreakBefore/>' : ''}${o.keep ? '<w:keepNext/>' : ''}<w:spacing w:before="${Math.round((o.before || 0) * 20)}" w:after="${Math.round((o.after || 0) * 20)}"/>${o.left ? `<w:ind w:left="${Math.round(o.left * 20)}" w:hanging="${Math.round((o.hang || 0) * 20)}"/>` : ''}${o.jc ? `<w:jc w:val="${o.jc}"/>` : ''}${o.rtl ? '<w:bidi/>' : ''}</w:pPr>${runs}</w:p>`;
const cell = (inner, w, o = {}) => `<w:tc><w:tcPr><w:tcW w:w="${Math.round(w * 20)}" w:type="dxa"/>${o.span > 1 ? `<w:gridSpan w:val="${o.span}"/>` : ''}${o.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.fill}"/>` : ''}</w:tcPr>${inner || para('')}</w:tc>`;
const table = (rowsXml, cols) => `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`).join('')}</w:tblBorders><w:tblCellMar><w:left w:w="70" w:type="dxa"/><w:right w:w="70" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${cols.map((w) => `<w:gridCol w:w="${Math.round(w * 20)}"/>`).join('')}</w:tblGrid>${rowsXml}</w:tbl>`;
const row = (cells) => `<w:tr>${cells}</w:tr>`;

async function buildDocx(body, { landscape = false, media = [] } = {}) {
  const W = landscape ? 16838 : 11906, H = landscape ? 11906 : 16838;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${media.map((m, i) => `<Relationship Id="rIdM${i + 1}" Type="${NS_R}/image" Target="media/${m.name}"/>`).join('')}</Relationships>`);
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body}<w:sectPr><w:pgSz w:w="${W}" w:h="${H}"${landscape ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000" w:header="500" w:footer="500"/></w:sectPr></w:body></w:document>`);
  for (const m of media) zip.file('word/media/' + m.name, m.bytes);
  return zip.generateAsync({ type: 'uint8array' });
}
const pictureXml = (idx, cx, cy, name = 'Picture') => `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${idx}" name="${esc(name)}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${idx}" name="${esc(name)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdM${idx}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

// ===================================================================================== Excel
const colIndex = (ref) => { let n = 0; for (const ch of /^[A-Z]+/i.exec(ref)[0].toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
const DATE_BUILTIN = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function serialToText(v) {
  const ms = Math.round((v - 25569) * 86400000), d = new Date(ms);
  const date = `${String(d.getUTCDate()).padStart(2, '0')} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  return v % 1 ? `${date} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}` : date;
}
function numText(s) {
  const v = parseFloat(s);
  if (!isFinite(v)) return s;
  return String(parseFloat(v.toPrecision(12)));
}

export async function xlsxToGrid(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const text = async (p) => { const f = zip.file(p); return f ? f.async('string') : null; };
  const wb = await text('xl/workbook.xml');
  if (!wb) throw new Error('This is not a valid Excel (.xlsx) file.');
  const rels = new Map();
  const relsXml = await text('xl/_rels/workbook.xml.rels');
  if (relsXml) for (const r of all(parse(relsXml), 'Relationship')) rels.set(r.getAttribute('Id'), r.getAttribute('Target'));
  const shared = [];
  const ss = await text('xl/sharedStrings.xml');
  if (ss) for (const si of all(parse(ss), 'si')) shared.push(all(si, 't').filter((t) => !t.closest || t.parentNode.localName !== 'rPh').map((t) => t.textContent).join(''));
  const dateXf = new Set();
  const st = await text('xl/styles.xml');
  if (st) {
    const sx = parse(st), custom = new Map();
    for (const n of all(sx, 'numFmt')) custom.set(n.getAttribute('numFmtId'), n.getAttribute('formatCode') || '');
    const xfs = kid(all(sx, 'cellXfs')[0] || sx.documentElement, 'xf') ? kids(all(sx, 'cellXfs')[0], 'xf') : [];
    xfs.forEach((xf, i) => { const id = parseInt(xf.getAttribute('numFmtId'), 10); const code = custom.get(String(id)); if (DATE_BUILTIN.has(id) || (code && /[dmyh]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, '')) && !/^0|#/.test(code))) dateXf.add(i); });
  }
  const sheets = [];
  for (const s of all(parse(wb), 'sheet')) {
    const rid = s.getAttributeNS(NS_R, 'id') || s.getAttribute('r:id');
    let target = rels.get(rid); if (!target) continue;
    target = target.replace(/^\//, ''); const path = target.startsWith('xl/') ? target : 'xl/' + target;
    const x = await text(path); if (!x) continue;
    const grid = []; let maxC = 0;
    for (const r of all(parse(x), 'row')) {
      const ri = parseInt(r.getAttribute('r'), 10) - 1;
      const line = grid[ri] = grid[ri] || [];
      for (const c of kids(r, 'c')) {
        const ci = colIndex(c.getAttribute('r') || 'A1'), t = c.getAttribute('t'), vEl = kid(c, 'v');
        let val = '';
        if (t === 's') val = shared[parseInt(vEl ? vEl.textContent : '-1', 10)] || '';
        else if (t === 'inlineStr') val = all(c, 't').map((e) => e.textContent).join('');
        else if (t === 'b') val = vEl && vEl.textContent === '1' ? 'TRUE' : 'FALSE';
        else if (vEl) { val = vEl.textContent; if (t !== 'str' && t !== 'e') { val = dateXf.has(parseInt(c.getAttribute('s') || '0', 10)) && isFinite(+val) ? serialToText(+val) : numText(val); } }
        line[ci] = val; if (ci + 1 > maxC) maxC = ci + 1;
      }
    }
    const rows = []; for (let i = 0; i < grid.length; i++) rows.push(grid[i] || []);
    while (rows.length && !rows[rows.length - 1].some((v) => v)) rows.pop();
    sheets.push({ name: s.getAttribute('name') || 'Sheet', rows, cols: maxC });
  }
  return sheets;
}

export async function xlsxToPdf(bytes) {
  const sheets = (await xlsxToGrid(bytes)).filter((s) => s.rows.length);
  if (!sheets.length) throw new Error('This workbook is empty.');
  const maxCols = Math.max(...sheets.map((s) => Math.min(s.cols, 40)));
  const landscape = maxCols > 6;
  const pageW = (landscape ? 842 : 595) - 100;
  let body = '';
  sheets.forEach((s, si) => {
    const cols = Math.min(s.cols, 40);
    const len = new Array(cols).fill(3);
    for (const r of s.rows) for (let c = 0; c < cols; c++) len[c] = Math.max(len[c], Math.min(30, String(r[c] || '').length));
    const sum = len.reduce((a, b) => a + b, 0);
    const w = len.map((l) => Math.max(26, (l / sum) * pageW));
    const k = pageW / w.reduce((a, b) => a + b, 0), widths = w.map((x) => x * k);
    const sz = cols > 14 ? 6 : cols > 10 ? 7 : cols > 6 ? 8.5 : 10;
    body += para(run(s.name, { b: true, sz: 14 }), { pb: si > 0, after: 6, keep: true });
    const rowsXml = s.rows.map((r, ri) => row(Array.from({ length: cols }, (_, c) => {
      const v = r[c] == null ? '' : String(r[c]);
      const isNum = /^-?[\d,.]+%?$/.test(v) && v !== '';
      return cell(para(run(v, { sz, b: ri === 0 && s.rows.length > 1 }), { jc: isNum ? 'right' : undefined }), widths[c], { fill: ri === 0 && s.rows.length > 1 ? 'EEF1F8' : null });
    }).join(''))).join('');
    body += table(rowsXml, widths);
  });
  return docxToPdf(await buildDocx(body, { landscape }));
}

// ===================================================================================== PowerPoint
export async function pptxToPdf(bytes, onProgress = () => {}) {
  const zip = await JSZip.loadAsync(bytes);
  const slidePaths = Object.keys(zip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)).sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));
  if (!slidePaths.length) throw new Error('This is not a valid PowerPoint (.pptx) file.');
  const media = []; let body = '';
  for (let si = 0; si < slidePaths.length; si++) {
    onProgress(si / slidePaths.length, `Slide ${si + 1}`);
    const sx = parse(await zip.file(slidePaths[si]).async('string'));
    const relsF = zip.file(slidePaths[si].replace('slides/', 'slides/_rels/') + '.rels');
    const rels = new Map();
    if (relsF) for (const r of all(parse(await relsF.async('string')), 'Relationship')) rels.set(r.getAttribute('Id'), r.getAttribute('Target'));
    const tree = all(sx, 'spTree')[0];
    let first = true;
    const P = (xml, o = {}) => { body += para(xml, Object.assign(o, first && si > 0 ? { pb: true } : {})); first = false; };
    const textBody = (tx, isTitle) => {
      for (const p of kids(tx, 'p')) {
        const ppr = kid(p, 'pPr'), lvl = parseInt((ppr && ppr.getAttribute('lvl')) || '0', 10);
        const bullet = ppr && (kid(ppr, 'buChar') || kid(ppr, 'buAutoNum')) && !kid(ppr, 'buNone');
        const runs = [];
        for (const r of p.children) {
          if (r.localName === 'br') { runs.push(br); continue; }
          if (r.localName !== 'r' && r.localName !== 'fld') continue;
          const t = kid(r, 't'); if (!t) continue;
          const rp = kid(r, 'rPr'), sz = rp && rp.getAttribute('sz') ? parseInt(rp.getAttribute('sz'), 10) / 100 : null;
          const clr = rp && all(rp, 'srgbClr')[0];
          runs.push(run(t.textContent, { b: isTitle || (rp && rp.getAttribute('b') === '1'), i: rp && rp.getAttribute('i') === '1', sz: isTitle ? Math.max(22, sz || 0) : Math.min(24, sz || 14), color: clr ? clr.getAttribute('val') : null }));
        }
        if (!runs.length) { if (!kids(p, 'r').length) P(para('', {}).replace(/^<w:p>.*<\/w:p>$/, ''), {}); continue; }
        const ind = (bullet ? 18 : 0) + lvl * 18;
        P((bullet ? run('•  ', { sz: 14 }) : '') + runs.join(''), { after: isTitle ? 10 : 4, left: ind, hang: bullet ? 14 : 0, jc: ppr && ppr.getAttribute('algn') === 'ctr' ? 'center' : undefined });
      }
    };
    const walk = async (parent) => {
      for (const el of parent.children) {
        const ln = el.localName;
        if (ln === 'sp') {
          const ph = all(el, 'ph')[0], type = ph ? ph.getAttribute('type') : '';
          if (type === 'sldNum' || type === 'dt' || type === 'ftr') continue;
          const tx = kid(el, 'txBody'); if (tx) textBody(tx, type === 'title' || type === 'ctrTitle');
        } else if (ln === 'pic') {
          const blip = all(el, 'blip')[0]; const rid = blip && (blip.getAttributeNS(NS_R, 'embed') || blip.getAttribute('r:embed'));
          const target = rid && rels.get(rid); if (!target) continue;
          const f = zip.file('ppt/' + target.replace(/^\.\.\//, '').replace(/^\//, '')); if (!f) continue;
          const ext = all(el, 'ext')[0]; let cx = ext ? +ext.getAttribute('cx') : 3000000, cy = ext ? +ext.getAttribute('cy') : 2000000;
          const maxW = 600 * 12700, k = cx > maxW ? maxW / cx : 1; cx = Math.round(cx * k); cy = Math.round(cy * k);
          const maxH = 330 * 12700; if (cy > maxH) { const q = maxH / cy; cx = Math.round(cx * q); cy = maxH; }
          const raw = await f.async('uint8array');
          const png = raw[0] === 0x89, jpg = raw[0] === 0xff;
          if (!png && !jpg) continue;
          media.push({ name: `s${si}_${media.length + 1}.${png ? 'png' : 'jpg'}`, bytes: raw });
          const idx = media.length;
          P(pictureXml(idx, cx, cy), { after: 6 });
        } else if (ln === 'graphicFrame') {
          const tbl = all(el, 'tbl')[0]; if (!tbl) continue;
          const rows = kids(tbl, 'tr'), grid = kids(kid(tbl, 'tblGrid') || tbl, 'gridCol').map((g) => +g.getAttribute('w') / 12700);
          const total = grid.reduce((a, b) => a + b, 0) || 1, widths = grid.map((g) => (g / total) * 640);
          const rx = rows.map((tr) => row(kids(tr, 'tc').map((tc, ci) => cell(kids(kid(tc, 'txBody') || tc, 'p').map((p) => para(all(p, 't').map((t) => run(t.textContent, { sz: 11 })).join(''))).join(''), widths[ci] || 80)).join(''))).join('');
          body += table(rx, widths.length ? widths : [640]); first = false;
        } else if (ln === 'grpSp') await walk(el);
      }
    };
    await walk(tree);
    if (first) P(run(' ', { sz: 10 }), {});      // empty slide still takes a page
  }
  return docxToPdf(await buildDocx(body, { landscape: true, media }));
}

// ===================================================================================== HTML
const HEAD = { h1: 24, h2: 20, h3: 17, h4: 15, h5: 13, h6: 12 };
const cssColor = (v) => { const m = /#([0-9a-f]{6})\b/i.exec(v || ''); if (m) return m[1]; const s = /#([0-9a-f]{3})\b/i.exec(v || ''); if (s) return s[1].split('').map((c) => c + c).join(''); const r = /rgb\((\d+)\D+(\d+)\D+(\d+)/.exec(v || ''); return r ? [r[1], r[2], r[3]].map((n) => (+n).toString(16).padStart(2, '0')).join('') : null; };

export async function htmlToPdf(source) {
  const dom = new DOMParser().parseFromString(source, 'text/html');
  dom.querySelectorAll('script,style,head,noscript,svg,video,audio,iframe,canvas').forEach((n) => n.remove());
  let body = '';
  const inline = (node, f) => {
    let out = '';
    for (const c of node.childNodes) {
      if (c.nodeType === 3) { const t = c.textContent.replace(/\s+/g, ' '); if (t.trim() || (t === ' ' && out)) out += run(t, f); continue; }
      if (c.nodeType !== 1) continue;
      const tag = c.tagName.toLowerCase();
      if (tag === 'br') { out += br; continue; }
      if (['ul', 'ol', 'table', 'div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'hr'].includes(tag)) continue;
      const nf = Object.assign({}, f);
      if (tag === 'b' || tag === 'strong' || /bold|[6-9]00/.test(c.style.fontWeight)) nf.b = true;
      if (tag === 'i' || tag === 'em' || c.style.fontStyle === 'italic') nf.i = true;
      if (tag === 'u' || tag === 'a' || /underline/.test(c.style.textDecoration)) nf.u = true;
      if (tag === 'a') nf.color = nf.color || '1A55D6';
      if (tag === 'code' || tag === 'kbd' || tag === 'samp') nf.font = 'Courier New';
      const col = cssColor(c.style.color); if (col) nf.color = col;
      out += inline(c, nf);
    }
    return out;
  };
  const flush = (runs, o) => { if (runs) body += para(runs, o); };
  const block = (node, ctx) => {
    let pending = '';
    const emit = (o = {}) => { flush(pending, Object.assign({ after: 6 }, ctx.p, o)); pending = ''; };
    for (const c of node.childNodes) {
      if (c.nodeType === 3) { const t = c.textContent.replace(/\s+/g, ' '); if (t.trim()) pending += run(t, ctx.f); continue; }
      if (c.nodeType !== 1) continue;
      const tag = c.tagName.toLowerCase();
      if (HEAD[tag]) { emit(); flush(inline(c, Object.assign({}, ctx.f, { b: true, sz: HEAD[tag] })), Object.assign({ before: 8, after: 6, keep: true }, ctx.p, { jc: /center/.test(c.style.textAlign) ? 'center' : ctx.p.jc })); }
      else if (tag === 'p') { emit(); const f = Object.assign({}, ctx.f); const col = cssColor(c.style.color); if (col) f.color = col; flush(inline(c, f), Object.assign({ after: 8 }, ctx.p, { jc: /center/.test(c.style.textAlign) ? 'center' : /right/.test(c.style.textAlign) ? 'right' : ctx.p.jc })); }
      else if (tag === 'ul' || tag === 'ol') {
        emit(); let n = 0;
        for (const li of c.children) {
          if (li.tagName.toLowerCase() !== 'li') continue;
          n++; const sub = Array.from(li.children).filter((x) => ['ul', 'ol'].includes(x.tagName.toLowerCase()));
          sub.forEach((x) => x.remove());
          const lvl = (ctx.depth || 0);
          flush(run(tag === 'ul' ? (lvl ? '◦  ' : '•  ') : `${n}.  `, ctx.f) + inline(li, ctx.f), { after: 3, left: 20 + lvl * 18 + (ctx.p.left || 0), hang: 14 });
          sub.forEach((x) => block(Object.assign(document.createElement('div'), { innerHTML: x.outerHTML }), Object.assign({}, ctx, { depth: lvl + 1 })));
        }
        body += para('', { after: 4 });
      } else if (tag === 'table') { emit(); body += tableXml(c, ctx); body += para('', { after: 6 }); }
      else if (tag === 'pre') { emit(); for (const ln of c.textContent.replace(/\n$/, '').split('\n')) body += para(run(ln || ' ', { font: 'Courier New', sz: 9.5 }), { left: 6 }); body += para('', { after: 6 }); }
      else if (tag === 'blockquote') { emit(); block(c, { f: Object.assign({}, ctx.f, { i: true }), p: Object.assign({}, ctx.p, { left: (ctx.p.left || 0) + 24 }), depth: ctx.depth }); }
      else if (tag === 'hr') { emit(); body += `<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr><w:spacing w:after="120"/></w:pPr></w:p>`; }
      else if (['div', 'section', 'article', 'main', 'header', 'footer', 'nav', 'aside', 'form', 'center', 'figure', 'figcaption', 'dl', 'dd', 'dt', 'li', 'tbody'].includes(tag)) {
        emit(); const f = Object.assign({}, ctx.f); const col = cssColor(c.style.color); if (col) f.color = col;
        block(c, { f, p: Object.assign({}, ctx.p, /center/.test(c.style.textAlign) || tag === 'center' ? { jc: 'center' } : {}), depth: ctx.depth });
      } else if (tag === 'br') pending += br;
      else if (tag === 'img') { const alt = c.getAttribute('alt'); if (alt) pending += run(`[${alt}]`, Object.assign({}, ctx.f, { i: true, color: '777777' })); }
      else {
        const nf = Object.assign({}, ctx.f);
        if (tag === 'b' || tag === 'strong') nf.b = true; if (tag === 'i' || tag === 'em') nf.i = true; if (tag === 'u' || tag === 'a') nf.u = true; if (tag === 'a') nf.color = '1A55D6';
        if (tag === 'code') nf.font = 'Courier New';
        pending += inline({ childNodes: [c] }, ctx.f);
      }
    }
    emit({ after: 6 });
  };
  const tableXml = (t, ctx) => {
    const trs = Array.from(t.querySelectorAll('tr')).filter((tr) => tr.closest('table') === t);
    const ncols = Math.max(1, ...trs.map((tr) => Array.from(tr.children).reduce((a, c) => a + (parseInt(c.getAttribute('colspan') || '1', 10) || 1), 0)));
    const W = 500, widths = new Array(ncols).fill(W / ncols);
    const sz = ncols > 6 ? 8 : 10;
    return table(trs.map((tr) => {
      let cells = '';
      for (const c of tr.children) {
        const span = parseInt(c.getAttribute('colspan') || '1', 10) || 1, th = c.tagName.toLowerCase() === 'th';
        const w = widths.slice(0, span).reduce((a, b) => a + b, 0);
        cells += cell(para(inline(c, Object.assign({}, ctx.f, { sz, b: th || ctx.f.b })), { jc: th ? 'center' : undefined }), w, { span, fill: th ? 'EEF1F8' : null });
      }
      return row(cells);
    }).join(''), widths);
  };
  const root = dom.body || dom.documentElement;
  block(root, { f: { sz: 11 }, p: {}, depth: 0 });
  if (!body.trim()) throw new Error('There is no readable content in this page.');
  return docxToPdf(await buildDocx(body, {}));
}
