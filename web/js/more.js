// Protect / unlock / compress screens and sheets.
import { S, actions } from './app.js';
import * as Native from './bridge.js';
import { $, h, ic, esc, toast, openSheet, progress, fmtSize, baseName } from './ui.js';
import { protectPdf, unlockPdf, compressImages, compressRaster } from './secure.js';
import { deliverFile } from './tools.js';
import { reloadBytes } from './viewer.js';

async function pickPdf() {
  const f = (await Native.pickFiles({ accept: 'application/pdf,.pdf', multiple: false }))[0];
  return f ? { bytes: new Uint8Array(await f.arrayBuffer()), name: f.name } : null;
}

export function protectSheet(bytes, name, { password } = {}) {
  const opt = { allowPrint: true, allowCopy: true, allowEdit: false };
  const wrap = h(`<div>
    <div class="hint">Anyone opening the file will need this password. If you forget it, the file cannot be recovered.</div>
    <input class="field" id="pw1" type="password" placeholder="Password" autocomplete="new-password" style="margin-bottom:8px">
    <input class="field" id="pw2" type="password" placeholder="Repeat password" autocomplete="new-password">
    <div class="group-title">Allow others to</div>
    <button class="row" data-k="allowPrint"><span class="grow">Print</span><span class="switch on"></span></button>
    <button class="row" data-k="allowCopy"><span class="grow">Copy text</span><span class="switch on"></span></button>
    <button class="row" data-k="allowEdit"><span class="grow">Edit and annotate</span><span class="switch"></span></button></div>`);
  wrap.addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (!b) return; opt[b.dataset.k] = !opt[b.dataset.k]; $('.switch', b).classList.toggle('on', opt[b.dataset.k]); });
  openSheet({ title: 'Protect with password', html: wrap, foot: [{ label: 'Cancel' }, { label: 'Protect', primary: true, onClick: async (sheet) => {
    const a = $('#pw1', wrap).value, b = $('#pw2', wrap).value;
    if (a.length < 4) { toast('Use at least 4 characters.'); return; }
    if (a !== b) { toast('The passwords do not match.', { error: true }); return; }
    sheet.close(true);
    const busy = progress('Protecting…');
    try {
      const out = await protectPdf(bytes, { userPassword: a, password, ...opt });
      busy.close();
      deliverFile(out, baseName(name) + ' (protected).pdf', 'application/pdf');
    } catch (e) { busy.close(); console.error(e); toast('Could not protect this file: ' + (e.message || e), { error: true, ms: 5000 }); }
  } }] });
}

/** Removes the password of the open document (the password is known because it was opened). */
export async function unlockCurrent() {
  const d = S.doc;
  if (!d) return;
  if (!d.encrypted) { toast('This PDF has no password.'); return; }
  const busy = progress('Removing password…');
  try {
    const out = await unlockPdf(d.bytes, d.password);
    d.encrypted = false; d.password = undefined;
    busy.close();
    await reloadBytes(out, { modified: true });
    toast('Password removed — save the file to keep it unlocked', { ms: 4500 });
  } catch (e) { busy.close(); console.error(e); toast('Could not remove the password: ' + (e.message || e), { error: true }); }
}

export function compressSheet(bytes, name, { onDone } = {}) {
  let level = 'balanced';
  const wrap = h('<div></div>');
  const draw = () => {
    wrap.innerHTML = `<div class="hint">Current size: <b>${fmtSize(bytes.length)}</b></div>
      <button class="row" data-l="balanced">${ic(level === 'balanced' ? 'check-check' : 'file')}<span class="grow">Balanced<div class="sub">Shrinks the pictures, text stays sharp and selectable.</div></span></button>
      <button class="row" data-l="small">${ic(level === 'small' ? 'check-check' : 'file')}<span class="grow">Smaller<div class="sub">Stronger picture compression.</div></span></button>
      <button class="row" data-l="extreme">${ic(level === 'extreme' ? 'check-check' : 'file')}<span class="grow">Smallest<div class="sub">Turns every page into a picture. Text is no longer selectable until you run OCR.</div></span></button>`;
  };
  draw();
  wrap.addEventListener('click', (e) => { const b = e.target.closest('[data-l]'); if (b) { level = b.dataset.l; draw(); } });
  openSheet({ title: 'Compress PDF', html: wrap, foot: [{ label: 'Cancel' }, { label: 'Compress', primary: true, onClick: async (sheet) => {
    sheet.close(true);
    const busy = progress('Compressing…');
    try {
      const r = level === 'extreme' ? { bytes: await compressRaster(bytes, { onProgress: (f) => busy.update(f) }) } : await compressImages(bytes, { level, onProgress: (f) => busy.update(f) });
      busy.close();
      if (r.bytes.length >= bytes.length * 0.97) { toast('This file is already well compressed.', { ms: 4000 }); return; }
      toast(`${fmtSize(bytes.length)} → ${fmtSize(r.bytes.length)}  (−${Math.round((1 - r.bytes.length / bytes.length) * 100)}%)`, { ms: 4500 });
      if (onDone) onDone(r.bytes); else deliverFile(r.bytes, baseName(name) + ' (compressed).pdf', 'application/pdf');
    } catch (e) { busy.close(); console.error(e); toast('Could not compress: ' + (e.message || e), { error: true, ms: 5000 }); }
  } }] });
}

export async function protectPicker() { const p = await pickPdf(); if (p) protectSheet(p.bytes, p.name); }
export async function compressPicker() { const p = await pickPdf(); if (p) compressSheet(p.bytes, p.name); }
void actions; void esc;
