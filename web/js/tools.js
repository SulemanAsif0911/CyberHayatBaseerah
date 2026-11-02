// Stand-alone tools: merge, images→PDF, split/extract, export images, page numbers, watermark.
import { S, actions, show } from './app.js';
import * as Native from './bridge.js';
import * as Annots from './annots.js';
import { $, $$, h, ic, esc, toast, openSheet, progress, swatches, fmtSize, baseName, clamp, dialog } from './ui.js';
import { reloadBytes, openDocument } from './viewer.js';
import { buildFinalBytes } from './editor.js';
import { loadLib, saveLib, mergePdfs, extractPages, parseRanges, addPageNumbers, addWatermark, normalizeImage, imagesToPdf, renderPage, canvasToBytes } from './pdfops.js';

const pdfjsLib = window.pdfjsLib;

/** Offers Save / Share (/ Open for PDFs) for a freshly generated file. */
export function deliverFile(bytes, name, mime = 'application/pdf', { open } = {}) {
  const isPdf = mime === 'application/pdf';
  if (open === undefined) open = isPdf;
  const wrap = h(`<div>
    <div class="file-card"><div class="grow"><div class="name">${esc(name)}</div><div class="sub">${fmtSize(bytes.length)}</div></div></div>
    <button class="row" data-a="save">${ic('save')}<span class="grow">Save to device<div class="sub">Choose a folder and file name</div></span></button>
    <button class="row" data-a="share">${ic('share-2')}<span class="grow">Share<div class="sub">Send with any app</div></span></button>
    ${open ? `<button class="row" data-a="open">${ic('book-open')}<span class="grow">Open in Cyber Hayat Basirah<div class="sub">View and keep editing</div></span></button>` : ''}
  </div>`);
  const sheet = openSheet({ title: isPdf ? 'Your PDF is ready' : 'Your file is ready', html: wrap });
  wrap.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const a = b.dataset.a;
    if (a === 'open') {
      sheet.close(true);
      await openDocument({ id: 'n' + Date.now().toString(36), name, size: bytes.length, uri: '', writable: false }, { bytes, isNew: true });
      return;
    }
    const busy = progress(a === 'save' ? 'Saving…' : 'Preparing…');
    try {
      const id = 'n' + Date.now().toString(36);
      const res = await Native.exportFile(bytes, { mode: a === 'save' ? 'saveas' : 'share', name, mime, docId: a === 'save' && isPdf ? id : '' });
      if (res.ok) { toast(a === 'save' ? 'Saved' : 'Shared'); if (a === 'save') sheet.close(true); }
      else if (res.message !== 'cancelled') toast(res.message || 'Failed', { error: true });
    } finally { busy.close(); }
  });
}
export const deliverPdf = (bytes, name, opts = {}) => deliverFile(bytes, name, 'application/pdf', opts);

// ======================================================================= tool screens (merge / images)
export function toolScreen(title) {
  const root = document.getElementById('screen-tool');
  root.innerHTML = `<div class="appbar"><button class="icon-btn" id="tl-back" aria-label="Back">${ic('arrow-left')}</button><div class="title">${esc(title)}</div></div>
    <div class="tool-body" id="tl-body"></div><div class="bottom-action" id="tl-action"></div>`;
  $('#tl-back', root).addEventListener('click', () => { show('home'); });
  show('tool');
  return { body: $('#tl-body', root), action: $('#tl-action', root) };
}

function moveItem(list, i, d) { const j = i + d; if (j < 0 || j >= list.length) return; [list[i], list[j]] = [list[j], list[i]]; }

export async function mergeTool() {
  const { body, action } = toolScreen('Merge PDFs');
  const files = [];
  const render = () => {
    body.innerHTML = `<div class="hint">Add two or more PDFs, arrange the order, then merge them into one document.</div>`
      + files.map((f, i) => `<div class="file-card" data-i="${i}"><div class="grow"><div class="name">${esc(f.name)}</div><div class="sub">${fmtSize(f.bytes.length)} · ${f.pages} ${f.pages === 1 ? 'page' : 'pages'}</div></div>
        <button class="icon-btn" data-up aria-label="Move up">${ic('arrow-up')}</button><button class="icon-btn" data-down aria-label="Move down">${ic('arrow-down')}</button><button class="icon-btn" data-rm aria-label="Remove">${ic('x')}</button></div>`).join('')
      + `<button class="btn block" id="mg-add">${ic('plus')} Add PDFs</button>`;
    action.innerHTML = `<button class="btn primary block" id="mg-go" ${files.length < 2 ? 'disabled' : ''}>${ic('merge')} Merge ${files.length >= 2 ? files.length + ' files' : ''}</button>`;
    $('#mg-add', body).addEventListener('click', add);
    $('#mg-go', action).addEventListener('click', go);
    $$('.file-card', body).forEach((c) => {
      const i = +c.dataset.i;
      $('[data-up]', c).addEventListener('click', () => { moveItem(files, i, -1); render(); });
      $('[data-down]', c).addEventListener('click', () => { moveItem(files, i, 1); render(); });
      $('[data-rm]', c).addEventListener('click', () => { files.splice(i, 1); render(); });
    });
  };
  async function add() {
    const picked = await Native.pickFiles({ accept: 'application/pdf,.pdf', multiple: true });
    const busy = progress('Reading files…');
    try {
      for (const f of picked) {
        try {
          const bytes = new Uint8Array(await f.arrayBuffer());
          const lib = await loadLib(bytes);
          files.push({ name: f.name, bytes, pages: lib.getPageCount() });
        } catch (e) { toast(`“${f.name}” can’t be merged (${/encrypt/i.test(e.message) ? 'password-protected' : 'invalid or damaged'}).`, { error: true, ms: 4500 }); }
      }
    } finally { busy.close(); }
    render();
  }
  async function go() {
    const busy = progress('Merging…');
    try {
      const out = await mergePdfs(files.map((f) => f.bytes), (p) => busy.update(p));
      busy.close();
      deliverPdf(out, 'Merged.pdf');
    } catch (e) { busy.close(); toast('Merge failed: ' + e.message, { error: true }); }
  }
  render();
  add();
}

export async function imagesTool() {
  const { body, action } = toolScreen('Images to PDF');
  const imgs = [];
  const opt = { size: 'a4', margin: 24 };
  const render = () => {
    body.innerHTML = `<div class="hint">Photos and pictures become pages in a new PDF, in the order shown.</div>`
      + imgs.map((f, i) => `<div class="file-card" data-i="${i}"><img class="imgthumb" src="${f.url}" alt=""><div class="grow"><div class="name">${esc(f.name)}</div><div class="sub">${f.w} × ${f.h}</div></div>
        <button class="icon-btn" data-up>${ic('arrow-up')}</button><button class="icon-btn" data-down>${ic('arrow-down')}</button><button class="icon-btn" data-rm>${ic('x')}</button></div>`).join('')
      + `<button class="btn block" id="im-add" style="margin-bottom:16px">${ic('plus')} Add images</button>`
      + `<div class="group-title">Page size</div><div class="seg" id="im-size"><button data-v="a4" class="${opt.size === 'a4' ? 'on' : ''}">A4</button><button data-v="letter" class="${opt.size === 'letter' ? 'on' : ''}">Letter</button><button data-v="fit" class="${opt.size === 'fit' ? 'on' : ''}">Fit image</button></div>`
      + `<div class="group-title">Margin</div><div class="chips" id="im-margin">${[[0, 'None'], [24, 'Small'], [48, 'Medium']].map(([v, l]) => `<button class="chip ${opt.margin === v ? 'on' : ''}" data-v="${v}">${l}</button>`).join('')}</div>`;
    action.innerHTML = `<button class="btn primary block" id="im-go" ${imgs.length ? '' : 'disabled'}>${ic('file-plus')} Create PDF</button>`;
    $('#im-add', body).addEventListener('click', add);
    $('#im-go', action).addEventListener('click', go);
    $('#im-size', body).addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { opt.size = b.dataset.v; render(); } });
    $('#im-margin', body).addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { opt.margin = +b.dataset.v; render(); } });
    $$('.file-card', body).forEach((c) => {
      const i = +c.dataset.i;
      $('[data-up]', c).addEventListener('click', () => { moveItem(imgs, i, -1); render(); });
      $('[data-down]', c).addEventListener('click', () => { moveItem(imgs, i, 1); render(); });
      $('[data-rm]', c).addEventListener('click', () => { imgs.splice(i, 1); render(); });
    });
  };
  async function add() {
    const picked = await Native.pickFiles({ accept: 'image/*', multiple: true });
    if (!picked.length) return;
    const busy = progress('Reading images…');
    try {
      let n = 0;
      for (const f of picked) {
        try { const im = await normalizeImage(f, 2600); im.name = f.name; imgs.push(im); } catch (e) { toast(`“${f.name}” could not be read.`, { error: true }); }
        busy.update(++n / picked.length);
      }
    } finally { busy.close(); }
    render();
  }
  async function go() {
    const busy = progress('Creating PDF…');
    try {
      const out = await imagesToPdf(imgs, opt);
      busy.close();
      const name = 'Images ' + new Date().toISOString().slice(0, 10) + '.pdf';
      await openDocument({ id: 'n' + Date.now().toString(36), name, size: out.length, uri: '', writable: false }, { bytes: out, isNew: true });
      toast(`PDF created · ${imgs.length} page${imgs.length === 1 ? '' : 's'} — use Save or Share to keep it`, { ms: 4500 });
    } catch (e) { busy.close(); console.error(e); toast('Could not create PDF: ' + (e && e.message || e), { error: true }); }
  }
  render();
  add();
}

// ======================================================================= split / extract
export function splitSheet({ bytes, name, numPages }) {
  let mode = 'extract';
  const wrap = h('<div></div>');
  const draw = () => {
    wrap.innerHTML = `
      <div class="seg" id="sp-mode" style="margin-bottom:14px"><button data-v="extract" class="${mode === 'extract' ? 'on' : ''}">Extract pages</button><button data-v="ranges" class="${mode === 'ranges' ? 'on' : ''}">Split by ranges</button><button data-v="every" class="${mode === 'every' ? 'on' : ''}">Every N pages</button></div>
      ${mode === 'every'
    ? `<div class="hint">Creates a separate PDF for every group of pages.</div><input class="field" id="sp-n" type="number" min="1" max="${numPages}" value="1" inputmode="numeric" placeholder="Pages per file">`
    : `<div class="hint">${mode === 'extract' ? 'Pages to keep in one new PDF.' : 'Each comma-separated range becomes its own PDF.'} This document has ${numPages} page${numPages === 1 ? '' : 's'}.</div><input class="field" id="sp-r" type="text" value="${mode === 'extract' ? '1' : '1-' + Math.max(1, Math.ceil(numPages / 2)) + ', ' + Math.min(numPages, Math.ceil(numPages / 2) + 1) + '-' + numPages}" placeholder="e.g. 1-3, 5, 8-" inputmode="text" autocapitalize="off">`}`;
  };
  draw();
  wrap.addEventListener('click', (e) => { const b = e.target.closest('#sp-mode button'); if (b) { mode = b.dataset.v; draw(); } });
  openSheet({
    title: 'Split / extract', html: wrap,
    foot: [{ label: 'Cancel' }, {
      label: 'Create', primary: true, onClick: async (sheet) => {
        let groups;
        if (mode === 'every') {
          const n = parseInt($('#sp-n', wrap).value, 10);
          if (!(n >= 1)) { toast('Enter a number of pages'); return; }
          groups = [];
          for (let i = 0; i < numPages; i += n) groups.push(Array.from({ length: Math.min(n, numPages - i) }, (_, k) => i + k));
        } else {
          groups = parseRanges($('#sp-r', wrap).value, numPages);
          if (!groups) { toast('Use ranges like 1-3, 5, 8-', { error: true }); return; }
        }
        sheet.close(true);
        const busy = progress('Creating…');
        try {
          if (mode === 'extract') {
            const merged = [].concat(...groups);
            const out = await extractPages(bytes, merged);
            busy.close();
            deliverPdf(out, `${baseName(name)} (pages).pdf`);
            return;
          }
          const files = [];
          for (let i = 0; i < groups.length; i++) {
            busy.update(i / groups.length);
            const out = await extractPages(bytes, groups[i]);
            const label = groups[i].length === 1 ? `p${groups[i][0] + 1}` : `p${groups[i][0] + 1}-${groups[i][groups[i].length - 1] + 1}`;
            files.push({ name: `${baseName(name)} (${label}).pdf`, bytes: out, mime: 'application/pdf' });
          }
          busy.close();
          await saveMany(files, `${files.length} PDF${files.length === 1 ? '' : 's'}`);
        } catch (err) { busy.close(); toast('Failed: ' + err.message, { error: true }); }
      },
    }],
  });
}

export async function saveMany(files, label) {
  toast('Choose a folder for ' + label);
  const busy = progress('Saving files…');
  try {
    const res = await Native.exportMany(files, (f) => busy.update(f));
    if (res.ok) toast(`Saved ${res.count} file${res.count === 1 ? '' : 's'}`);
    else if (res.message !== 'cancelled') toast(res.message || 'Could not save', { error: true });
  } finally { busy.close(); }
}

export async function splitCurrent() {
  const d = S.doc; if (!d) return;
  if (d.encrypted) { toast('Not available for password-protected PDFs.'); return; }
  const busy = progress('Preparing…');
  let bytes;
  try { bytes = await buildFinalBytes(); } finally { busy.close(); }
  splitSheet({ bytes, name: d.name, numPages: d.numPages });
}

export async function splitPicker() {
  const files = await Native.pickFiles({ accept: 'application/pdf,.pdf' });
  if (!files.length) return;
  try {
    const bytes = new Uint8Array(await files[0].arrayBuffer());
    const lib = await loadLib(bytes);
    splitSheet({ bytes, name: files[0].name, numPages: lib.getPageCount() });
  } catch (e) { toast('That PDF can’t be split (' + (/encrypt/i.test(e.message) ? 'password-protected' : 'invalid') + ').', { error: true }); }
}

// ======================================================================= export images
export function exportImages(src) {
  const d = src || S.doc; if (!d) return;
  const st = { fmt: 'png', scale: 2 };
  const wrap = h('<div></div>');
  const draw = () => {
    wrap.innerHTML = `<div class="hint">Saves each page as a picture into a folder you choose. This document has ${d.numPages} page${d.numPages === 1 ? '' : 's'}.</div>
      <div class="group-title" style="margin-top:0">Pages</div><input class="field" id="ei-r" type="text" value="1-${d.numPages}" autocapitalize="off">
      <div class="group-title">Format</div><div class="seg" id="ei-fmt"><button data-v="png" class="${st.fmt === 'png' ? 'on' : ''}">PNG</button><button data-v="jpeg" class="${st.fmt === 'jpeg' ? 'on' : ''}">JPG</button></div>
      <div class="group-title">Quality</div><div class="seg" id="ei-scale">${[[1.3, 'Standard'], [2, 'High'], [3, 'Maximum']].map(([v, l]) => `<button data-v="${v}" class="${st.scale === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  };
  draw();
  wrap.addEventListener('click', (e) => {
    const f = e.target.closest('#ei-fmt button'); if (f) { st.fmt = f.dataset.v; const v = $('#ei-r', wrap).value; draw(); $('#ei-r', wrap).value = v; return; }
    const s = e.target.closest('#ei-scale button'); if (s) { st.scale = +s.dataset.v; const v = $('#ei-r', wrap).value; draw(); $('#ei-r', wrap).value = v; }
  });
  openSheet({
    title: 'Export as images', html: wrap,
    foot: [{ label: 'Cancel' }, {
      label: 'Export', primary: true, onClick: async (sheet) => {
        const groups = parseRanges($('#ei-r', wrap).value, d.numPages);
        if (!groups) { toast('Use ranges like 1-3, 5', { error: true }); return; }
        const pages = [].concat(...groups);
        sheet.close(true);
        const busy = progress('Rendering pages…');
        try {
          // render from the edited view when annotations are pending
          let doc = d.pdf;
          let tmp = null;
          if (!src && (Annots.count() || (d.pdf.annotationStorage && d.pdf.annotationStorage.size))) {
            const bytes = await buildFinalBytes();
            tmp = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
            doc = tmp;
          }
          const files = [];
          const ext = st.fmt === 'png' ? 'png' : 'jpg';
          for (let i = 0; i < pages.length; i++) {
            busy.update(i / pages.length, `Page ${pages[i] + 1}`);
            const c = await renderPage(doc, pages[i] + 1, { scale: st.scale });
            files.push({ name: `${baseName(d.name)}-page-${String(pages[i] + 1).padStart(3, '0')}.${ext}`, bytes: await canvasToBytes(c, 'image/' + st.fmt, 0.92), mime: 'image/' + st.fmt });
            c.width = c.height = 1;
          }
          if (tmp) tmp.destroy();
          busy.close();
          await saveMany(files, `${files.length} image${files.length === 1 ? '' : 's'}`);
        } catch (err) { busy.close(); toast('Export failed: ' + err.message, { error: true }); }
      },
    }],
  });
}

// ======================================================================= apply-to-document tools
async function applyToDoc(fn, doneMsg) {
  const d = S.doc;
  if (d.encrypted) { toast('Not available for password-protected PDFs.'); return; }
  const busy = progress('Applying…');
  try {
    const base = await buildFinalBytes();
    const lib = await loadLib(base);
    await fn(lib, d.pdf);
    const out = await saveLib(lib);
    Annots.reset();
    await reloadBytes(out, { modified: true });
    toast(doneMsg + ' Save to keep the change.');
  } catch (e) { console.error(e); toast('Failed: ' + e.message, { error: true }); } finally { busy.close(); }
}

export function pageNumbers() {
  const d = S.doc; if (!d) return;
  const st = { format: '{n}', position: 'bottom-center', start: 1, size: 11 };
  const formats = [['{n}', '1, 2, 3'], ['Page {n}', 'Page 1'], ['Page {n} of {total}', 'Page 1 of N'], ['{n} / {total}', '1 / N']];
  const pos = [['top-left', 'Top left'], ['top-center', 'Top centre'], ['top-right', 'Top right'], ['bottom-left', 'Bottom left'], ['bottom-center', 'Bottom centre'], ['bottom-right', 'Bottom right']];
  const wrap = h('<div></div>');
  const draw = () => {
    wrap.innerHTML = `<div class="group-title" style="margin-top:0">Format</div><div class="chips">${formats.map(([v, l]) => `<button class="chip ${st.format === v ? 'on' : ''}" data-f="${v}">${l}</button>`).join('')}</div>
      <div class="group-title">Position</div><div class="chips">${pos.map(([v, l]) => `<button class="chip ${st.position === v ? 'on' : ''}" data-p="${v}">${l}</button>`).join('')}</div>
      <div class="group-title">Start at</div><input class="field" id="pn-start" type="number" value="${st.start}" min="0" style="max-width:140px">
      <div class="group-title">Size</div><div class="seg">${[9, 11, 14].map((s) => `<button data-s="${s}" class="${st.size === s ? 'on' : ''}">${s} pt</button>`).join('')}</div>`;
  };
  draw();
  wrap.addEventListener('click', (e) => {
    const f = e.target.closest('[data-f]'), p = e.target.closest('[data-p]'), s = e.target.closest('[data-s]');
    st.start = parseInt($('#pn-start', wrap).value, 10) || 1;
    if (f) st.format = f.dataset.f; else if (p) st.position = p.dataset.p; else if (s) st.size = +s.dataset.s; else return;
    draw();
  });
  openSheet({ title: 'Add page numbers', html: wrap, foot: [{ label: 'Cancel' }, { label: 'Apply', primary: true, onClick: (sheet) => { st.start = parseInt($('#pn-start', wrap).value, 10) || 1; sheet.close(true); applyToDoc((lib, js) => addPageNumbers(lib, js, { ...st, color: '#333333' }), 'Page numbers added.'); } }] });
}

export function watermark() {
  const d = S.doc; if (!d) return;
  const st = { text: 'CONFIDENTIAL', size: 64, opacity: 0.18, color: '#E5484D', angle: 45 };
  const wrap = h('<div></div>');
  wrap.innerHTML = `<input class="field" id="wm-text" type="text" value="${st.text}" placeholder="Watermark text" maxlength="40" autocapitalize="characters">
    <div class="hint" style="margin-top:-4px">Latin letters, numbers and common punctuation.</div>
    <div class="group-title">Colour</div><div id="wm-colors"></div>
    <div class="group-title">Style</div><div class="seg" id="wm-angle"><button data-v="45" class="on">Diagonal</button><button data-v="0">Horizontal</button></div>
    <div class="group-title">Opacity</div><input type="range" id="wm-op" min="5" max="60" value="18" style="width:100%">`;
  $('#wm-colors', wrap).appendChild(swatches(['#E5484D', '#2B6BFF', '#30A46C', '#111111', '#8E4EC6'], st.color, (c) => { st.color = c; }));
  wrap.addEventListener('click', (e) => { const b = e.target.closest('#wm-angle button'); if (b) { st.angle = +b.dataset.v; $$('#wm-angle button', wrap).forEach((x) => x.classList.toggle('on', x === b)); } });
  openSheet({
    title: 'Add watermark', html: wrap, foot: [{ label: 'Cancel' }, {
      label: 'Apply', primary: true, onClick: (sheet) => {
        st.text = $('#wm-text', wrap).value.trim(); st.opacity = $('#wm-op', wrap).value / 100;
        if (!st.text) { toast('Enter some text'); return; }
        sheet.close(true);
        applyToDoc((lib, js) => addWatermark(lib, js, { ...st, size: st.angle ? 64 : 56 }), 'Watermark added.');
      },
    }],
  });
}

/** Home-screen tool: pick any PDF and save its pages as pictures. */
export async function pdfToPicturesPicker() {
  const f = (await Native.pickFiles({ accept: 'application/pdf,.pdf', multiple: false }))[0];
  if (!f) return;
  const busy = progress('Opening…');
  try {
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await f.arrayBuffer()) }).promise;
    busy.close();
    exportImages({ pdf, name: f.name, numPages: pdf.numPages });
  } catch (e) { busy.close(); toast('That PDF can’t be opened' + (/password/i.test(e.name + e.message) ? ' (it is password-protected).' : '.'), { error: true }); }
}
