// Page organizer: rotate, delete, duplicate, reorder, insert (blank / PDF / images), extract.
import { S, actions, show } from './app.js';
import * as Native from './bridge.js';
import * as Annots from './annots.js';
import { $, $$, h, ic, esc, toast, openSheet, openMenu, progress, confirmDialog, baseName } from './ui.js';
import { reloadBytes, isDirty } from './viewer.js';
import { buildFinalBytes } from './editor.js';
import { loadLib, buildFromPlan, normalizeImage, renderPage, extractPages } from './pdfops.js';
import { deliverPdf } from './tools.js';

const pdfjsLib = window.pdfjsLib;
let plan = [], sources = {}, libs = {}, sel = new Set(), uid = 0, root, grid, bar, io, queue = [], busy = false, gen = 0;

const entry = (o) => Object.assign({ key: ++uid, rot: 0 }, o);

export async function openOrganize() {
  const d = S.doc;
  if (!d) return;
  if (d.encrypted) { toast('Not available for password-protected PDFs.'); return; }
  if (isDirty()) {
    const busyDlg = progress('Applying changes…');
    try { const bytes = await buildFinalBytes(); Annots.reset(); await reloadBytes(bytes, { modified: true }); } finally { busyDlg.close(); }
  }
  sources = { main: { pdf: S.doc.pdf, bytes: S.doc.bytes } };
  libs = {};
  plan = Array.from({ length: S.doc.numPages }, (_, i) => entry({ src: 'main', idx: i }));
  sel = new Set();
  root = document.getElementById('screen-organize');
  root.innerHTML = `
    <div class="appbar"><button class="icon-btn" id="og-back" aria-label="Cancel">${ic('x')}</button><div class="title">Organize pages<small id="og-sub"></small></div>
      <button class="btn primary sm" id="og-done" style="margin:0 8px">Done</button></div>
    <div class="org-grid" id="og-grid"></div>
    <div class="org-bar" id="og-bar"></div>`;
  grid = $('#og-grid', root); bar = $('#og-bar', root);
  $('#og-back', root).addEventListener('click', cancel);
  $('#og-done', root).addEventListener('click', apply);
  grid.addEventListener('click', onGridClick);
  bar.addEventListener('click', onBar);
  show('organize');
  render();
}

const changed = () => plan.length !== S.doc.numPages || plan.some((e, i) => e.src !== 'main' || e.idx !== i || e.rot);

async function cancel() {
  if (changed() && !(await confirmDialog('Discard changes?', 'Your page changes will be lost.', 'Discard', true))) return;
  leave();
}
function leave() { gen++; show('reader'); }
export const organizeBack = () => { if (document.getElementById('screen-organize') && !document.getElementById('screen-organize').hidden) { cancel(); return true; } return false; };

async function getLib(src) {
  if (!libs[src]) libs[src] = await loadLib(sources[src].bytes);
  return libs[src];
}

async function apply() {
  if (!changed()) { leave(); return; }
  if (!plan.length) { toast('A document needs at least one page.'); return; }
  const b = progress('Applying…');
  try {
    const out = await buildFromPlan(plan, getLib, (p) => b.update(p));
    Annots.reset();
    await reloadBytes(out, { modified: true, keepView: false });
    leave();
    toast('Pages updated. Save to keep the change.');
  } catch (e) { console.error(e); toast('Failed: ' + e.message, { error: true }); } finally { b.close(); }
}

// ---- rendering --------------------------------------------------------------------------------
function render() {
  gen++;
  const g = gen;
  queue = [];
  if (io) io.disconnect();
  grid.innerHTML = plan.map((e, i) => `<div class="org-item ${sel.has(e.key) ? 'sel' : ''}" data-k="${e.key}"><div class="pg" data-k="${e.key}"></div><div class="chk">${ic('check')}</div><span>${i + 1}</span></div>`).join('');
  $('#og-sub', root).textContent = `${plan.length} page${plan.length === 1 ? '' : 's'}${sel.size ? ' · ' + sel.size + ' selected' : ''}`;
  io = new IntersectionObserver((entries) => {
    entries.forEach((en) => { if (en.isIntersecting && !en.target.dataset.done) { en.target.dataset.done = '1'; queue.push(en.target); } });
    pump(g);
  }, { root: grid, rootMargin: '400px' });
  $$('.pg', grid).forEach((el) => io.observe(el));
  renderBar();
}

async function pump(g) {
  if (busy) return; busy = true;
  while (queue.length && g === gen) {
    const el = queue.shift();
    const e = plan.find((x) => x.key === +el.dataset.k);
    if (!e) continue;
    try { el.appendChild(await thumb(e)); } catch (err) { /* ignore */ }
  }
  busy = false;
  if (g !== gen && queue.length) pump(gen);
}

async function thumb(e) {
  const W = 220;
  if (e.blank) {
    const c = document.createElement('canvas'); const r = e.blank.h / e.blank.w;
    const rot = (e.rot || 0) % 180;
    c.width = rot ? W * r : W; c.height = rot ? W : W * r;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    return c;
  }
  if (e.img) {
    const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = e.img.url; });
    const rot = (e.rot || 0) % 360;
    const swap = rot % 180 !== 0;
    const k = W / (swap ? im.height : im.width);
    const c = document.createElement('canvas'); c.width = Math.round((swap ? im.height : im.width) * k); c.height = Math.round((swap ? im.width : im.height) * k);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.translate(c.width / 2, c.height / 2); g.rotate((rot * Math.PI) / 180); g.drawImage(im, -im.width * k / 2, -im.height * k / 2, im.width * k, im.height * k);
    return c;
  }
  const pdf = sources[e.src].pdf;
  const page = await pdf.getPage(e.idx + 1);
  return renderPage(pdf, e.idx + 1, { width: W, rotation: (((page.rotate + e.rot) % 360) + 360) % 360 });
}

function renderBar() {
  const none = sel.size === 0;
  const t = (id, icon, label, dis) => `<button class="tool" data-a="${id}" ${dis ? 'disabled' : ''}>${ic(icon)}<span>${label}</span></button>`;
  bar.innerHTML = t('all', 'check-check', sel.size === plan.length ? 'None' : 'All', false) + t('rl', 'rotate-ccw', 'Rotate L', none) + t('rr', 'rotate-cw', 'Rotate R', none)
    + t('dup', 'copy-plus', 'Duplicate', none) + t('left', 'arrow-left', 'Earlier', none) + t('right', 'arrow-right', 'Later', none)
    + t('del', 'trash-2', 'Delete', none) + t('ext', 'file-output', 'Extract', none) + t('ins', 'file-plus', 'Insert', false);
}

function onGridClick(e) {
  const it = e.target.closest('.org-item');
  if (!it) return;
  const k = +it.dataset.k;
  if (sel.has(k)) sel.delete(k); else sel.add(k);
  it.classList.toggle('sel', sel.has(k));
  $('#og-sub', root).textContent = `${plan.length} page${plan.length === 1 ? '' : 's'}${sel.size ? ' · ' + sel.size + ' selected' : ''}`;
  renderBar();
}

const selIdx = () => plan.map((e, i) => (sel.has(e.key) ? i : -1)).filter((i) => i >= 0);

async function onBar(e) {
  const b = e.target.closest('[data-a]');
  if (!b) return;
  const a = b.dataset.a;
  const idx = selIdx();
  if (a === 'all') { if (sel.size === plan.length) sel.clear(); else plan.forEach((p) => sel.add(p.key)); render(); return; }
  if (a === 'rl' || a === 'rr') { plan.forEach((p) => { if (sel.has(p.key)) p.rot = (((p.rot + (a === 'rr' ? 90 : -90)) % 360) + 360) % 360; }); render(); return; }
  if (a === 'dup') {
    const out = [];
    plan.forEach((p) => { out.push(p); if (sel.has(p.key)) out.push(entry({ ...p, key: undefined })); });
    plan = out; render(); return;
  }
  if (a === 'del') {
    if (idx.length >= plan.length) { toast('A document needs at least one page.'); return; }
    plan = plan.filter((p) => !sel.has(p.key)); sel.clear(); render(); return;
  }
  if (a === 'left' || a === 'right') {
    const d = a === 'left' ? -1 : 1;
    const order = d < 0 ? idx : idx.slice().reverse();
    for (const i of order) { const j = i + d; if (j < 0 || j >= plan.length || sel.has(plan[j].key)) continue; [plan[i], plan[j]] = [plan[j], plan[i]]; }
    render(); return;
  }
  if (a === 'ext') {
    const bz = progress('Extracting…');
    try {
      const out = await buildFromPlan(idx.map((i) => plan[i]), getLib);
      bz.close();
      deliverPdf(out, `${baseName(S.doc.name)} (selection).pdf`);
    } catch (err) { bz.close(); toast('Failed: ' + err.message, { error: true }); }
    return;
  }
  if (a === 'ins') {
    const at = idx.length ? idx[idx.length - 1] + 1 : plan.length;
    openMenu([
      { icon: 'file', label: 'Blank page', onClick: () => insertBlank(at) },
      { icon: 'files', label: 'Pages from another PDF', onClick: () => insertPdf(at) },
      { icon: 'images', label: 'Pictures as pages', onClick: () => insertImages(at) },
    ], { up: true });
  }
}

async function insertBlank(at) {
  const ref = plan[Math.max(0, Math.min(plan.length - 1, at - 1))];
  let w = 595.28, hh = 841.89;
  try { if (ref && !ref.blank && !ref.img) { const v = (await sources[ref.src].pdf.getPage(ref.idx + 1)).getViewport({ scale: 1 }); w = v.width; hh = v.height; } else if (ref && ref.blank) { w = ref.blank.w; hh = ref.blank.h; } } catch (e) { /* default */ }
  plan.splice(at, 0, entry({ blank: { w, h: hh } }));
  render();
}

async function insertPdf(at) {
  const files = await Native.pickFiles({ accept: 'application/pdf,.pdf', multiple: true });
  if (!files.length) return;
  const b = progress('Reading…');
  try {
    let pos = at;
    for (const f of files) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
        await loadLib(bytes);   // make sure pdf-lib can read it too
        const key = 'x' + (++uid);
        sources[key] = { pdf, bytes };
        for (let i = 0; i < pdf.numPages; i++) plan.splice(pos++, 0, entry({ src: key, idx: i }));
      } catch (e) { toast(`“${f.name}” can’t be inserted.`, { error: true }); }
    }
  } finally { b.close(); }
  render();
}

async function insertImages(at) {
  const files = await Native.pickFiles({ accept: 'image/*', multiple: true });
  if (!files.length) return;
  const b = progress('Reading…');
  try {
    let pos = at;
    for (const f of files) { try { plan.splice(pos++, 0, entry({ img: await normalizeImage(f, 2400) })); } catch (e) { toast(`“${f.name}” can’t be read.`, { error: true }); } }
  } finally { b.close(); }
  render();
}
