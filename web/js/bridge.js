// Thin wrapper over the Android bridge, with a browser fallback so the UI can be developed/tested anywhere.
const A = window.AndroidNative || null;
export const isApp = !!A;
export const on = (ev, fn) => window.__native.on(ev, fn);

let pendingExport = null;
on('exportResult', (r) => {
  if (pendingExport) { const p = pendingExport; pendingExport = null; p(r); }
});

const tick = () => new Promise((r) => setTimeout(r, 0));

function toBase64(u8) {
  let s = '';
  const step = 0x8000;
  for (let i = 0; i < u8.length; i += step) s += String.fromCharCode.apply(null, u8.subarray(i, i + step));
  return btoa(s);
}

export function info() {
  try { return A ? JSON.parse(A.info()) : { version: '1.2.0', sdk: 0, model: 'browser' }; } catch (e) { return {}; }
}

export function takePending() {
  if (!A) return null;
  try { const s = A.takePendingDoc(); return s ? JSON.parse(s) : null; } catch (e) { return null; }
}

/** Opens the system document picker; the chosen file arrives through the 'docOpened' event. */
export function pickPdf() {
  if (A) { A.pickPdf(); return; }
  pickFiles({ accept: 'application/pdf,.pdf', multiple: false }).then((files) => {
    const f = files[0];
    if (!f) return;
    window.__native.emit('docOpened', { id: 'b' + Date.now().toString(36), name: f.name, size: f.size, uri: '', writable: false, blob: f });
  });
}

let reqSeq = 0;
const waiters = new Map();
on('filesPicked', (r) => { const w = waiters.get(r.reqId); if (w) { waiters.delete(r.reqId); w(r); } });
on('cameraResult', (r) => { const w = waiters.get(r.reqId); if (w) { waiters.delete(r.reqId); w(r); } });

async function readStaged(stored) {
  const res = await fetch('__pick/' + encodeURIComponent(stored), { cache: 'no-store' });
  if (!res.ok) throw new Error('Could not read the selected file.');
  return new Uint8Array(await res.arrayBuffer());
}

function toFile(bytes, name, mime) {
  return new File([bytes], name, { type: mime || '' });
}

/**
 * Generic file chooser. Returns File objects.
 * In the app this goes through the native picker (reliable for content:// URIs and multiple selection);
 * in a plain browser it falls back to <input type=file>.
 */
export function pickFiles({ accept = '*/*', multiple = false } = {}) {
  if (A && A.pickFiles) {
    const mimes = accept.split(',').map((x) => x.trim()).filter((x) => x.includes('/'));
    const extMap = { '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.txt': 'text/plain' };
    for (const x of accept.split(',').map((x) => x.trim())) if (extMap[x] && !mimes.includes(extMap[x])) mimes.push(extMap[x]);
    const reqId = 'p' + (++reqSeq);
    return new Promise((resolve) => {
      waiters.set(reqId, async (r) => {
        const out = [];
        try {
          for (const f of r.files || []) out.push(toFile(await readStaged(f.stored), f.name, f.mime));
        } catch (e) { /* ignore unreadable */ }
        try { A.clearPicks(); } catch (e) { /* ignore */ }
        resolve(out);
      });
      A.pickFiles(mimes.length ? mimes.join(',') : '*/*', !!multiple, reqId);
    });
  }
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.multiple = multiple;
    inp.style.cssText = 'position:fixed;left:-999px;top:0;opacity:0';
    document.body.appendChild(inp);
    const done = (files) => { inp.remove(); resolve(files); };
    inp.addEventListener('change', () => done(Array.from(inp.files || [])));
    inp.addEventListener('cancel', () => done([]));
    inp.click();
  });
}

/** Takes a photo. Resolves with a File, or null if cancelled. In a browser it falls back to the capture input. */
export function captureImage() {
  if (A && A.captureImage) {
    const reqId = 'c' + (++reqSeq);
    return new Promise((resolve) => {
      waiters.set(reqId, async (r) => {
        if (!r.ok) { resolve(null); return; }
        try {
          const bytes = await readStaged(r.stored);
          resolve(toFile(bytes, r.stored, 'image/jpeg'));
        } catch (e) { resolve(null); }
        try { A.clearPicks(); } catch (e) { /* ignore */ }
      });
      A.captureImage(reqId);
    });
  }
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*'; inp.setAttribute('capture', 'environment');
    inp.style.cssText = 'position:fixed;left:-999px;top:0;opacity:0';
    document.body.appendChild(inp);
    const done = (f) => { inp.remove(); resolve(f); };
    inp.addEventListener('change', () => done(inp.files && inp.files[0] || null));
    inp.addEventListener('cancel', () => done(null));
    inp.click();
  });
}

export async function docBytes(doc) {
  if (doc.bytes) return doc.bytes;
  if (doc.blob) return new Uint8Array(await doc.blob.arrayBuffer());
  const res = await fetch('__docs/' + encodeURIComponent(doc.id) + '.pdf', { cache: 'no-store' });
  if (!res.ok) throw new Error('The stored copy of this file is missing.');
  return new Uint8Array(await res.arrayBuffer());
}

async function stage(bytes, tmp, onProgress) {
  if (!A.exportBegin(tmp)) throw new Error('Storage is not available.');
  const CH = 600 * 1024;
  for (let o = 0; o < bytes.length; o += CH) {
    if (!A.exportChunk(tmp, toBase64(bytes.subarray(o, o + CH)))) throw new Error('Could not write the file.');
    if (onProgress) onProgress(Math.min(1, (o + CH) / bytes.length));
    await tick();
  }
}

function download(bytes, name, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * Sends bytes to the native layer.  mode: 'saveas' | 'overwrite' | 'share' | 'print'.
 * Resolves with {ok, mode, message?, uri?, name?, writable?, fallback?}.
 */
export async function exportFile(bytes, { mode, name, mime = 'application/pdf', docId = '', uri = '', onProgress } = {}) {
  if (!A) {
    if (mode === 'overwrite') return { ok: false, mode, fallback: 'saveas', message: 'No write access' };
    download(bytes, name, mime);
    return { ok: true, mode, name, uri: '', writable: false };
  }
  const tmp = 'x' + Date.now().toString(36) + '_' + name.replace(/[^\w.\- ()]/g, '_');
  await stage(bytes, tmp, onProgress);
  return new Promise((resolve) => {
    pendingExport = resolve;
    A.exportCommit(tmp, mode, mime, name, docId || '', uri || '');
  });
}

/** Writes several files into a folder chosen by the user. files: [{name, bytes, mime}] */
export async function exportMany(files, onProgress) {
  if (!A) {
    for (const f of files) { download(f.bytes, f.name, f.mime); await tick(); }
    return { ok: true, mode: 'tree', count: files.length };
  }
  const items = [];
  let i = 0;
  for (const f of files) {
    const tmp = 'm' + Date.now().toString(36) + '_' + (i++) + '_' + f.name.replace(/[^\w.\- ()]/g, '_');
    await stage(f.bytes, tmp);
    items.push({ tmp, name: f.name, mime: f.mime });
    if (onProgress) onProgress(i / files.length);
  }
  return new Promise((resolve) => {
    pendingExport = resolve;
    A.exportMany(JSON.stringify(items));
  });
}

export function deleteDoc(id) { if (A) A.deleteDoc(id); }
export function pruneDocs(ids) { if (A) A.pruneDocs(JSON.stringify(ids)); }
export function openExternal(url) { if (A) A.openExternal(url); else window.open(url, '_blank', 'noopener'); }
export function setBars(status, darkIcons, nav, darkNav) { if (A) A.setBars(status, darkIcons, nav, darkNav); }
export function setFullscreen(on) { if (A) A.setFullscreen(!!on); }
export function setSecure(on) { if (A && A.setSecure) A.setSecure(!!on); }
export function keepScreenOn(on) { if (A) A.keepScreenOn(!!on); }
export function quit() { if (A) A.quit(); }
export function copyText(t) {
  if (A) { A.copyText(t); return true; }
  try { navigator.clipboard.writeText(t); return true; } catch (e) { return false; }
}
