// Editor extras: redaction, links, form fields, sticky notes, stamps, date / initials, flatten forms.
import { S } from './app.js';
import * as Annots from './annots.js';
import { settings, saveSettings } from './store.js';
import { $, $$, h, ic, esc, toast, openSheet, openMenu, promptDialog, dialog, progress } from './ui.js';
import { pdfViewer, reloadBytes } from './viewer.js';
import { loadLib, saveLib } from './pdfops.js';

let pending = null;      // {kind:'img'|'text', ...} waiting for a tap on the page

// ------------------------------------------------------------------------------------------- menu
export function openMore() {
  openMenu([
    { icon: 'eye-off', label: 'Redact area', onClick: () => Annots.setTool('redact') },
    { icon: 'text-search', label: 'Find & redact text', onClick: findAndRedact },
    { hr: true },
    { icon: 'link', label: 'Add link', onClick: () => Annots.setTool('link') },
    { icon: 'text-cursor-input', label: 'Add form field', onClick: () => Annots.setTool('field') },
    { icon: 'sticky-note', label: 'Sticky note', onClick: () => Annots.setTool('note') },
    { hr: true },
    { icon: 'type', label: 'Fill a flat form (type anywhere)', onClick: () => { settings.textSize = Math.min(settings.textSize || 16, 11); Annots.setTool('text'); } },
    { icon: 'stamp', label: 'Stamp…', onClick: openStamps },
    { icon: 'clock', label: 'Insert today’s date', onClick: insertDate },
    { icon: 'signature', label: 'Insert initials', onClick: insertInitials },
    { hr: true },
    { icon: 'square-check-big', label: 'Flatten form fields', onClick: flattenForms },
  ], { up: true });
}

export function extraHint(tool) {
  return ({
    redact: 'Drag over what to remove. The text underneath is deleted for good when you save.',
    link: 'Drag a box where the link should be.',
    field: 'Drag a box where the fillable field should be.',
    note: 'Tap where the note should go.',
    stamp: pending ? 'Tap on the page to place it.' : 'Choose a stamp first.',
  })[tool] || null;
}

export function initExtras() {
  Annots.hooks.shapeMade = linkOrField;
  Annots.hooks.editNote = editNote;
  Annots.hooks.pickStamp = place;
}

function place(pt) {
  const p = pending; if (!p) return;
  pending = null;
  if (p.kind === 'img') Annots.placeImage({ p: pt.p, cx: pt.x, cy: pt.y, W: pt.W, H: pt.H, src: p.url, w: p.w, h: p.h, kind: 'stamp' });
  else {
    const size = p.size, w = Math.max(30, p.text.length * size * 0.62 + 8);
    const it = Annots.addItem({ t: 'text', p: pt.p, x: Math.max(4, Math.min(pt.x - w / 2, pt.W - w - 4)), y: Math.max(4, pt.y - size * 0.65), w, h: size * 1.35, text: p.text, size, c: p.c || '#111111', font: 'helv', bold: !!p.bold, italic: false, align: 'left' }, { select: false });
    Annots.setTool('select'); Annots.select(it.id);
  }
}

// ------------------------------------------------------------------------------------------- stamps
const STAMPS = [
  ['APPROVED', '#1E8E3E'], ['REJECTED', '#D93025'], ['DRAFT', '#5F6368'], ['PAID', '#1E8E3E'], ['CONFIDENTIAL', '#D93025'],
  ['FOR REVIEW', '#E37400'], ['COMPLETED', '#1A73E8'], ['URGENT', '#D93025'], ['VOID', '#D93025'], ['COPY', '#5F6368'],
  ['✓', '#1E8E3E'], ['✗', '#D93025'],
];

export function renderStamp(text, color) {
  const pad = text.length > 1 ? 22 : 8, fs = text.length > 1 ? 84 : 120;
  const m = document.createElement('canvas').getContext('2d');
  m.font = `800 ${fs}px Inter, Helvetica, Arial, sans-serif`;
  const tw = m.measureText(text).width + text.length * 6;
  const w = Math.ceil(tw + pad * 2 + 16), hh = fs + pad * 2 + 4;
  const rot = -0.14, W = Math.ceil(w * Math.cos(-rot) + hh * Math.sin(-rot)) + 10, H = Math.ceil(hh * Math.cos(-rot) + w * Math.sin(-rot)) + 10;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.translate(W / 2, H / 2); g.rotate(rot);
  g.strokeStyle = color; g.fillStyle = color; g.globalAlpha = 0.92;
  if (text.length > 1) {
  g.lineWidth = 8; g.beginPath(); g.roundRect ? g.roundRect(-w / 2, -hh / 2, w, hh, 18) : g.rect(-w / 2, -hh / 2, w, hh); g.stroke();
  g.lineWidth = 3; g.beginPath(); g.roundRect ? g.roundRect(-w / 2 + 11, -hh / 2 + 11, w - 22, hh - 22, 10) : g.rect(-w / 2 + 11, -hh / 2 + 11, w - 22, hh - 22); g.stroke();
  }
  g.font = `800 ${fs}px Inter, Helvetica, Arial, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  if ('letterSpacing' in g) g.letterSpacing = '6px';
  g.fillText(text, 3, 4);
  return { url: c.toDataURL('image/png'), w: W, h: H };
}

function openStamps() {
  const wrap = h(`<div><div class="stamp-grid">${STAMPS.map(([t, c], i) => `<button class="stamp-opt" data-i="${i}"><img alt="${esc(t)}" src="${renderStamp(t, c).url}"></button>`).join('')}</div>
    <div class="group-title">Your own text</div><input class="field" id="st-own" placeholder="e.g. RECEIVED" maxlength="24" dir="auto"></div>`);
  const sheet = openSheet({ title: 'Choose a stamp', html: wrap, foot: [{ label: 'Use my text', onClick: () => { const t = $('#st-own', wrap).value.trim().toUpperCase(); if (t) use(t, '#1A73E8'); } }] });
  const use = (t, c) => { sheet.close(true); pending = Object.assign({ kind: 'img' }, renderStamp(t, c)); Annots.setTool('stamp'); toast('Tap on the page to place the stamp'); };
  wrap.addEventListener('click', (e) => { const b = e.target.closest('.stamp-opt'); if (b) { const [t, c] = STAMPS[+b.dataset.i]; use(t, c); } });
}

function insertDate() {
  const d = new Date(), t = d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
  pending = { kind: 'text', text: t, size: 12 };
  Annots.setTool('stamp'); toast('Tap on the page to place the date');
}

async function insertInitials() {
  let ini = settings.initials;
  if (!ini) {
    const v = await promptDialog('Your initials', '', { message: 'Saved on this device so you can stamp them in one tap.', ok: 'Save', placeholder: 'e.g. SA', maxlength: 5 });
    if (!v || !v.trim()) return;
    ini = settings.initials = v.trim().toUpperCase().slice(0, 5); saveSettings();
  }
  pending = { kind: 'text', text: ini, size: 20, bold: true, c: '#C23B3B' };
  Annots.setTool('stamp'); toast('Tap on the page to place your initials');
}

// ------------------------------------------------------------------------------------------- notes
function editNote(it, isNew) {
  if (!isNew) Annots.beginEdit();
  const wrap = h(`<div><textarea class="field" id="nt-text" rows="5" placeholder="Write your comment…" dir="auto"></textarea></div>`);
  const ta = $('#nt-text', wrap); ta.value = it.text || '';
  let removed = false;
  openSheet({
    title: 'Sticky note', html: wrap,
    foot: [{ label: 'Delete', danger: true, onClick: (s) => { removed = true; Annots.removeItem(it.id, { history: false }); if (isNew) Annots.discardLastUndo(); s.close(true); } }, { label: 'Done', primary: true }],
    onClose: () => {
      if (removed) return;
      const text = ta.value.trim();
      if (!text) { Annots.removeItem(it.id, { history: false }); if (isNew) Annots.discardLastUndo(); return; }
      Annots.updateItem(it.id, { text });
    },
  });
  setTimeout(() => ta.focus(), 120);
}

// ------------------------------------------------------------------------------------------- links & fields
function linkOrField(it, editing) {
  if (!editing) { /* freshly drawn */ }
  const isLink = it.t === 'link';
  const wrap = h(isLink ? `<div>
      <div class="seg" id="lk-kind" style="margin-bottom:12px"><button data-v="url">Web address</button><button data-v="page">Page in this file</button></div>
      <input class="field" id="lk-val" inputmode="url" placeholder="https://example.com" dir="ltr">
    </div>` : `<div>
      <div class="seg" id="fd-kind" style="margin-bottom:12px"><button data-v="text">Text field</button><button data-v="check">Checkbox</button></div>
      <input class="field" id="fd-name" placeholder="Field name (optional)">
    </div>`);
  let kind = isLink ? (it.page ? 'page' : 'url') : (it.kind || 'text'), removed = false, saved = false;
  const segSel = (id) => $(id, wrap);
  const paint = () => {
    $$(`${isLink ? '#lk-kind' : '#fd-kind'} button`, wrap).forEach((b) => b.classList.toggle('on', b.dataset.v === kind));
    if (isLink) { const v = $('#lk-val', wrap); v.placeholder = kind === 'url' ? 'https://example.com' : 'Page number'; v.inputMode = kind === 'url' ? 'url' : 'numeric'; }
  };
  segSel(isLink ? '#lk-kind' : '#fd-kind').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { kind = b.dataset.v; paint(); } });
  if (isLink) $('#lk-val', wrap).value = it.url || (it.page ? String(it.page) : '');
  else $('#fd-name', wrap).value = it.name || '';
  paint();
  const commit = () => {
    if (isLink) {
      const v = $('#lk-val', wrap).value.trim();
      if (!v) return false;
      if (kind === 'url') Annots.updateItem(it.id, { url: /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : 'https://' + v, page: 0 });
      else { const n = parseInt(v, 10); if (!(n >= 1 && n <= (S.doc ? S.doc.numPages : 1))) { toast('Enter a page between 1 and ' + (S.doc ? S.doc.numPages : 1), { error: true }); return null; } Annots.updateItem(it.id, { page: n, url: '' }); }
    } else {
      const nm = $('#fd-name', wrap).value.trim().replace(/[^\w.-]+/g, '_');
      Annots.updateItem(it.id, { kind, name: nm || (kind === 'check' ? 'checkbox' : 'field') });
    }
    return true;
  };
  const sheet = openSheet({
    title: isLink ? 'Link' : 'Form field', html: wrap,
    foot: [{ label: 'Remove', danger: true, onClick: (s) => { removed = true; Annots.removeItem(it.id, { history: false }); if (!editing) Annots.discardLastUndo(); s.close(true); } },
      { label: 'Done', primary: true, onClick: (s) => { const r = commit(); if (r === null) return; if (r) { saved = true; s.close(true); } else toast('Enter an address first', { error: true }); } }],
    onClose: () => { if (!removed && !saved) { if (!editing) { Annots.removeItem(it.id, { history: false }); Annots.discardLastUndo(); } } },
  });
  void sheet;
}

// ------------------------------------------------------------------------------------------- find & redact
async function findAndRedact() {
  const d = S.doc; if (!d) return;
  const q = await promptDialog('Find & redact', '', { message: 'Every match in the document is covered and its text removed when you save.', ok: 'Find', placeholder: 'Word, number or phrase' });
  if (!q || !q.trim()) return;
  const busy = progress('Searching…');
  let n = 0;
  try {
    for (let i = 0; i < d.numPages; i++) {
      busy.update(i / d.numPages);
      const pg = await d.pdf.getPage(i + 1);
      const found = await pg.find(q.trim());
      const pv = pdfViewer.getPageView(i);
      const vp = pg.getViewport({ scale: 1, rotation: pv && pv.viewport ? pv.viewport.rotation : pg.rotate });
      for (const rects of found) for (const r of rects) {
        const [x0, y0] = vp.convertToViewportPoint(r.l, r.b), [x1, y1] = vp.convertToViewportPoint(r.r, r.t);
        const x = Math.min(x0, x1) - 1.5, y = Math.min(y0, y1) - 1.5, w = Math.abs(x1 - x0) + 3, hh = Math.abs(y1 - y0) + 3;
        Annots.addItem({ t: 'redact', p: i, x, y, w, h: hh, c: '#000000' }, { select: false, history: n === 0 });
        n++;
      }
    }
  } finally { busy.close(); }
  toast(n ? `${n} match${n === 1 ? '' : 'es'} marked for redaction` : 'No matches found', { error: !n });
}

// ------------------------------------------------------------------------------------------- flatten
async function flattenForms() {
  const d = S.doc; if (!d) return;
  if (d.encrypted) { toast('Remove the password first.', { error: true }); return; }
  const busy = progress('Flattening…');
  try {
    let base = d.bytes;
    if (d.pdf.annotationStorage.size) base = await d.pdf.saveDocument();
    const lib = await loadLib(base);
    const form = lib.getForm();
    if (!form.getFields().length) { busy.close(); toast('This document has no form fields.'); return; }
    form.flatten();
    const out = await saveLib(lib);
    busy.close();
    await reloadBytes(out, { modified: true });
    toast('Form fields flattened');
  } catch (e) { busy.close(); console.error(e); toast('Could not flatten: ' + e.message, { error: true }); }
}
