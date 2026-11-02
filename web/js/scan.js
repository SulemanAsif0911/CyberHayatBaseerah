// Document scanner: camera / gallery -> auto edge detection -> perspective crop -> clean-up filters -> PDF.
import { S, show } from './app.js';
import * as Native from './bridge.js';
import { $, $$, h, ic, esc, toast, openSheet, openMenu, progress, confirmDialog } from './ui.js';
import { openDocument } from './viewer.js';
import { decodeImage, imagesToPdf, canvasToBytes } from './pdfops.js';
import { settings, saveSettings } from './store.js';
import { saveMany } from './tools.js';
import { detectQuadCv, loadCv } from './cvdetect.js';
import { canvasFromImage, rotateCanvas, rotateQuad, detectQuad, defaultQuad, warp, enhance, FILTERS } from './imgproc.js';

let root, pages = [], idx = -1, mode = 'crop', renderToken = 0;

const cur = () => pages[idx] || null;

/** OpenCV page detection (accurate); the built-in detector is the fallback if OpenCV cannot start. */
async function findPage(canvas) {
  try {
    const r = await detectQuadCv(canvas);
    if (r && r.found) return r;
    return detectQuad(canvas);
  } catch (e) { console.warn('opencv detect', e); return detectQuad(canvas); }
}

function layout() {
  root.innerHTML = `
    <div class="appbar"><button class="icon-btn" id="sc-back" aria-label="Back">${ic('arrow-left')}</button><div class="title" id="sc-title">Scan</div>
      <button class="icon-btn" id="sc-more" aria-label="More">${ic('ellipsis-vertical')}</button></div>
    <div class="sc-stage" id="sc-stage"></div>
    <div class="sc-panel" id="sc-panel"></div>
    <div class="sc-tray" id="sc-tray"></div>
    <div class="sc-foot" id="sc-foot"></div>`;
  $('#sc-back', root).addEventListener('click', () => scanBack());
  $('#sc-more', root).addEventListener('click', moreMenu);
}

export async function openScanner({ start = 'camera' } = {}) {
  root = document.getElementById('screen-scan');
  pages = []; idx = -1; mode = 'crop';
  loadCv().catch(() => {});   // warm up the page detector while the camera opens
  layout();
  show('scan');
  draw();
  if (start === 'camera') await addFromCamera(); else if (start === 'gallery') await addFromGallery();
}

export function scanBack() {
  if (pages.length) {
    confirmDialog('Discard this scan?', `${pages.length} page${pages.length === 1 ? '' : 's'} will be lost.`, 'Discard', true).then((ok) => { if (ok) leave(); });
    return true;
  }
  leave();
  return true;
}
function leave() { pages = []; idx = -1; show('home'); }

// ------------------------------------------------------------------------------------------- adding pages
async function addFile(file) {
  const busy = progress('Detecting page…');
  try {
    const d = await decodeImage(file);
    const src = canvasFromImage(d.src, 2400);
    if (d.src.close) d.src.close();
    const det = await findPage(src);
    pages.push({ src, quad: det.quad, found: det.found, filter: 'magic', bright: 0, contrast: 0, preview: null, thumb: null });
    idx = pages.length - 1;
    mode = 'crop';
  } catch (e) {
    console.error(e);
    toast('That picture could not be read.', { error: true });
  } finally { busy.close(); }
}
async function addFromCamera() {
  const f = await Native.captureImage();
  if (f) await addFile(f);
  draw();
}
async function addFromGallery() {
  const files = await Native.pickFiles({ accept: 'image/*', multiple: true });
  for (const f of files) await addFile(f);
  draw();
}

// ------------------------------------------------------------------------------------------- drawing
function draw() {
  if (!root) return;
  const p = cur();
  $('#sc-title', root).textContent = pages.length ? `Page ${idx + 1} of ${pages.length}` : 'Scan';
  drawStage();
  drawPanel();
  drawTray();
  drawFoot();
  void p;
}

function drawStage() {
  const stage = $('#sc-stage', root);
  const p = cur();
  stage.innerHTML = '';
  if (!p) {
    stage.innerHTML = `<div class="sc-empty">${ic('scan')}<div><b>Scan documents</b></div><div class="sub">Take a photo or pick pictures. Pages are straightened and cleaned up automatically.</div>
      <div class="sc-empty-actions"><button class="btn primary" id="sc-cam">${ic('camera')} Camera</button><button class="btn" id="sc-gal">${ic('images')} Gallery</button></div></div>`;
    $('#sc-cam', stage).addEventListener('click', addFromCamera);
    $('#sc-gal', stage).addEventListener('click', addFromGallery);
    return;
  }
  if (mode === 'crop') drawCrop(stage, p); else drawResult(stage, p);
}

function drawCrop(stage, p) {
  const W = p.src.width, H = p.src.height;
  const wrap = h(`<div class="sc-crop"><canvas></canvas><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polygon class="sc-poly"/>${[0, 1, 2, 3].map((i) => `<circle class="sc-h" data-i="${i}" r="1"/><circle class="sc-hit" data-i="${i}" r="1"/>`).join('')}</svg></div>`);
  stage.appendChild(wrap);
  const cv = $('canvas', wrap);
  cv.width = W; cv.height = H;
  cv.getContext('2d').drawImage(p.src, 0, 0);
  const svg = $('svg', wrap);
  const fit = () => {
    const r = stage.getBoundingClientRect();
    const k = Math.min((r.width - 28) / W, (r.height - 28) / H);
    wrap.style.width = Math.round(W * k) + 'px'; wrap.style.height = Math.round(H * k) + 'px';
    return k;
  };
  let k = fit();
  const poly = $('.sc-poly', svg);
  const upd = () => {
    poly.setAttribute('points', p.quad.map((q) => q.join(',')).join(' '));
    $$('.sc-h', svg).forEach((c) => { const q = p.quad[+c.dataset.i]; c.setAttribute('cx', q[0]); c.setAttribute('cy', q[1]); c.setAttribute('r', 11 / k); c.setAttribute('stroke-width', 2.5 / k); });
    $$('.sc-hit', svg).forEach((c) => { const q = p.quad[+c.dataset.i]; c.setAttribute('cx', q[0]); c.setAttribute('cy', q[1]); c.setAttribute('r', 28 / k); });
    poly.setAttribute('stroke-width', 2.5 / k);
  };
  upd();
  let drag = null;
  // magnifier: sits in the quadrant of the stage opposite the finger, so the finger never hides it
  const LD = 132, ZOOM = 3.2;
  const loupe = h(`<div class="sc-loupe" hidden><canvas width="${LD * 2}" height="${LD * 2}"></canvas><i class="x"></i></div>`);
  stage.appendChild(loupe);
  const lc = $('canvas', loupe), lg = lc.getContext('2d');
  const drawLoupe = (clientX, clientY) => {
    const sr = stage.getBoundingClientRect(), q = p.quad[drag];
    const mx = clientX - sr.left < sr.width / 2 ? 0.75 : 0.25, my = clientY - sr.top < sr.height / 2 ? 0.75 : 0.25;
    loupe.style.left = (sr.width * mx - LD / 2) + 'px'; loupe.style.top = (sr.height * my - LD / 2) + 'px';
    const span = LD / (k * ZOOM);                       // source pixels covered by the loupe
    lg.setTransform(1, 0, 0, 1, 0, 0);
    lg.fillStyle = '#000'; lg.fillRect(0, 0, LD * 2, LD * 2);
    const sc = (LD * 2) / span;
    lg.setTransform(sc, 0, 0, sc, -(q[0] - span / 2) * sc, -(q[1] - span / 2) * sc);
    lg.drawImage(p.src, 0, 0);
    lg.beginPath(); p.quad.forEach((a, i) => (i ? lg.lineTo(a[0], a[1]) : lg.moveTo(a[0], a[1]))); lg.closePath();
    lg.lineWidth = 2 / sc * 2; lg.strokeStyle = '#E2645A'; lg.stroke();
    lg.setTransform(1, 0, 0, 1, 0, 0);
  };
  svg.addEventListener('pointerdown', (e) => {
    const t = e.target.closest('.sc-hit');
    if (!t) return;
    drag = +t.dataset.i;
    loupe.hidden = false; drawLoupe(e.clientX, e.clientY);
    svg.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  svg.addEventListener('pointermove', (e) => {
    if (drag == null) return;
    const r = svg.getBoundingClientRect();
    p.quad[drag] = [Math.max(0, Math.min(W, ((e.clientX - r.left) / r.width) * W)), Math.max(0, Math.min(H, ((e.clientY - r.top) / r.height) * H))];
    p.preview = null; p.thumb = null;
    upd(); drawLoupe(e.clientX, e.clientY);
    e.preventDefault();
  });
  const end = () => { if (drag != null) { drag = null; loupe.hidden = true; drawTray(); } };
  svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
  svg.style.touchAction = 'none';
}

function processed(p, maxSide) {
  const flat = warp(p.src, p.quad, maxSide);
  return enhance(flat, { filter: p.filter, bright: p.bright, contrast: p.contrast });
}

function drawResult(stage, p) {
  const token = ++renderToken;
  stage.innerHTML = '<div class="sc-busy"><div class="spinner"></div></div>';
  setTimeout(() => {
    if (token !== renderToken) return;
    if (!p.preview) p.preview = processed(p, 1100);
    if (token !== renderToken) return;
    stage.innerHTML = '';
    const cv = p.preview;
    const view = document.createElement('canvas');
    view.width = cv.width; view.height = cv.height;
    view.getContext('2d').drawImage(cv, 0, 0);
    view.className = 'sc-result';
    stage.appendChild(view);
    p.thumb = null;
    drawTray();
  }, 30);
}

function drawPanel() {
  const panel = $('#sc-panel', root);
  const p = cur();
  panel.innerHTML = '';
  if (!p) return;
  if (mode === 'crop') {
    panel.innerHTML = `<div class="sc-row"><button class="chip" data-a="auto">${ic('wand-sparkles', 'sm')} Auto</button><button class="chip" data-a="full">${ic('maximize', 'sm')} Full image</button><button class="chip" data-a="rotl">${ic('rotate-ccw', 'sm')}</button><button class="chip" data-a="rotr">${ic('rotate-cw', 'sm')}</button></div>
      <div class="sc-hint">${p.found ? 'Page detected — drag the corners to fine-tune.' : 'Drag the corners onto the page edges.'}</div>`;
    panel.onclick = async (e) => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      const a = b.dataset.a;
      if (a === 'auto') { const d = await findPage(p.src); p.quad = d.quad; p.found = d.found; p.preview = null; if (!d.found) toast('Could not find the page edges. Adjust the corners by hand.'); }
      else if (a === 'full') { p.quad = defaultQuad(p.src.width, p.src.height).map(([x, y]) => [x < p.src.width / 2 ? 0 : p.src.width, y < p.src.height / 2 ? 0 : p.src.height]); p.preview = null; }
      else rotatePage(p, a === 'rotl' ? 270 : 90);
      draw();
    };
  } else {
    panel.innerHTML = `<div class="sc-row sc-filters">${FILTERS.map(([id, label]) => `<button class="chip ${p.filter === id ? 'on' : ''}" data-f="${id}">${label}</button>`).join('')}</div>
      <div class="sc-sliders"><label>${ic('sun', 'sm')}<input type="range" id="sc-br" min="-50" max="50" value="${p.bright}"></label><label>${ic('contrast', 'sm')}<input type="range" id="sc-ct" min="-50" max="50" value="${p.contrast}"></label></div>`;
    panel.onclick = async (e) => {
      const b = e.target.closest('[data-f]');
      if (!b) return;
      p.filter = b.dataset.f; p.preview = null; p.thumb = null;
      drawPanel(); drawStage();
    };
    let t = 0;
    const slide = () => { clearTimeout(t); t = setTimeout(() => { p.bright = +$('#sc-br', panel).value; p.contrast = +$('#sc-ct', panel).value; p.preview = null; p.thumb = null; drawStage(); }, 160); };
    $('#sc-br', panel).addEventListener('input', slide);
    $('#sc-ct', panel).addEventListener('input', slide);
  }
}

function thumbOf(p) {
  if (p.thumb) return p.thumb;
  const base = p.preview || p.src;
  const k = 120 / Math.max(base.width, base.height);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(base.width * k)); c.height = Math.max(1, Math.round(base.height * k));
  c.getContext('2d').drawImage(base, 0, 0, c.width, c.height);
  p.thumb = c.toDataURL('image/jpeg', 0.7);
  return p.thumb;
}

function drawTray() {
  const tray = $('#sc-tray', root);
  if (!pages.length) { tray.innerHTML = ''; return; }
  tray.innerHTML = pages.map((p, i) => `<button class="sc-thumb ${i === idx ? 'on' : ''}" data-i="${i}"><img src="${thumbOf(p)}" alt=""><i>${i + 1}</i></button>`).join('')
    + `<button class="sc-add" id="sc-add-cam" aria-label="Add from camera">${ic('camera')}</button><button class="sc-add" id="sc-add-gal" aria-label="Add from gallery">${ic('image-plus')}</button>`;
  tray.onclick = (e) => {
    const t = e.target.closest('.sc-thumb');
    if (t) { idx = +t.dataset.i; draw(); return; }
    if (e.target.closest('#sc-add-cam')) addFromCamera();
    else if (e.target.closest('#sc-add-gal')) addFromGallery();
  };
}

function drawFoot() {
  const foot = $('#sc-foot', root);
  if (!pages.length) { foot.innerHTML = ''; return; }
  if (mode === 'crop') {
    foot.innerHTML = `<button class="btn primary block" id="sc-next">${ic('check')} Apply crop</button>`;
    $('#sc-next', foot).addEventListener('click', () => { const p = cur(); p.preview = null; mode = 'enhance'; draw(); });
  } else {
    foot.innerHTML = `<button class="btn" id="sc-recrop">${ic('crop')} Crop</button><button class="btn primary grow" id="sc-pdf">${ic('file-plus')} Create PDF · ${pages.length}</button>`;
    $('#sc-recrop', foot).addEventListener('click', () => { mode = 'crop'; draw(); });
    $('#sc-pdf', foot).addEventListener('click', exportPdf);
  }
}

function rotatePage(p, deg) {
  const w = p.src.width, hh = p.src.height;
  p.src = rotateCanvas(p.src, deg);
  p.quad = rotateQuad(p.quad, deg, w, hh);
  p.preview = null; p.thumb = null;
}

function moreMenu() {
  const p = cur();
  if (!p) return;
  openMenu([
    { icon: 'rotate-ccw', label: 'Rotate left', onClick: () => { rotatePage(p, 270); draw(); } },
    { icon: 'rotate-cw', label: 'Rotate right', onClick: () => { rotatePage(p, 90); draw(); } },
    { icon: 'sparkles', label: 'Use this filter for all pages', onClick: () => { pages.forEach((q) => { q.filter = p.filter; q.bright = p.bright; q.contrast = p.contrast; q.preview = null; q.thumb = null; }); draw(); toast('Filter applied to all pages'); } },
    { hr: true },
    { icon: 'trash-2', label: 'Delete page', danger: true, onClick: () => { pages.splice(idx, 1); idx = Math.min(idx, pages.length - 1); if (!pages.length) mode = 'crop'; draw(); } },
  ]);
}

// ------------------------------------------------------------------------------------------- export
/** Puts front and back of an ID card (or any two pages) on one A4 sheet. */
function idSheet(a, b) {
  const W = 1240, H = 1754;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  const cw = 760;
  const place = (img, y) => {
    const ch = Math.min(480, Math.round(cw * (img.height / img.width)));
    const w = Math.round(ch * (img.width / img.height));
    g.drawImage(img, (W - w) / 2, y, w, ch);
    g.strokeStyle = '#d0d5dd'; g.lineWidth = 2; g.strokeRect((W - w) / 2, y, w, ch);
    return ch;
  };
  const h1 = place(a, 300);
  if (b) place(b, 300 + h1 + 140);
  return c;
}

function exportPdf() {
  const opt = { size: 'a4', layout: 'normal', fmt: 'pdf' };
  const wrap = h('<div></div>');
  const draw = () => {
    wrap.innerHTML = `<div class="group-title" style="margin-top:0">Output</div>
      <div class="seg" data-k="fmt"><button data-v="pdf" class="${opt.fmt === 'pdf' ? 'on' : ''}">PDF</button><button data-v="jpg" class="${opt.fmt === 'jpg' ? 'on' : ''}">JPG pictures</button></div>
      ${opt.fmt === 'pdf' ? `<div class="group-title">Page size</div>
      <div class="seg" data-k="size"><button data-v="a4" class="${opt.size === 'a4' ? 'on' : ''}">A4</button><button data-v="letter" class="${opt.size === 'letter' ? 'on' : ''}">Letter</button><button data-v="fit" class="${opt.size === 'fit' ? 'on' : ''}">Original</button></div>
      <div class="group-title">Layout</div>
      <div class="seg" data-k="layout"><button data-v="normal" class="${opt.layout === 'normal' ? 'on' : ''}">One per page</button><button data-v="id" class="${opt.layout === 'id' ? 'on' : ''}">ID card (front + back)</button></div>` : ''}
      <div class="hint" style="margin-top:8px">${pages.length} page${pages.length === 1 ? '' : 's'}</div>`;
  };
  draw();
  wrap.addEventListener('click', (e) => {
    const sw = e.target.closest('[data-sw]');
    if (sw) { opt[sw.dataset.sw] = !opt[sw.dataset.sw]; draw(); return; }
    const b = e.target.closest('.seg button');
    if (b) { opt[b.parentElement.dataset.k] = b.dataset.v; draw(); }
  });
  openSheet({
    title: 'Create', html: wrap,
    foot: [{ label: 'Cancel' }, {
      label: 'Create', primary: true, onClick: async (sheet) => {
        sheet.close(true);
        const busy = progress('Creating…');
        try {
          let canvases = [];
          for (let i = 0; i < pages.length; i++) {
            busy.update(i / pages.length, `Cleaning page ${i + 1} of ${pages.length}`);
            await new Promise((r) => setTimeout(r, 20));
            canvases.push(processed(pages[i], 2200));
          }
          if (opt.fmt === 'pdf' && opt.layout === 'id') {
            const sheets = [];
            for (let i = 0; i < canvases.length; i += 2) sheets.push(idSheet(canvases[i], canvases[i + 1]));
            canvases = sheets;
          }
          const imgs = [];
          for (let i = 0; i < canvases.length; i++) {
            const c = canvases[i];
            const im = { url: c.toDataURL('image/jpeg', 0.88), w: c.width, h: c.height, type: 'jpg' };
            imgs.push(im);
          }
          const stamp = new Date().toISOString().slice(0, 10);
          const base = 'Scan ' + stamp;
          if (opt.fmt === 'jpg') {
            busy.close();
            const files = [];
            for (let i = 0; i < canvases.length; i++) files.push({ name: `${base}${canvases.length > 1 ? ' ' + (i + 1) : ''}.jpg`, bytes: await canvasToBytes(canvases[i], 'image/jpeg', 0.9), mime: 'image/jpeg' });
            await saveMany(files, `${files.length} picture${files.length === 1 ? '' : 's'}`);
            return;
          }
          const out = await imagesToPdf(imgs, { size: opt.size, margin: 0 });
          busy.close();
          pages = []; idx = -1;
          await openDocument({ id: 'n' + Date.now().toString(36), name: base + '.pdf', size: out.length, uri: '', writable: false }, { bytes: out, isNew: true });
          toast('Scan ready — use Save or Share to keep it', { ms: 4500 });
        } catch (e) { busy.close(); console.error(e); toast('Could not create the PDF: ' + (e && e.message || e), { error: true }); }
      },
    }],
  });
}
