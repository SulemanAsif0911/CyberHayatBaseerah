// Editing UI: dock, property bar, text / signature / image sheets, selection bubble, save / share / print.
import { S, actions } from './app.js';
import * as Native from './bridge.js';
import * as Annots from './annots.js';
import { settings, saveSettings, upsertRecent, getSigs, saveSigs, saveDraft, loadDraft } from './store.js';
import { $, $$, h, ic, esc, toast, openSheet, openMenu, dialog, progress, swatches, baseName, clamp } from './ui.js';
import { readerEls, isDirty, reloadBytes, setChrome, setDockHeightVar, pdfViewer, onReader } from './viewer.js';
import { initTextEdit } from './textedit.js';
import { initExtras, openMore, extraHint } from './extras.js';
import { loadLib, saveLib, applyAnnotations, normalizeImage } from './pdfops.js';

const INK = ['#111111', '#E5484D', '#F76B15', '#FFC53D', '#30A46C', '#2B6BFF', '#8E4EC6', '#FFFFFF'];
const HL = ['#FFD60A', '#7CE38B', '#FF8FB1', '#7FB3FF', '#FFA94D'];
const SHAPES = {
  rect: ['square', 'Rectangle'], ell: ['circle', 'Ellipse'], line: ['minus', 'Line'],
  arrow: ['arrow-up-right', 'Arrow'], cover: ['rectangle-horizontal', 'Whiteout'], area: ['scan-line', 'Area highlight'],
};
let shapeTool = 'rect';
let els = {};

export function initEditor() {
  const r = readerEls().root;
  els = {
    root: r, barView: $('#rd-bar-view', r), barEdit: $('#rd-bar-edit', r), dock: $('#ed-dock', r), prop: $('#ed-prop', r), tools: $('#ed-tools', r),
    undo: $('#ed-undo', r), redo: $('#ed-redo', r), save: $('#ed-save', r), done: $('#ed-done', r), dirty: $('#rd-dirty', r), selbar: $('#rd-selbar', r), editBtn: $('#rd-edit', r),
  };
  els.editBtn.addEventListener('click', startEditing);
  els.done.addEventListener('click', exitEditing);
  els.undo.addEventListener('click', Annots.undo);
  els.redo.addEventListener('click', Annots.redo);
  els.save.addEventListener('click', () => actions.save({ mode: 'auto' }));
  els.tools.addEventListener('click', onToolClick);

  Annots.onChange((kind) => { if (kind === 'items') scheduleDraft(); refreshState(); if (kind === 'tool' || kind === 'selection' || kind === 'reset') { renderTools(); renderProp(); } else renderPropLight(); });
  Annots.hooks.editText = openTextEditor;
  initTextEdit(openTextEditor);
  Annots.hooks.pickSignature = openSignature;
  Annots.hooks.pickImage = pickImage;
  initExtras();

  document.addEventListener('selectionchange', onSelectionChange);
  els.selbar.addEventListener('pointerdown', (e) => e.preventDefault());   // keep the text selection alive
  els.selbar.addEventListener('click', onSelbarClick);

  onReader((ev, d) => {
    if (ev === 'forms') refreshState();
    if (ev === 'opened' && d && !d.isNew) {
      const dr = loadDraft(d.id);
      if (dr && dr.items && dr.items.length) { Annots.loadItems(dr.items); toast('Restored your unsaved edits', { action: 'Review', onAction: startEditing, ms: 5000 }); refreshState(); }
    } else if (ev === 'discard' && d) saveDraft(d.id, null);
  });
  actions.startEditing = startEditing;
  actions.exitEditing = exitEditing;
  actions.save = save;
  actions.share = () => exportCurrent('share');
  actions.print = () => exportCurrent('print');
  renderTools();
}

// unsaved annotations survive the app being closed or killed in the background
let draftTimer = 0;
function scheduleDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    const d = S.doc;
    if (!d || d.isNew || d.modified) return;
    const items = Annots.getItems();
    if (!items.length) { saveDraft(d.id, null); return; }
    saveDraft(d.id, { items });
  }, 1200);
}

// ======================================================================= edit mode
function startEditing() {
  const d = S.doc;
  if (!d || S.editing) return;
  if (d.encrypted) { toast('Password-protected PDFs can’t be edited. You can still view, share or save a copy.', { ms: 5000 }); return; }
  S.editing = true;
  els.root.classList.add('edit-on');
  els.barView.hidden = true; els.barEdit.hidden = false; els.dock.hidden = false;
  setChrome(true);
  Annots.setTool('select');
  renderTools(); renderProp(); refreshState();
  requestAnimationFrame(setDockHeightVar);
}

export function exitEditing() {
  if (!S.editing) return;
  S.editing = false;
  Annots.setTool('none');
  els.root.classList.remove('edit-on');
  els.barView.hidden = false; els.barEdit.hidden = true; els.dock.hidden = true;
  refreshState();
}

function refreshState() {
  const dirty = isDirty();
  els.dirty.hidden = !dirty;
  els.undo.disabled = !Annots.canUndo();
  els.redo.disabled = !Annots.canRedo();
  els.save.disabled = !dirty;
}

// ======================================================================= dock
const TOOLS = [
  ['select', 'mouse-pointer-2', 'Select'], ['edittext', 'text-cursor-input', 'Edit text'], ['hl', 'highlighter', 'Highlight'], ['ul', 'underline', 'Underline'], ['st', 'strikethrough', 'Strike'],
  ['pen', 'pen-line', 'Draw'], ['text', 'type', 'Text'], ['shape', null, null], ['sig', 'signature', 'Sign'], ['img', 'image', 'Image'], ['erase', 'eraser', 'Eraser'], ['more', 'plus', 'More'],
];

function renderTools() {
  if (!els.tools) return;
  const cur = Annots.getTool();
  els.tools.innerHTML = TOOLS.map(([id, icon, label]) => {
    if (id === 'shape') { icon = SHAPES[shapeTool][0]; label = SHAPES[shapeTool][1]; }
    const on = id === 'shape' ? !!SHAPES[cur] : cur === id;
    return `<button class="tool ${on ? 'on' : ''}" data-tool="${id}">${ic(icon)}<span>${label}</span></button>`;
  }).join('');
}

function onToolClick(e) {
  const b = e.target.closest('.tool');
  if (!b) return;
  const id = b.dataset.tool;
  if (id === 'more') { openMore(); return; }
  if (id === 'shape') {
    if (SHAPES[Annots.getTool()]) {
      openMenu(Object.entries(SHAPES).map(([k, [icon, label]]) => ({ icon, label, onClick: () => { shapeTool = k; Annots.setTool(k); renderTools(); renderProp(); } })), { up: true });
    } else Annots.setTool(shapeTool);
    return;
  }
  Annots.setTool(id);
}

// ======================================================================= property bar
function colorKey(t) { return t === 'ink' ? 'penColor' : ['hl', 'ul', 'st', 'area'].includes(t) ? 'hlColor' : t === 'text' ? 'textColor' : 'shapeColor'; }

function renderPropLight() {
  // keep controls (and slider drag) alive; only refresh the destructive-action state
}

function renderProp() {
  if (!els.prop) return;
  const sel = Annots.getSelected();
  const tool = Annots.getTool();
  const p = els.prop;
  p.innerHTML = '';
  const hint = (t) => p.appendChild(h(`<span class="lbl hint-lbl" style="font-weight:500">${esc(t)}</span>`));
  const addColors = (list, current, onPick) => p.appendChild(swatches(list, current, onPick));
  const addWidth = (label, value, min, max, onInput) => {
    p.appendChild(h(`<span class="lbl">${label}</span>`));
    const r = h(`<input type="range" min="${min}" max="${max}" step="0.5" value="${value}">`);
    r.addEventListener('input', () => onInput(parseFloat(r.value)));
    p.appendChild(r);
  };
  const addBtn = (icon, label, fn, cls = '') => { const b = h(`<button class="btn sm ${cls}">${ic(icon, 'sm')}${label ? ' ' + esc(label) : ''}</button>`); b.addEventListener('click', fn); p.appendChild(b); };

  if (sel) {
    const t = sel.t;
    if (t !== 'img' && !['redact', 'link', 'field', 'note'].includes(t)) {
      const cur = sel.t === 'cover' ? null : sel.c;
      if (t !== 'cover') {
        addColors(t === 'hl' || t === 'area' ? HL : INK, cur, (c) => { settings[colorKey(t)] = c; saveSettings(); Annots.updateItem(sel.id, { c }, { key: 'c' + sel.id }); });
      }
    }
    if (t === 'ink') addWidth('Width', sel.w, 1, 14, (v) => Annots.updateItem(sel.id, { w: v }, { key: 'w' + sel.id }));
    if (['rect', 'ell', 'line', 'arrow'].includes(t)) addWidth('Width', sel.w2, 1, 12, (v) => Annots.updateItem(sel.id, { w2: v }, { key: 'w' + sel.id }));
    if (t === 'text') addBtn('pen-line', 'Edit', () => openTextEditor(sel, false), 'primary');
    if (t === 'note') addBtn('pen-line', 'Edit', () => Annots.hooks.editNote(sel, false), 'primary');
    if (t === 'link' || t === 'field') addBtn('pen-line', 'Edit', () => Annots.hooks.shapeMade(sel, true), 'primary');
    p.appendChild(h('<span class="grow"></span>'));
    addBtn('copy', '', () => Annots.duplicateSelected());
    addBtn('trash-2', 'Delete', () => Annots.removeItem(sel.id), 'danger');
    return;
  }
  switch (tool) {
    case 'hl': case 'ul': case 'st':
      addColors(HL, settings.hlColor, (c) => { settings.hlColor = c; saveSettings(); });
      hint('Select text, then it is marked automatically.');
      break;
    case 'area':
      addColors(HL, settings.hlColor, (c) => { settings.hlColor = c; saveSettings(); });
      hint('Drag over an area to highlight it.');
      break;
    case 'pen':
      addColors(INK, settings.penColor, (c) => { settings.penColor = c; saveSettings(); });
      addWidth('Width', settings.penWidth, 1, 14, (v) => { settings.penWidth = v; saveSettings(); });
      break;
    case 'rect': case 'ell': case 'line': case 'arrow':
      addColors(INK, settings.shapeColor, (c) => { settings.shapeColor = c; saveSettings(); });
      addWidth('Width', settings.shapeWidth, 1, 12, (v) => { settings.shapeWidth = v; saveSettings(); });
      break;
    case 'cover': hint('Drag to cover content with a white box. (Covering hides content visually; it does not remove the text underneath.)'); break;
    case 'text':
      addColors(INK, settings.textColor, (c) => { settings.textColor = c; saveSettings(); });
      addWidth('Size', settings.textSize, 8, 48, (v) => { settings.textSize = Math.round(v); saveSettings(); });
      break;
    case 'edittext': hint('Tap any text on the page to change or delete it.'); break;
    case 'sig': hint('Tap on the page where the signature should go.'); addBtn('signature', 'Manage', () => openSignature(null)); break;
    case 'img': hint('Tap on the page where the picture should go.'); break;
    case 'erase': hint('Tap or drag over annotations to erase them.'); break;
    default: hint(extraHint(tool) || 'Tap an annotation to move, resize or restyle it.');
  }
}

// ======================================================================= selection bubble
let selTimer = 0, autoTimer = 0;
function onSelectionChange() {
  clearTimeout(selTimer);
  selTimer = setTimeout(updateSelBar, 140);
}

function updateSelBar() {
  const info = Annots.selectionInfo();
  if (!info || !S.doc || S.screen !== 'reader') { els.selbar.hidden = true; clearTimeout(autoTimer); return; }
  const c = settings.hlColor;
  els.selbar.innerHTML = `
    <button data-a="copy">${ic('copy', 'sm')} Copy</button>
    <button data-a="hl"><span class="sw" style="background:${c}"></span> Highlight</button>
    <button data-a="ul">${ic('underline', 'sm')}</button>
    <button data-a="st">${ic('strikethrough', 'sm')}</button>`;
  els.selbar.hidden = false;
  const t = Annots.getTool();
  clearTimeout(autoTimer);
  if (['hl', 'ul', 'st'].includes(t)) autoTimer = setTimeout(() => applyMarkup(t), 650);
}

function applyMarkup(kind) {
  if (S.doc && S.doc.encrypted) { toast('Password-protected PDFs can’t be annotated.'); return; }
  const n = Annots.markupFromSelection(kind, settings.hlColor);
  els.selbar.hidden = true;
  if (n && !S.editing) toast(kind === 'hl' ? 'Highlighted' : kind === 'ul' ? 'Underlined' : 'Struck through', { action: 'Undo', onAction: Annots.undo });
}

function onSelbarClick(e) {
  const b = e.target.closest('button');
  if (!b) return;
  const a = b.dataset.a;
  if (a === 'copy') {
    const info = Annots.selectionInfo();
    if (info) { Native.copyText(info.text); toast('Copied to clipboard'); }
    window.getSelection().removeAllRanges();
    els.selbar.hidden = true;
  } else applyMarkup(a);
}

// ======================================================================= text editor sheet
export function openTextEditor(item, isNew, { fresh = false } = {}) {
  const replacing = !!item.rm;
  if (!isNew && !fresh) Annots.beginEdit();
  let changed = isNew;
  const wrap = h(`<div>
    <textarea class="field" id="te-text" rows="4" placeholder="Type your text…" dir="auto"></textarea>
    <div class="group-title" style="margin-top:4px">Style</div>
    <div class="chips" style="margin-bottom:10px">
      <button class="chip" id="te-minus" aria-label="Smaller">${ic('chevron-down', 'sm')}</button><span class="chip" id="te-size" style="background:none;min-width:48px;justify-content:center"></span><button class="chip" id="te-plus" aria-label="Larger">${ic('chevron-up', 'sm')}</button>
      <button class="chip" data-f="bold">${ic('bold', 'sm')}</button><button class="chip" data-f="italic">${ic('italic', 'sm')}</button>
      <button class="chip" data-al="left">${ic('align-left', 'sm')}</button><button class="chip" data-al="center">${ic('align-center', 'sm')}</button><button class="chip" data-al="right">${ic('align-right', 'sm')}</button>
    </div>
    <div class="seg" id="te-font" style="margin-bottom:12px"><button data-v="helv">Sans</button><button data-v="times">Serif</button><button data-v="cour">Mono</button></div>
    <div id="te-colors"></div>
  </div>`);
  const ta = $('#te-text', wrap);
  ta.value = item.text;
  const apply = (patch) => { changed = true; Annots.updateItem(item.id, patch); };
  const sync = () => {
    const it = Annots.getItems().find((i) => i.id === item.id) || item;
    $('#te-size', wrap).textContent = Math.round(it.size) + ' pt';
    $$('[data-f]', wrap).forEach((b) => b.classList.toggle('on', !!it[b.dataset.f]));
    $$('[data-al]', wrap).forEach((b) => b.classList.toggle('on', (it.align === 'auto' ? 'left' : it.align) === b.dataset.al));
    $$('#te-font button', wrap).forEach((b) => b.classList.toggle('on', it.font === b.dataset.v));
  };
  $('#te-colors', wrap).appendChild(swatches(INK, item.c, (c) => { settings.textColor = c; saveSettings(); apply({ c }); }));
  ta.addEventListener('input', () => apply({ text: ta.value }));
  $('#te-minus', wrap).addEventListener('click', () => { const s = clamp(Math.round(cur().size) - 1, 6, 96); settings.textSize = s; saveSettings(); apply({ size: s }); sync(); });
  $('#te-plus', wrap).addEventListener('click', () => { const s = clamp(Math.round(cur().size) + 1, 6, 96); settings.textSize = s; saveSettings(); apply({ size: s }); sync(); });
  const cur = () => Annots.getItems().find((i) => i.id === item.id) || item;
  wrap.addEventListener('click', (e) => {
    const f = e.target.closest('[data-f]'); if (f) { apply({ [f.dataset.f]: !cur()[f.dataset.f] }); sync(); return; }
    const a = e.target.closest('[data-al]'); if (a) { apply({ align: a.dataset.al }); sync(); return; }
    const fo = e.target.closest('#te-font button'); if (fo) { apply({ font: fo.dataset.v }); sync(); }
  });
  let removed = false;
  const sheet = openSheet({
    title: isNew ? 'Add text' : 'Edit text', html: wrap,
    foot: [
      replacing
        ? { label: 'Delete text', danger: true, onClick: (s) => { ta.value = ''; apply({ text: '' }); s.close(true); } }
        : { label: 'Delete', danger: true, onClick: (s) => { removed = true; Annots.removeItem(item.id, { history: false }); if (isNew) Annots.discardLastUndo(); s.close(true); } },
      { label: 'Done', primary: true, onClick: (s) => s.close(true) },
    ],
    onClose: () => {
      if (removed) return;
      const it = cur();
      if (replacing) {
        const o = it.o0 || {};
        const same = it.text === it.orig && it.size === o.size && it.c === o.c && it.font === o.font && !!it.bold === !!o.bold && !!it.italic === !!o.italic;
        if (same) { if (fresh) Annots.removeItem(item.id, { history: false }); Annots.discardLastUndo(); }
        return;
      }
      if (!it.text.trim()) { Annots.removeItem(item.id, { history: false }); if (isNew) Annots.discardLastUndo(); else if (!changed) Annots.discardLastUndo(); }
      else if (!isNew && !changed) Annots.discardLastUndo();
    },
  });
  sync();
  setTimeout(() => { ta.focus(); }, 120);
  return sheet;
}

// ======================================================================= signature
function trimCanvas(c) {
  const g = c.getContext('2d');
  const { width: w, height: hh } = c;
  const d = g.getImageData(0, 0, w, hh).data;
  let x1 = w, y1 = hh, x2 = 0, y2 = 0, any = false;
  for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) {
    if (d[(y * w + x) * 4 + 3] > 8) { any = true; if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; }
  }
  if (!any) return null;
  const pad = 8;
  x1 = Math.max(0, x1 - pad); y1 = Math.max(0, y1 - pad); x2 = Math.min(w - 1, x2 + pad); y2 = Math.min(hh - 1, y2 + pad);
  const out = document.createElement('canvas');
  const k = Math.min(1, 700 / (x2 - x1 + 1));
  out.width = Math.max(1, Math.round((x2 - x1 + 1) * k)); out.height = Math.max(1, Math.round((y2 - y1 + 1) * k));
  out.getContext('2d').drawImage(c, x1, y1, x2 - x1 + 1, y2 - y1 + 1, 0, 0, out.width, out.height);
  return out;
}

function openSignature(place) {
  let sigs = getSigs();
  let color = '#111111';
  const wrap = h(`<div>
    <div id="sg-saved-wrap"></div>
    <div class="group-title">Draw a new signature</div>
    <canvas class="sigpad" id="sg-pad"></canvas>
    <div style="display:flex;gap:10px;align-items:center;margin-top:10px">
      <div class="swatches" id="sg-colors"></div><span class="grow" style="flex:1"></span>
      <button class="btn sm" id="sg-clear">Clear</button>
    </div>
  </div>`);
  const renderSaved = () => {
    const w = $('#sg-saved-wrap', wrap);
    w.innerHTML = sigs.length ? `<div class="group-title" style="margin-top:0">Saved signatures</div><div class="sig-saved">${sigs.map((s, i) => `<div class="s" data-i="${i}"><img src="${s.url}" alt="signature"><button data-del="${i}" aria-label="Delete">${ic('x')}</button></div>`).join('')}</div>` : '';
  };
  renderSaved();
  const sw = $('#sg-colors', wrap);
  ['#111111', '#C23B3B'].forEach((c, i) => { const b = h(`<button class="swatch ${i ? '' : 'on'}" style="background:${c}"></button>`); b.addEventListener('click', () => { color = c; $$('.swatch', sw).forEach((x) => x.classList.remove('on')); b.classList.add('on'); }); sw.appendChild(b); });
  const pad = $('#sg-pad', wrap);
  let sheet;
  const useSig = (s) => {
    sheet.close(true);
    if (place) Annots.placeImage({ p: place.p, cx: place.x, cy: place.y, W: place.W, H: place.H, src: s.url, w: s.w, h: s.h, kind: 'sig' });
  };
  wrap.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { sigs.splice(+del.dataset.del, 1); saveSigs(sigs); renderSaved(); return; }
    const s = e.target.closest('.sig-saved .s');
    if (s) useSig(sigs[+s.dataset.i]);
  });
  sheet = openSheet({
    title: 'Signature', html: wrap, full: false,
    foot: [{ label: 'Cancel' }, {
      label: place ? 'Use signature' : 'Save', primary: true, onClick: () => {
        const t = trimCanvas(pad);
        if (!t) { toast('Draw your signature first'); return; }
        const s = { url: t.toDataURL('image/png'), w: t.width, h: t.height };
        sigs = [s].concat(sigs).slice(0, 6); saveSigs(sigs);
        if (place) useSig(s); else { renderSaved(); toast('Signature saved'); sheet.close(true); }
      },
    }],
  });
  // pad drawing
  requestAnimationFrame(() => {
    const dpr = window.devicePixelRatio || 1;
    pad.width = pad.clientWidth * dpr; pad.height = pad.clientHeight * dpr;
    const g = pad.getContext('2d');
    g.scale(dpr, dpr); g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = 3;
    let last = null, mid = null;
    pad.addEventListener('pointerdown', (e) => { pad.setPointerCapture(e.pointerId); const r = pad.getBoundingClientRect(); last = { x: e.clientX - r.left, y: e.clientY - r.top }; mid = last; g.strokeStyle = color; g.fillStyle = color; g.beginPath(); g.arc(last.x, last.y, 1.5, 0, 7); g.fill(); });
    pad.addEventListener('pointermove', (e) => {
      if (!last) return;
      const r = pad.getBoundingClientRect(); const p = { x: e.clientX - r.left, y: e.clientY - r.top };
      const m = { x: (last.x + p.x) / 2, y: (last.y + p.y) / 2 };
      g.beginPath(); g.moveTo(mid.x, mid.y); g.quadraticCurveTo(last.x, last.y, m.x, m.y); g.stroke();
      last = p; mid = m;
    });
    const up = () => { last = null; };
    pad.addEventListener('pointerup', up); pad.addEventListener('pointercancel', up);
    $('#sg-clear', wrap).addEventListener('click', () => { g.clearRect(0, 0, pad.clientWidth, pad.clientHeight); });
  });
}

// ======================================================================= image
async function pickImage(place) {
  const files = await Native.pickFiles({ accept: 'image/*', multiple: false });
  if (!files.length) return;
  try {
    const im = await normalizeImage(files[0], 1800);
    Annots.placeImage({ p: place.p, cx: place.x, cy: place.y, W: place.W, H: place.H, src: im.url, w: im.w, h: im.h, kind: 'img' });
  } catch (e) { toast('That image could not be read.', { error: true }); }
}

// ======================================================================= saving / sharing
export async function buildFinalBytes() {
  const d = S.doc;
  if (d.encrypted) return d.bytes;
  const forms = d.pdf.annotationStorage && d.pdf.annotationStorage.size > 0;
  const items = Annots.getItems();
  if (!forms && !items.length) return d.bytes;
  const base = forms ? await d.pdf.saveDocument() : d.bytes;
  const lib = await loadLib(base);
  await applyAnnotations(lib, d.pdf, items);
  return saveLib(lib);
}

const suggestName = (suffix) => {
  const b = baseName(S.doc.name);
  return (suffix ? `${b} (${suffix})` : b) + '.pdf';
};

async function save({ mode = 'auto' } = {}) {
  const d = S.doc;
  if (!d) return false;
  const busy = progress('Saving…');
  try {
    const dirty = isDirty();
    busy.update(0.05, 'Applying changes…');
    const bytes = await buildFinalBytes();
    let target = mode;
    if (mode === 'auto') target = d.uri && d.writable && !d.isNew ? 'overwrite' : 'saveas';
    const name = d.isNew ? suggestName('') : target === 'saveas' ? suggestName(dirty ? 'edited' : 'copy') : d.name;
    busy.update(0.15, 'Writing file…');
    let res = await Native.exportFile(bytes, { mode: target, name, docId: d.id, uri: d.uri, onProgress: (f) => busy.update(0.15 + f * 0.8) });
    if (!res.ok && res.fallback === 'saveas') {
      busy.close();
      toast('Can’t write to the original file — choose where to save a copy.');
      const b2 = progress('Saving…');
      try { res = await Native.exportFile(bytes, { mode: 'saveas', name: suggestName(dirty ? 'edited' : 'copy'), docId: d.id }); } finally { b2.close(); }
    }
    if (!res.ok) {
      if (res.message !== 'cancelled') toast('Could not save: ' + (res.message || 'unknown error'), { error: true, ms: 5000 });
      return false;
    }
    if (res.mode === 'saveas') {
      if (res.uri !== undefined) d.uri = res.uri;
      d.writable = !!res.writable;
      if (res.name) { d.name = res.name; $('#rd-title', els.root).textContent = d.name; }
      d.isNew = false;
    }
    // the file on disk is now authoritative: show it (annotations are baked in)
    Annots.reset();
    await reloadBytes(bytes, { modified: false });
    if (S.editing) { Annots.setTool('select'); }
    if (!d.isNew) upsertRecent({ id: d.id, name: d.name, size: bytes.length, uri: d.uri, writable: d.writable, opened: Date.now(), pages: d.numPages, thumb: undefined });
    toast(res.mode === 'overwrite' ? 'Saved' : 'Saved as ' + d.name);
    refreshState();
    return true;
  } catch (e) {
    console.error(e);
    toast('Could not save: ' + (e.message || e), { error: true, ms: 5000 });
    return false;
  } finally {
    busy.close();
  }
}

async function exportCurrent(mode) {
  const d = S.doc;
  if (!d) return;
  const busy = progress(mode === 'print' ? 'Preparing…' : 'Preparing to share…');
  try {
    const bytes = await buildFinalBytes();
    const res = await Native.exportFile(bytes, { mode, name: d.name.toLowerCase().endsWith('.pdf') ? d.name : d.name + '.pdf', onProgress: (f) => busy.update(f) });
    if (!res.ok && res.message !== 'cancelled') toast((mode === 'print' ? 'Could not print: ' : 'Could not share: ') + (res.message || ''), { error: true });
  } catch (e) {
    toast('Failed: ' + (e.message || e), { error: true });
  } finally { busy.close(); }
}
