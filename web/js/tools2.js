// More tools: compare, headers / footers / Bates, remove hidden data, flatten, PDF→Excel, highlights & notes, search all files, Office / web → PDF.
import { S, actions } from './app.js';
import * as Native from './bridge.js';
import { $, h, ic, esc, toast, openSheet, progress, baseName, fmtSize } from './ui.js';
import { deliverFile, toolScreen } from './tools.js';
import { buildFinalBytes } from './editor.js';
import { reloadBytes, currentPage } from './viewer.js';
import { loadLib, saveLib } from './pdfops.js';
import { compressRaster } from './secure.js';
import { textToPdf } from './docx2pdf.js';
import { pdfToGrids, gridsToXlsx, addHeaderFooter, inspectHidden, cleanHidden, flattenAll, listAnnotations } from './pdfx.js';
import { getRecents, findRecent, upsertRecent, settings, saveSettings } from './store.js';
import * as Annots from './annots.js';

const pdfjsLib = window.pdfjsLib;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const openPdf = (bytes) => pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
const isEnc = (e) => /password|encrypt/i.test((e && (e.name + ' ' + e.message)) || '');

async function pickPdfFile(multiple = false) {
  const fs = await Native.pickFiles({ accept: 'application/pdf,.pdf', multiple });
  return multiple ? fs : fs[0];
}
const bytesOf = async (f) => new Uint8Array(await f.arrayBuffer());

/** Runs fn(lib, jsDoc) on the open document (result reloads in the viewer) or on a picked PDF (result is offered to save). */
async function onPdf({ fromDoc, apply, doneMsg, suffix, title = 'Working…', post }) {
  let bytes, name;
  if (fromDoc) {
    const d = S.doc; if (!d) return;
    if (d.encrypted) { toast('Remove the password first.'); return; }
    bytes = await buildFinalBytes(); name = d.name;
  } else {
    const f = await pickPdfFile(); if (!f) return;
    bytes = await bytesOf(f); name = f.name;
  }
  const busy = progress(title);
  try {
    const lib = await loadLib(bytes), js = await openPdf(bytes);
    let extra; try { extra = await apply(lib, js, (f, m) => busy.update(f, m), name); } finally { js.destroy(); }
    let out = await saveLib(lib);
    if (post) out = await post(out, (f, m) => busy.update(f, m));
    busy.close();
    if (fromDoc) { Annots.reset(); await reloadBytes(out, { modified: true }); toast(doneMsg + ' Save to keep the change.', { ms: 4500 }); }
    else deliverFile(out, baseName(name) + suffix + '.pdf', 'application/pdf');
    return extra;
  } catch (e) { busy.close(); console.error(e); toast(isEnc(e) ? 'This PDF is password-protected. Remove the password first.' : 'Failed: ' + (e.message || e), { error: true, ms: 5000 }); }
}

// ======================================================================= hub
export function moreToolsScreen() {
  const { body } = toolScreen('More tools');
  const items = [
    ['git-compare', 'Compare two PDFs', 'See which lines were added or removed between two versions', compareTool],
    ['search', 'Search all my files', 'Find a word in every PDF you opened in Cyber Hayat Basirah', searchFilesTool],
    ['table', 'PDF to Excel', 'Turn tables and columns into a spreadsheet (.xlsx)', pdfToExcelPicker],
    ['hash', 'Headers, footers & Bates numbers', 'Page numbers, dates, file names and legal numbering', () => headerFooterSheet(false)],
    ['eraser', 'Remove hidden data', 'Delete author, dates, software, scripts and comment names', () => cleanSheet(false)],
    ['layers', 'Flatten', 'Make form entries and comments a permanent part of the page', () => flattenSheet(false)],
    ['file-spreadsheet', 'Excel, PowerPoint or web page to PDF', 'Convert other documents', officeToPdf],
    ['lock-keyhole', 'App lock', 'Ask for a PIN when Cyber Hayat Basirah opens', () => import('./applock.js').then((m) => m.appLockSheet())],
    ['languages', 'Language', 'English / اردو', () => import('./i18n.js').then((m) => m.languageSheet())],
  ];
  body.innerHTML = items.map(([icon, t, s], i) => `<button class="row" data-i="${i}">${ic(icon)}<span class="grow">${esc(t)}<div class="sub">${esc(s)}</div></span>${ic('chevron-right', 'sm')}</button>`).join('');
  body.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) items[+b.dataset.i][3](); });
}

// ======================================================================= PDF to Excel
export async function pdfToExcelPicker() { const f = await pickPdfFile(); if (f) pdfToExcel(await bytesOf(f), f.name); }
export async function pdfToExcel(bytes, name) {
  const busy = progress('Reading tables…');
  try {
    const pdf = await openPdf(bytes);
    let sheets; try { sheets = await pdfToGrids(pdf, (f, m) => busy.update(f, m)); } finally { pdf.destroy(); }
    if (!sheets.length) { busy.close(); toast('No text found. This PDF looks like a scan, so there is nothing to put in cells.', { error: true, ms: 5500 }); return; }
    const x = await gridsToXlsx(sheets); busy.close();
    deliverFile(x, baseName(name) + '.xlsx', XLSX);
  } catch (e) { busy.close(); console.error(e); toast(isEnc(e) ? 'This PDF is password-protected.' : 'Could not read the tables: ' + (e.message || e), { error: true, ms: 5000 }); }
}

// ======================================================================= Office / web → PDF
export async function officeToPdf() {
  const fs = await Native.pickFiles({ accept: '.xlsx,.xlsm,.pptx,.html,.htm,.xhtml,.mht', multiple: false });
  const f = fs && fs[0]; if (!f) return;
  const busy = progress('Converting…');
  try {
    const o = await import('./office2pdf.js');
    let out;
    if (/\.(xlsx|xlsm)$/i.test(f.name)) out = await o.xlsxToPdf(await bytesOf(f));
    else if (/\.pptx$/i.test(f.name)) out = await o.pptxToPdf(await bytesOf(f), (p, m) => busy.update(p, m));
    else if (/\.(html?|xhtml)$/i.test(f.name)) out = await o.htmlToPdf(await f.text());
    else throw new Error('Choose an .xlsx, .pptx or .html file.');
    busy.close(); deliverFile(out, baseName(f.name) + '.pdf', 'application/pdf');
  } catch (e) { busy.close(); console.error(e); toast('Could not convert: ' + (e.message || e), { error: true, ms: 5000 }); }
}

// ======================================================================= compare
export async function compareTool() {
  const { body, action } = toolScreen('Compare PDFs');
  const st = { a: null, b: null };
  const draw = () => {
    body.innerHTML = `<div class="hint">Pick the older and the newer version. Cyber Hayat Basirah lists every line that was removed or added.</div>
      <button class="row" data-s="a">${ic('file-text')}<span class="grow">Older version<div class="sub">${st.a ? esc(st.a.name) : 'Tap to choose'}</div></span></button>
      <button class="row" data-s="b">${ic('file-text')}<span class="grow">Newer version<div class="sub">${st.b ? esc(st.b.name) : 'Tap to choose'}</div></span></button><div id="cmp-out"></div>`;
    action.innerHTML = `<button class="btn primary" id="cmp-go" ${st.a && st.b ? '' : 'disabled'}>Compare</button>`;
    $('#cmp-go', action).addEventListener('click', run);
  };
  body.addEventListener('click', async (e) => { const b = e.target.closest('[data-s]'); if (!b) return; const f = await pickPdfFile(); if (f) { st[b.dataset.s] = f; draw(); } });
  draw();
  async function run() {
    const busy = progress('Comparing…');
    try {
      const [bytesA, bytesB] = [await bytesOf(st.a), await bytesOf(st.b)];
      const [pa, pb] = [await openPdf(bytesA), await openPdf(bytesB)];
      const { readWords, compareWords } = await import('./compare2.js');
      let res; try { const wa = await readWords(pa, (f) => busy.update(f * 0.45, 'Reading the older version')); const wb = await readWords(pb, (f) => busy.update(0.45 + f * 0.45, 'Reading the newer version')); busy.update(0.92, 'Comparing words'); res = compareWords(wa, wb); } finally { pa.destroy(); pb.destroy(); }
      busy.close();
      if (!res.wordsA && !res.wordsB) { toast('Neither file has readable text (scanned pages). There is nothing to compare.', { error: true, ms: 5500 }); return; }
      const out = $('#cmp-out', body), tot = res.removed + res.added;
      const rowsHtml = res.hunks.slice(0, 150).map((h) => `${h.old ? `<div class="cmp del"><span class="pg">old p.${h.pa}</span><span class="tx">${esc(h.old.slice(0, 400))}</span></div>` : ''}${h.nu ? `<div class="cmp add"><span class="pg">new p.${h.pb}</span><span class="tx">${esc(h.nu.slice(0, 400))}</span></div>` : ''}`).join('');
      out.innerHTML = `<div class="hint"><b>${tot ? res.hunks.length + ' place' + (res.hunks.length === 1 ? '' : 's') + ' differ' : 'No text differences'}</b> · ${res.sim}% of the text matches</div>
        <table class="cmp-tbl"><tr><th></th><th>Old</th><th>New</th></tr>
        <tr><td>Pages</td><td>${res.pagesA.length}</td><td>${res.pagesB.length}</td></tr><tr><td>Words</td><td>${res.wordsA}</td><td>${res.wordsB}</td></tr>
        <tr class="g"><td>Same</td><td>${res.same}</td><td>${res.same}</td></tr><tr class="r"><td>Different</td><td>${res.removed}</td><td>${res.added}</td></tr></table>
        <button class="btn primary" id="cmp-save" style="width:100%">${ic('save')} Report with both real PDFs (highlighted)</button>
        <button class="btn" id="cmp-copies" style="width:100%;margin-top:8px">${ic('files')} Highlighted copies of both PDFs</button>
        <div class="cmp-list" style="margin-top:12px">${rowsHtml}${res.hunks.length > 150 ? `<div class="hint">…and ${res.hunks.length - 150} more. The report lists all of them.</div>` : ''}</div>`;
      $('#cmp-save', out).addEventListener('click', async () => {
        const b = progress('Building report…');
        try { const pdf = await (await import('./compare2.js')).buildReport(res, { nameA: st.a.name, nameB: st.b.name, bytesA, bytesB, onProgress: (f, m) => b.update(f, m) }); b.close(); deliverFile(pdf, 'Comparison - ' + baseName(st.a.name) + ' vs ' + baseName(st.b.name) + '.pdf'); } catch (err) { b.close(); console.error(err); toast('Could not build the report: ' + (err.message || err), { error: true, ms: 5000 }); }
      });
      $('#cmp-copies', out).addEventListener('click', async () => {
        const b = progress('Highlighting…');
        try { const m = await import('./compare2.js'); const fa = await m.highlightedCopy(bytesA, res.pagesA), fb = await m.highlightedCopy(bytesB, res.pagesB); b.close();
          const { saveMany } = await import('./tools.js'); await saveMany([{ name: baseName(st.a.name) + ' (highlighted).pdf', bytes: fa, mime: 'application/pdf' }, { name: baseName(st.b.name) + ' (highlighted).pdf', bytes: fb, mime: 'application/pdf' }], '2 highlighted PDFs');
        } catch (err) { b.close(); console.error(err); toast('Could not highlight: ' + (err.message || err), { error: true, ms: 5000 }); }
      });
    } catch (e) { busy.close(); console.error(e); toast(isEnc(e) ? 'One of the files is password-protected.' : 'Compare failed: ' + (e.message || e), { error: true, ms: 5000 }); }
  }
}

// ======================================================================= headers / footers / Bates
export function headerFooterSheet(fromDoc) {
  const st = Object.assign({ hl: '', hc: '', hr: '', fl: '', fc: 'Page {n} of {total}', fr: '', size: 10, color: '#444444', start: 1, bates: false, prefix: 'ABC-', bstart: 1, digits: 6 }, settings.hf || {});
  const wrap = h('<div></div>');
  const draw = () => {
    wrap.innerHTML = `<div class="hint">Tokens: <b>{n}</b> page · <b>{total}</b> pages · <b>{date}</b> today · <b>{name}</b> file name · <b>{bates}</b> Bates number</div>
      <div class="group-title" style="margin-top:0">Header</div>
      <div class="hf-row"><input class="field" data-k="hl" placeholder="Left" value="${esc(st.hl)}"><input class="field" data-k="hc" placeholder="Centre" value="${esc(st.hc)}"><input class="field" data-k="hr" placeholder="Right" value="${esc(st.hr)}"></div>
      <div class="group-title">Footer</div>
      <div class="hf-row"><input class="field" data-k="fl" placeholder="Left" value="${esc(st.fl)}"><input class="field" data-k="fc" placeholder="Centre" value="${esc(st.fc)}"><input class="field" data-k="fr" placeholder="Right" value="${esc(st.fr)}"></div>
      <div class="group-title">Size</div><div class="seg" id="hf-size">${[8, 10, 12].map((s) => `<button data-v="${s}" class="${st.size === s ? 'on' : ''}">${s} pt</button>`).join('')}</div>
      <div class="group-title">Start numbering at</div><input class="field" data-k="start" type="number" min="0" value="${st.start}" style="max-width:140px">
      <button class="row" data-sw="bates" style="margin-top:10px"><span class="grow">Bates numbering<div class="sub">Unique running number on every page, e.g. ${esc(st.prefix)}${String(st.bstart).padStart(st.digits, '0')}</div></span><span class="switch ${st.bates ? 'on' : ''}"></span></button>
      ${st.bates ? `<div class="hf-row"><input class="field" data-k="prefix" placeholder="Prefix" value="${esc(st.prefix)}"><input class="field" data-k="bstart" type="number" min="0" value="${st.bstart}"><input class="field" data-k="digits" type="number" min="1" max="10" value="${st.digits}"></div><div class="hint">Prefix · first number · digits. Use <b>{bates}</b> in a header or footer box. If you leave it out, Bates goes bottom right.</div>` : ''}`;
  };
  draw();
  const grab = () => wrap.querySelectorAll('input[data-k]').forEach((i) => { st[i.dataset.k] = i.type === 'number' ? parseInt(i.value, 10) || 0 : i.value; });
  wrap.addEventListener('click', (e) => {
    const s = e.target.closest('#hf-size button'); if (s) { grab(); st.size = +s.dataset.v; draw(); return; }
    const sw = e.target.closest('[data-sw]'); if (sw) { grab(); st.bates = !st.bates; draw(); }
  });
  openSheet({ title: 'Headers & footers', html: wrap, full: true, foot: [{ label: 'Cancel' }, { label: 'Apply', primary: true, onClick: async (sheet) => {
    grab();
    if (st.bates && !/\{bates\}/.test([st.hl, st.hc, st.hr, st.fl, st.fc, st.fr].join(''))) st.fr = (st.fr ? st.fr + '  ' : '') + '{bates}';
    if (![st.hl, st.hc, st.hr, st.fl, st.fc, st.fr].some(Boolean)) { toast('Type something in at least one box.'); return; }
    settings.hf = { ...st }; saveSettings(); sheet.close(true);
    await onPdf({ fromDoc, suffix: ' (numbered)', doneMsg: 'Headers and footers added.', title: 'Adding…', apply: (lib, js, _p, nm) => addHeaderFooter(lib, js, { ...st, margin: 28, name: baseName(nm || 'document'), bates: st.bates ? { prefix: st.prefix, start: st.bstart, digits: st.digits } : null }) });
  } }] });
}

// ======================================================================= hidden data
export async function cleanSheet(fromDoc) {
  let bytes, name;
  if (fromDoc) { const d = S.doc; if (!d) return; if (d.encrypted) { toast('Remove the password first.'); return; } bytes = await buildFinalBytes(); name = d.name; }
  else { const f = await pickPdfFile(); if (!f) return; bytes = await bytesOf(f); name = f.name; }
  let lib;
  try { lib = await loadLib(bytes); } catch (e) { toast(isEnc(e) ? 'This PDF is password-protected.' : 'Could not open this PDF.', { error: true }); return; }
  const found = inspectHidden(lib);
  let dropAnn = false;
  const wrap = h('<div></div>');
  const draw = () => {
    wrap.innerHTML = found.length ? `<div class="hint">This file carries information people can read with free tools:</div>
      ${found.map((f) => `<div class="row" style="align-items:flex-start;min-height:0;padding:8px 12px"><span class="grow"><b>${esc(f.label)}</b><div class="sub" style="word-break:break-word">${esc(f.value)}</div></span></div>`).join('')}
      <button class="row" data-sw="1" style="margin-top:8px"><span class="grow">Also delete all comments<div class="sub">Highlights, notes and drawings are removed from the file</div></span><span class="switch ${dropAnn ? 'on' : ''}"></span></button>`
      : '<div class="hint">No hidden personal data found. Applying still resets dates and software names.</div>';
  };
  draw(); wrap.addEventListener('click', (e) => { if (e.target.closest('[data-sw]')) { dropAnn = !dropAnn; draw(); } });
  openSheet({ title: 'Remove hidden data', html: wrap, foot: [{ label: 'Cancel' }, { label: 'Clean', primary: true, onClick: async (sheet) => {
    sheet.close(true);
    const busy = progress('Cleaning…');
    try {
      cleanHidden(lib, { annotations: dropAnn });
      const out = await saveLib(lib); busy.close();
      if (fromDoc) { Annots.reset(); await reloadBytes(out, { modified: true }); toast('Hidden data removed. Save to keep the change.', { ms: 4500 }); }
      else deliverFile(out, baseName(name) + ' (clean).pdf');
    } catch (e) { busy.close(); toast('Failed: ' + (e.message || e), { error: true }); }
  } }] });
}

// ======================================================================= flatten
export function flattenSheet(fromDoc) {
  let lock = true;
  const wrap = h('<div></div>');
  const draw = () => { wrap.innerHTML = `<div class="hint">Makes typed form entries, highlights, notes, stamps and drawings a permanent part of each page. They can no longer be edited or removed.</div>
    <button class="row" data-sw="1" style="margin-top:8px"><span class="grow">Make all text unselectable<div class="sub">Turns every page into a picture, so text cannot be selected, copied or searched. Links and bookmarks are lost and the file gets larger.</div></span><span class="switch ${lock ? 'on' : ''}"></span></button>`; };
  draw(); wrap.addEventListener('click', (e) => { if (e.target.closest('[data-sw]')) { lock = !lock; draw(); } });
  openSheet({ title: 'Flatten', html: wrap, foot: [{ label: 'Cancel' }, { label: 'Flatten', primary: true, onClick: async (sheet) => {
    sheet.close(true);
    const r = await onPdf({ fromDoc, suffix: ' (flattened)', doneMsg: 'Flattened.', title: 'Flattening…', apply: (lib) => flattenAll(lib),
      post: lock ? (bytes, prog) => compressRaster(bytes, { dpi: 150, quality: 0.82, onProgress: (f) => prog(f, 'Making text unselectable…') }) : null });
    if (r === 0 && !lock) toast('Nothing to flatten in this file.', { ms: 3500 });
  } }] });
}

// ======================================================================= highlights & notes
export async function annotationsSheet() {
  const d = S.doc; if (!d) return;
  if (d.encrypted) { toast('Remove the password first.'); return; }
  const busy = progress('Collecting notes…');
  let list, bytes;
  try {
    bytes = await buildFinalBytes(); const lib = await loadLib(bytes), js = await openPdf(bytes);
    try { list = await listAnnotations(lib, js); } finally { js.destroy(); }
  } catch (e) { busy.close(); toast('Could not read the notes.', { error: true }); return; }
  busy.close();
  const wrap = h('<div></div>');
  const KIND = { Highlight: 'Highlight', Underline: 'Underline', StrikeOut: 'Strike-through', Squiggly: 'Underline', Text: 'Note', FreeText: 'Text', Stamp: 'Stamp', Ink: 'Drawing', Square: 'Shape', Circle: 'Shape', Line: 'Line' };
  wrap.innerHTML = list.length ? `<div class="hint">${list.length} item${list.length === 1 ? '' : 's'}. Tap one to jump to its page.</div>
    ${list.map((a, i) => `<button class="row" data-i="${i}" style="align-items:flex-start"><span class="grow"><b>${esc(KIND[a.kind] || a.kind)}</b> · page ${a.page}${a.text ? `<div class="sub" style="color:var(--ink)">“${esc(a.text.slice(0, 200))}”</div>` : ''}${a.note ? `<div class="sub">${esc(a.note.slice(0, 300))}</div>` : ''}</span></button>`).join('')}`
    : '<div class="empty"><div><b>No highlights or notes yet</b></div><div>Add some with Edit &amp; annotate, then come back here.</div></div>';
  const sheet = openSheet({ title: 'Highlights & notes', html: wrap, full: true, foot: list.length ? [{ label: 'Close' }, { label: 'Export summary', primary: true, onClick: async () => {
    const txt = [`Notes from ${d.name}`, '', ...list.map((a) => `p.${a.page} · ${KIND[a.kind] || a.kind}${a.text ? `\n   “${a.text}”` : ''}${a.note ? `\n   ${a.note}` : ''}`)].join('\n');
    const b = progress('Building summary…');
    try { const pdf = await textToPdf(txt, { size: 11 }); b.close(); deliverFile(pdf, 'Notes - ' + baseName(d.name) + '.pdf'); } catch (e) { b.close(); toast('Could not build the summary.', { error: true }); }
  } }] : undefined });
  wrap.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (!b) return; sheet.close(true); import('./viewer.js').then((v) => { v.pdfViewer.currentPageNumber = list[+b.dataset.i].page; }); });
}

// ======================================================================= search all files
const DB = 'folio-index';
const idb = () => new Promise((res, rej) => { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore('docs'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const idbGet = (db, k) => new Promise((res) => { const q = db.transaction('docs').objectStore('docs').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(null); });
const idbPut = (db, k, v) => new Promise((res) => { const t = db.transaction('docs', 'readwrite'); t.objectStore('docs').put(v, k); t.oncomplete = () => res(); t.onerror = () => res(); });

async function indexOf(db, r, busy, i, n) {
  const key = r.id, cached = await idbGet(db, key);
  if (cached && cached.size === r.size && cached.mod === (r.opened && 0)) return cached.pages;
  const bytes = await Native.docBytes(r);
  const pdf = await openPdf(bytes), pages = [];
  try {
    for (let p = 1; p <= Math.min(pdf.numPages, 400); p++) {
      busy.update((i + p / pdf.numPages) / n, `${r.name} — page ${p}`);
      const tc = await (await pdf.getPage(p)).getTextContent();
      pages.push(tc.items.map((t) => t.str).join(' ').replace(/\s+/g, ' ').trim());
    }
  } finally { pdf.destroy(); }
  await idbPut(db, key, { size: r.size, mod: 0, pages });
  return pages;
}

export async function searchFilesTool() {
  const recents = getRecents();
  if (!recents.length) { toast('Open a few PDFs first — Cyber Hayat Basirah searches the files in your Recent list.', { ms: 4500 }); return; }
  const wrap = h(`<div><input class="field" id="sf-q" type="search" placeholder="Word or phrase" autocomplete="off"><div class="hint" style="margin-top:8px">Searches ${recents.length} recent file${recents.length === 1 ? '' : 's'}. The first search reads them all; later searches are instant.</div><div id="sf-res"></div></div>`);
  const sheet = openSheet({ title: 'Search all my files', html: wrap, full: true });
  const input = $('#sf-q', wrap), res = $('#sf-res', wrap);
  const go = async () => {
    const q = input.value.trim().toLowerCase(); if (q.length < 2) { toast('Type at least 2 letters.'); return; }
    const busy = progress('Searching…'); const hits = [];
    try {
      const db = await idb();
      for (let i = 0; i < recents.length; i++) {
        const r = recents[i];
        try {
          const pages = await indexOf(db, r, busy, i, recents.length);
          pages.forEach((t, p) => { const at = t.toLowerCase().indexOf(q); if (at >= 0) hits.push({ r, page: p + 1, snip: (at > 40 ? '…' : '') + t.slice(Math.max(0, at - 40), at + q.length + 70) + '…', n: t.toLowerCase().split(q).length - 1 }); });
        } catch (e) { console.warn('index', r.name, e); }
      }
    } finally { busy.close(); }
    res.innerHTML = hits.length ? `<div class="hint">${hits.length} page${hits.length === 1 ? '' : 's'} match.</div>${hits.slice(0, 200).map((x, i) => `<button class="row" data-i="${i}" style="align-items:flex-start"><span class="grow"><b>${esc(x.r.name)}</b> · page ${x.page}<div class="sub" style="color:var(--ink)">${esc(x.snip)}</div></span></button>`).join('')}` : '<div class="empty"><div><b>No matches</b></div><div>Scanned files have no searchable text.</div></div>';
    res._hits = hits;
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  res.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (!b) return; const x = res._hits[+b.dataset.i]; upsertRecent({ id: x.r.id, page: x.page }); sheet.close(true); actions.openRecent(findRecent(x.r.id) || x.r); });
  setTimeout(() => input.focus(), 300);
}
void currentPage; void fmtSize;
