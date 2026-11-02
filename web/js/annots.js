// Annotation engine: per-page SVG overlay, drawing tools, selection/move/resize, undo/redo.
// Coordinates are stored in "page units" = PDF points as displayed at 100 % (rotation applied, origin top-left).
import { layoutText, rasterText, lineOffset, measurer } from './pdfops.js';
import { settings } from './store.js';

const NS = 'http://www.w3.org/2000/svg';
const DRAW_TOOLS = ['pen', 'rect', 'ell', 'line', 'arrow', 'cover', 'area', 'erase', 'redact', 'link', 'field'];
const TAP_TOOLS = ['text', 'sig', 'img', 'edittext', 'stamp', 'note'];

let viewer = null, container = null;
let items = [], undoStack = [], redoStack = [];
let tool = 'none', selId = null, nextId = 1;
let lastUndoKey = '', lastUndoAt = 0;
const layers = new Map();      // pageNumber -> svg
const dims = new Map();        // pageNumber -> {W,H}
const listeners = new Set();
const blocks = new Map();      // pageNumber -> detected text blocks (edit-text tool)
export const hooks = { pickStamp: null, editNote: null, shapeMade: null, editBlock: null, loadBlocks: null, editText: null, pickSignature: null, pickImage: null, tapEmpty: null };

export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = (kind = 'items') => listeners.forEach((fn) => fn(kind));

const rasterCache = new Map();
function rasterUrl(it, lay) {
  const key = [it.text, it.size, it.c, it.font, it.bold, it.italic, it.align, it.w].join('\u0001');
  let u = rasterCache.get(key);
  if (!u) {
    u = rasterText(it, lay, 2).toDataURL('image/png');
    if (rasterCache.size > 60) rasterCache.clear();
    rasterCache.set(key, u);
  }
  return u;
}

function cloneItem(it) {
  const c = Object.assign({}, it);
  if (it.rects) c.rects = it.rects.map((r) => Object.assign({}, r));
  if (it.pts) c.pts = it.pts.map((p) => p.slice());
  return c;
}
const snapshot = () => items.map(cloneItem);

// ---- lifecycle -----------------------------------------------------------------------------
export function attach(v, cont) {
  viewer = v; container = cont;
  container.addEventListener('pointerdown', onPointerDown, { passive: true });
  container.addEventListener('pointermove', onPointerMove, { passive: false });
  container.addEventListener('pointerup', onPointerUp, { passive: true });
  container.addEventListener('pointercancel', onPointerCancel, { passive: true });
  // keep the page from scrolling while an annotation is being drawn/dragged
  container.addEventListener('touchstart', (e) => { if (e.touches.length === 1 && lockScroll(e.target)) e.preventDefault(); }, { passive: false });
}
export function reset() {
  items = []; undoStack = []; redoStack = []; selId = null; tool = 'none';
  layers.clear(); dims.clear(); blocks.clear(); cancelCurrent();
  applyToolMode(); emit('reset');
}
export function loadItems(list) {
  items = list.map(cloneItem);
  nextId = items.reduce((m, i) => Math.max(m, i.id || 0), 0) + 1;
  items.forEach((i) => { if (!i.id) i.id = nextId++; });
  undoStack = []; redoStack = []; selId = null;
  renderAll(); emit();
}
export const getItems = () => items.map(cloneItem);
export const count = () => items.length;
export const getTool = () => tool;
export const getSelected = () => items.find((i) => i.id === selId) || null;
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

// ---- layers ---------------------------------------------------------------------------------
function pageDims(pageNumber) {
  const pv = viewer.getPageView(pageNumber - 1);
  if (!pv || !pv.pdfPage) return dims.get(pageNumber) || null;
  const vp = pv.pdfPage.getViewport({ scale: 1, rotation: pv.viewport ? pv.viewport.rotation : 0 });
  const d = { W: vp.width, H: vp.height };
  dims.set(pageNumber, d);
  return d;
}

export function ensureLayer(pageNumber) {
  if (!viewer) return;
  const pv = viewer.getPageView(pageNumber - 1);
  if (!pv || !pv.div) return;
  const d = pageDims(pageNumber);
  if (!d) return;
  let svg = layers.get(pageNumber);
  if (!svg || svg.parentNode !== pv.div) {
    svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'annot-layer');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.dataset.page = String(pageNumber);
    pv.div.appendChild(svg);
    layers.set(pageNumber, svg);
  }
  svg.setAttribute('viewBox', `0 0 ${d.W} ${d.H}`);
  svg.classList.toggle('capture', isCapture());
  renderPage(pageNumber);
}

const isCapture = () => DRAW_TOOLS.includes(tool) || TAP_TOOLS.includes(tool);
function applyToolMode() {
  if (!container) return;
  container.classList.toggle('drawing', DRAW_TOOLS.includes(tool));
  container.classList.toggle('select-mode', tool === 'select');
  container.classList.toggle('erase-mode', tool === 'erase');
  layers.forEach((svg) => svg.classList.toggle('capture', isCapture()));
}

export function renderAll() { layers.forEach((_, p) => renderPage(p)); }
export function onScale() { renderAll(); }

const f = (n) => Math.round(n * 100) / 100;
const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function bboxOf(it) {
  switch (it.t) {
    case 'hl': case 'ul': case 'st': {
      let x1 = 1e9, y1 = 1e9, x2 = -1e9, y2 = -1e9;
      it.rects.forEach((r) => { x1 = Math.min(x1, r.x); y1 = Math.min(y1, r.y); x2 = Math.max(x2, r.x + r.w); y2 = Math.max(y2, r.y + r.h); });
      return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }
    case 'ink': {
      let x1 = 1e9, y1 = 1e9, x2 = -1e9, y2 = -1e9;
      it.pts.forEach((p) => { x1 = Math.min(x1, p[0]); y1 = Math.min(y1, p[1]); x2 = Math.max(x2, p[0]); y2 = Math.max(y2, p[1]); });
      const pad = it.w / 2;
      return { x: x1 - pad, y: y1 - pad, w: x2 - x1 + it.w, h: y2 - y1 + it.w };
    }
    case 'line': case 'arrow':
      return { x: Math.min(it.x1, it.x2), y: Math.min(it.y1, it.y2), w: Math.abs(it.x2 - it.x1), h: Math.abs(it.y2 - it.y1) };
    default: return { x: it.x, y: it.y, w: it.w, h: it.h };
  }
}

function inkPath(pts) {
  if (pts.length === 1) return `M${f(pts[0][0])} ${f(pts[0][1])}l0.01 0`;
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += `Q${f(pts[i][0])} ${f(pts[i][1])} ${f(mx)} ${f(my)}`;
  }
  const l = pts[pts.length - 1];
  return d + `L${f(l[0])} ${f(l[1])}`;
}

function arrowHead(it) {
  const dx = it.x2 - it.x1, dy = it.y2 - it.y1, L = Math.hypot(dx, dy) || 1;
  const ux = dx / L, uy = dy / L, hl = Math.max(9, it.w2 * 4.2), sp = 0.45;
  const pt = (s) => [it.x2 - hl * (ux * Math.cos(s) - uy * Math.sin(s)), it.y2 - hl * (uy * Math.cos(s) + ux * Math.sin(s))];
  const a = pt(sp), b = pt(-sp);
  return `M${f(a[0])} ${f(a[1])}L${f(it.x2)} ${f(it.y2)}L${f(b[0])} ${f(b[1])}`;
}

function elFor(it, scale) {
  const hit = (inner, pe) => inner.replace(/^<(\w+)/, `<$1 class="hit" data-id="${it.id}" style="--pe:${pe}"`);
  const minHit = 22 / scale;
  switch (it.t) {
    case 'hl':
      return `<g style="mix-blend-mode:multiply" opacity="${it.o || 0.4}">${it.rects.map((r) => `<rect x="${f(r.x)}" y="${f(r.y)}" width="${f(r.w)}" height="${f(r.h)}" fill="${it.c}"/>`).join('')}</g>`
        + it.rects.map((r) => hit(`<rect x="${f(r.x)}" y="${f(r.y)}" width="${f(r.w)}" height="${f(r.h)}" fill="transparent"/>`, 'all')).join('');
    case 'ul': case 'st':
      return it.rects.map((r) => {
        const y = r.y + r.h * (it.t === 'ul' ? 0.93 : 0.55);
        return `<line x1="${f(r.x)}" x2="${f(r.x + r.w)}" y1="${f(y)}" y2="${f(y)}" stroke="${it.c}" stroke-width="${f(Math.max(0.8, r.h * 0.07))}"/>`
          + hit(`<rect x="${f(r.x)}" y="${f(r.y)}" width="${f(r.w)}" height="${f(r.h)}" fill="transparent"/>`, 'all');
      }).join('');
    case 'ink': {
      const d = inkPath(it.pts);
      return `<path d="${d}" fill="none" stroke="${it.c}" stroke-width="${it.w}" stroke-linecap="round" stroke-linejoin="round"/>`
        + hit(`<path d="${d}" fill="none" stroke="transparent" stroke-width="${f(Math.max(it.w, minHit))}" stroke-linecap="round" stroke-linejoin="round"/>`, 'stroke');
    }
    case 'rect':
      return `<rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" fill="${it.fill || 'none'}" stroke="${it.c}" stroke-width="${it.w2}"/>`
        + hit(`<rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" fill="${it.fill ? 'transparent' : 'none'}" stroke="transparent" stroke-width="${f(Math.max(it.w2, minHit))}"/>`, it.fill ? 'all' : 'stroke');
    case 'ell':
      return `<ellipse cx="${f(it.x + it.w / 2)}" cy="${f(it.y + it.h / 2)}" rx="${f(it.w / 2)}" ry="${f(it.h / 2)}" fill="none" stroke="${it.c}" stroke-width="${it.w2}"/>`
        + hit(`<ellipse cx="${f(it.x + it.w / 2)}" cy="${f(it.y + it.h / 2)}" rx="${f(it.w / 2)}" ry="${f(it.h / 2)}" fill="none" stroke="transparent" stroke-width="${f(Math.max(it.w2, minHit))}"/>`, 'stroke');
    case 'cover':
      return `<rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" fill="${it.c}"/>`
        + hit(`<rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" fill="transparent"/>`, 'all');
    case 'redact':
      return `<rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" fill="#000" opacity="0.82"/><rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" fill="none" stroke="#E5484D" stroke-width="${f(1.2 / scale)}" stroke-dasharray="${f(4 / scale)} ${f(3 / scale)}"/>`
        + hit(`<rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" fill="transparent"/>`, 'all');
    case 'note':
      return `<g><rect x="${f(it.x)}" y="${f(it.y)}" width="22" height="22" rx="4" fill="#FFC53D" stroke="#B7791F" stroke-width="${f(1 / scale)}"/><path d="M${f(it.x + 5)} ${f(it.y + 8)}h12M${f(it.x + 5)} ${f(it.y + 12)}h12M${f(it.x + 5)} ${f(it.y + 16)}h7" stroke="#7A4A00" stroke-width="1.3" stroke-linecap="round"/></g>`
        + hit(`<rect x="${f(it.x)}" y="${f(it.y)}" width="22" height="22" fill="transparent"/>`, 'all');
    case 'link': case 'field': {
      const lbl = it.t === 'link' ? ((it.url ? 'link' : (it.page ? 'page ' + it.page : 'link'))) : (it.kind === 'check' ? '☑' : 'field');
      return `<rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" fill="rgba(194,59,59,.14)" stroke="#C23B3B" stroke-width="${f(1.2 / scale)}"/><text x="${f(it.x + 3)}" y="${f(it.y + Math.min(it.h - 3, 11))}" font-size="9" fill="#C23B3B">${attr(lbl)}</text>`
        + hit(`<rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" fill="transparent"/>`, 'all');
    }
    case 'area':
      return `<rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" fill="${it.c}" opacity="${it.o || 0.4}" style="mix-blend-mode:multiply"/>`
        + hit(`<rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" fill="transparent"/>`, 'all');
    case 'line': case 'arrow': {
      const head = it.t === 'arrow' ? `<path d="${arrowHead(it)}" fill="none" stroke="${it.c}" stroke-width="${it.w2}" stroke-linecap="round" stroke-linejoin="round"/>` : '';
      return `<line x1="${f(it.x1)}" y1="${f(it.y1)}" x2="${f(it.x2)}" y2="${f(it.y2)}" stroke="${it.c}" stroke-width="${it.w2}" stroke-linecap="round"/>${head}`
        + hit(`<line x1="${f(it.x1)}" y1="${f(it.y1)}" x2="${f(it.x2)}" y2="${f(it.y2)}" stroke="transparent" stroke-width="${f(Math.max(it.w2, minHit))}" stroke-linecap="round"/>`, 'stroke');
    }
    case 'text': {
      const lay = layoutText(it);
      const covers = it.rm ? it.rm.map((r) => `<rect x="${f(r.x)}" y="${f(r.y)}" width="${f(r.w)}" height="${f(r.h)}" fill="${it.bg || '#ffffff'}"/>`).join('') : '';
      it.h = lay.h;
      let inner;
      if (lay.raster) {
        inner = `<image href="${rasterUrl(it, lay)}" x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(lay.h)}" preserveAspectRatio="none"/>`;
      } else {
        const m = measurer(it);
        const fam = it.font === 'times' ? "'Times New Roman',Times,serif" : it.font === 'cour' ? "'Courier New',Courier,monospace" : 'Helvetica,Arial,sans-serif';
        inner = `<g font-family="${fam}" font-size="${it.size}" fill="${it.c}" ${it.bold ? 'font-weight="bold"' : ''} ${it.italic ? 'font-style="italic"' : ''} style="white-space:pre">`
          + lay.lines.map((ln, i) => `<text x="${f(it.x + lineOffset(it, lay, ln, m))}" y="${f(it.y + i * lay.lh + it.size * 0.95)}">${attr(ln).replace(/ /g, ' ')}</text>`).join('') + '</g>';
      }
      const empty = !it.text.trim() && !it.rm;
      return covers + (empty ? `<rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(lay.h)}" fill="none" stroke="#999" stroke-dasharray="4 3" stroke-width="${f(1 / scale)}"/>` : '')
        + inner + hit(`<rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(lay.h)}" fill="transparent"/>`, 'all');
    }
    case 'img':
      return `<image href="${it.src}" x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" preserveAspectRatio="none"/>`
        + hit(`<rect x="${f(it.x)}" y="${f(it.y)}" width="${f(it.w)}" height="${f(it.h)}" fill="transparent"/>`, 'all');
    default: return '';
  }
}

function selectionUi(it, scale) {
  const b = bboxOf(it);
  const pad = 4 / scale;
  let s = `<rect class="selbox" x="${f(b.x - pad)}" y="${f(b.y - pad)}" width="${f(b.w + 2 * pad)}" height="${f(b.h + 2 * pad)}" stroke-width="${f(1.5 / scale)}" stroke-dasharray="${f(6 / scale)} ${f(4 / scale)}"/>`;
  const handle = (name, x, y) => `<circle class="handle" data-h="${name}" data-id="${it.id}" cx="${f(x)}" cy="${f(y)}" r="${f(9 / scale)}" stroke-width="${f(2.2 / scale)}"/>`
    + `<circle class="handle handle-hit" data-h="${name}" data-id="${it.id}" cx="${f(x)}" cy="${f(y)}" r="${f(22 / scale)}"/>`;
  if (it.t === 'line' || it.t === 'arrow') {
    s += handle('p1', it.x1, it.y1) + handle('p2', it.x2, it.y2);
  } else if (['rect', 'ell', 'cover', 'area', 'img', 'redact', 'link', 'field'].includes(it.t)) {
    s += handle('nw', it.x, it.y) + handle('ne', it.x + it.w, it.y) + handle('sw', it.x, it.y + it.h) + handle('se', it.x + it.w, it.y + it.h);
  } else if (it.t === 'text') {
    s += handle('e', it.x + it.w, it.y + it.h / 2);
  }
  return s;
}

export function renderPage(pageNumber) {
  const svg = layers.get(pageNumber);
  const d = dims.get(pageNumber);
  if (!svg || !d) return;
  const r = svg.getBoundingClientRect();
  const scale = r.width > 0 ? r.width / d.W : 1.3;
  let html = '';
  let sel = null;
  for (const it of items) {
    if (it.p !== pageNumber - 1) continue;
    html += elFor(it, scale);
    if (it.id === selId && tool === 'select') sel = it;
  }
  if (sel) html += selectionUi(sel, scale);
  if (tool === 'edittext') {
    const bl = blocks.get(pageNumber);
    if (bl) html += bl.map((b) => `<rect class="tb" x="${f(b.x - 1)}" y="${f(b.y - 1)}" width="${f(b.w + 2)}" height="${f(b.h + 2)}" rx="2" stroke-width="${f(1 / scale)}"/>`).join('');
    else if (hooks.loadBlocks) { blocks.set(pageNumber, []); hooks.loadBlocks(pageNumber).then((l) => { blocks.set(pageNumber, l || []); renderPage(pageNumber); }).catch(() => {}); }
  }
  html += '<g id="live"></g>';
  svg.innerHTML = html;
}
const rerenderItemPage = (it) => renderPage(it.p + 1);

// ---- history ----------------------------------------------------------------------------------
function pushUndo(key) {
  const now = Date.now();
  if (key && key === lastUndoKey && now - lastUndoAt < 900) { lastUndoAt = now; return; }
  undoStack.push(snapshot());
  if (undoStack.length > 100) undoStack.shift();
  redoStack = [];
  lastUndoKey = key || ''; lastUndoAt = now;
}
export function undo() {
  if (!undoStack.length) return;
  redoStack.push(snapshot());
  items = undoStack.pop();
  if (!items.find((i) => i.id === selId)) selId = null;
  lastUndoKey = '';
  renderAll(); emit();
}
export function redo() {
  if (!redoStack.length) return;
  undoStack.push(snapshot());
  items = redoStack.pop();
  if (!items.find((i) => i.id === selId)) selId = null;
  lastUndoKey = '';
  renderAll(); emit();
}
export function beginEdit() { pushUndo(); }
export function discardLastUndo() { undoStack.pop(); }

// ---- item API ------------------------------------------------------------------------------------
export function addItem(it, { select = false, history = true } = {}) {
  if (history) pushUndo();
  it.id = nextId++;
  items.push(it);
  if (select) selId = it.id;
  rerenderItemPage(it); emit();
  return it;
}
export function removeItem(id, { history = true } = {}) {
  const it = items.find((i) => i.id === id);
  if (!it) return;
  if (history) pushUndo();
  items = items.filter((i) => i.id !== id);
  if (selId === id) selId = null;
  rerenderItemPage(it); emit();
}
export function updateItem(id, patch, { key } = {}) {
  const it = items.find((i) => i.id === id);
  if (!it) return;
  if (key !== undefined) pushUndo(key);
  Object.assign(it, patch);
  rerenderItemPage(it); emit();
}
export function select(id) {
  const prev = getSelected();
  selId = id;
  if (prev) rerenderItemPage(prev);
  const cur = getSelected();
  if (cur) rerenderItemPage(cur);
  emit('selection');
}
export function duplicateSelected() {
  const it = getSelected();
  if (!it) return;
  const c = cloneItem(it);
  const off = 16;
  if (c.rects) c.rects.forEach((r) => { r.x += off; r.y += off; });
  else if (c.pts) c.pts.forEach((p) => { p[0] += off; p[1] += off; });
  else if (c.t === 'line' || c.t === 'arrow') { c.x1 += off; c.y1 += off; c.x2 += off; c.y2 += off; }
  else { c.x += off; c.y += off; }
  addItem(c, { select: true });
}
export function setTool(t) {
  if (t === tool) return;
  const hadSel = selId;
  tool = t;
  if (t !== 'select') selId = null;
  cancelCurrent();
  applyToolMode();
  renderAll();
  emit('tool');
  if (hadSel && t !== 'select') emit('selection');
}

// ---- text-selection markup -------------------------------------------------------------------------
export function selectionInfo() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  const node = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  if (!node || !container || !container.contains(node)) return null;
  if (!node.closest('.textLayer') && !(node.querySelector && node.querySelector('.textLayer'))) return null;
  const text = sel.toString().trim();
  return text ? { text, range } : null;
}

export function markupFromSelection(kind, color) {
  const info = selectionInfo();
  if (!info) return 0;
  const pages = Array.from(container.querySelectorAll('.page')).map((div) => ({ div, n: parseInt(div.dataset.pageNumber, 10), r: div.getBoundingClientRect() }));
  const byPage = new Map();
  for (const cr of info.range.getClientRects()) {
    if (cr.width < 1 || cr.height < 1) continue;
    const cx = cr.left + cr.width / 2, cy = cr.top + cr.height / 2;
    const pg = pages.find((p) => cx >= p.r.left && cx <= p.r.right && cy >= p.r.top && cy <= p.r.bottom);
    if (!pg) continue;
    const d = pageDims(pg.n);
    if (!d) continue;
    const kx = d.W / pg.r.width, ky = d.H / pg.r.height;
    const rect = { x: (cr.left - pg.r.left) * kx, y: (cr.top - pg.r.top) * ky, w: cr.width * kx, h: cr.height * ky };
    if (!byPage.has(pg.n)) byPage.set(pg.n, []);
    byPage.get(pg.n).push(rect);
  }
  let made = 0;
  let first = true;
  for (const [n, rects] of byPage) {
    // merge fragments that sit on the same line
    rects.sort((a, b) => a.y - b.y || a.x - b.x);
    const merged = [];
    for (const r of rects) {
      const last = merged[merged.length - 1];
      if (last && Math.abs(last.y - r.y) < r.h * 0.5 && Math.abs(last.h - r.h) < r.h * 0.6 && r.x <= last.x + last.w + 3) {
        const x2 = Math.max(last.x + last.w, r.x + r.w), y1 = Math.min(last.y, r.y), y2 = Math.max(last.y + last.h, r.y + r.h);
        last.w = x2 - last.x; last.y = y1; last.h = y2 - y1;
      } else merged.push(Object.assign({}, r));
    }
    addItem({ t: kind, p: n - 1, rects: merged, c: color, o: kind === 'hl' ? 0.4 : 1 }, { history: first });
    first = false;
    made++;
  }
  window.getSelection().removeAllRanges();
  return made;
}

// ---- pointer interaction -----------------------------------------------------------------------------
let cur = null;                  // current gesture {kind, ...}
const pointers = new Set();

function lockScroll(target) {
  if (DRAW_TOOLS.includes(tool)) return true;
  if (!target || !target.closest) return false;
  if (tool === 'select' && (target.closest('.hit') || target.closest('.handle'))) return true;
  return false;
}

function toPage(svg, e) {
  const d = dims.get(parseInt(svg.dataset.page, 10));
  const r = svg.getBoundingClientRect();
  return { x: (e.clientX - r.left) * (d.W / r.width), y: (e.clientY - r.top) * (d.H / r.height), W: d.W, H: d.H, scale: r.width / d.W };
}
const svgOf = (t) => (t && t.closest ? t.closest('.annot-layer') : null);

function cancelCurrent() {
  if (cur && cur.svg) { const live = cur.svg.querySelector('#live'); if (live) live.innerHTML = ''; }
  cur = null;
}

function onPointerDown(e) {
  pointers.add(e.pointerId);
  if (pointers.size > 1) { cancelCurrent(); return; }
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const svg = svgOf(e.target);

  if (tool === 'select') {
    const hEl = e.target.closest && e.target.closest('.handle');
    const iEl = e.target.closest && e.target.closest('.hit');
    if (hEl) {
      const it = items.find((i) => i.id === +hEl.dataset.id);
      if (it && svg) cur = { kind: 'resize', it, h: hEl.dataset.h, svg, start: toPage(svg, e), orig: cloneItem(it), moved: false, id: e.pointerId };
      try { svg.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
    } else if (iEl && svg) {
      const it = items.find((i) => i.id === +iEl.dataset.id);
      if (it) {
        const wasSel = it.id === selId;
        if (!wasSel) select(it.id);
        const svg2 = layers.get(it.p + 1) || svg;
        cur = { kind: 'move', it, svg: svg2, start: toPage(svg2, e), orig: cloneItem(it), moved: false, wasSel, id: e.pointerId, movable: !it.rects };
        try { svg2.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
      }
    } else {
      cur = { kind: 'tapEmpty', x: e.clientX, y: e.clientY, t: Date.now(), id: e.pointerId };
    }
    return;
  }
  if (!svg || !svg.classList.contains('capture')) return;
  const pt = toPage(svg, e);
  try { svg.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
  if (tool === 'pen') {
    cur = { kind: 'pen', svg, pts: [[pt.x, pt.y]], id: e.pointerId, scale: pt.scale };
    drawLivePen();
  } else if (['rect', 'ell', 'line', 'arrow', 'cover', 'area', 'redact', 'link', 'field'].includes(tool)) {
    cur = { kind: 'shape', svg, a: pt, b: pt, id: e.pointerId };
  } else if (tool === 'erase') {
    cur = { kind: 'erase', svg, id: e.pointerId, hits: new Set(), pushed: false };
    eraseAt(e);
  } else if (TAP_TOOLS.includes(tool)) {
    cur = { kind: 'tap', svg, x: e.clientX, y: e.clientY, t: Date.now(), pt, id: e.pointerId };
  }
}

function drawLivePen() {
  const live = cur.svg.querySelector('#live');
  if (!live) return;
  live.innerHTML = `<path d="${inkPath(cur.pts)}" fill="none" stroke="${settings.penColor}" stroke-width="${settings.penWidth}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

function drawLiveShape() {
  const live = cur.svg.querySelector('#live');
  if (!live) return;
  const { a, b } = cur;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(a.x - b.x), h = Math.abs(a.y - b.y);
  const c = settings.shapeColor, sw = settings.shapeWidth;
  let s = '';
  if (tool === 'rect') s = `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" fill="none" stroke="${c}" stroke-width="${sw}"/>`;
  else if (tool === 'ell') s = `<ellipse cx="${f(x + w / 2)}" cy="${f(y + h / 2)}" rx="${f(w / 2)}" ry="${f(h / 2)}" fill="none" stroke="${c}" stroke-width="${sw}"/>`;
  else if (tool === 'cover') s = `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" fill="#ffffff" stroke="#999" stroke-width="${f(1 / b.scale)}" stroke-dasharray="4 3"/>`;
  else if (tool === 'area') s = `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" fill="${settings.hlColor}" opacity=".4"/>`;
  else if (tool === 'redact') s = `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" fill="#000" opacity=".75"/>`;
  else if (tool === 'link' || tool === 'field') s = `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" fill="rgba(194,59,59,.12)" stroke="#C23B3B" stroke-width="${f(1.5 / b.scale)}" stroke-dasharray="4 3"/>`;
  else s = `<line x1="${f(a.x)}" y1="${f(a.y)}" x2="${f(b.x)}" y2="${f(b.y)}" stroke="${c}" stroke-width="${sw}" stroke-linecap="round"/>`;
  live.innerHTML = s;
}

function eraseAt(e) {
  const el = document.elementFromPoint(e.clientX, e.clientY);
  const hit = el && el.closest ? el.closest('.hit') : null;
  if (!hit) return;
  const id = +hit.dataset.id;
  if (cur.hits.has(id)) return;
  cur.hits.add(id);
  if (!cur.pushed) { pushUndo(); cur.pushed = true; }
  removeItem(id, { history: false });
}

function onPointerMove(e) {
  if (!cur || e.pointerId !== cur.id) return;
  if (cur.kind === 'pen') {
    e.preventDefault();
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of (evs.length ? evs : [e])) {
      const pt = toPage(cur.svg, ev);
      const last = cur.pts[cur.pts.length - 1];
      if (Math.hypot(pt.x - last[0], pt.y - last[1]) * cur.scale >= 2.2) cur.pts.push([pt.x, pt.y]);
    }
    drawLivePen();
  } else if (cur.kind === 'shape') {
    e.preventDefault();
    cur.b = toPage(cur.svg, e);
    drawLiveShape();
  } else if (cur.kind === 'erase') {
    e.preventDefault();
    eraseAt(e);
  } else if (cur.kind === 'move' && cur.movable) {
    e.preventDefault();
    const p = toPage(cur.svg, e);
    const dx = p.x - cur.start.x, dy = p.y - cur.start.y;
    if (!cur.moved && Math.hypot(dx, dy) * p.scale < 6) return;
    if (!cur.moved) { cur.moved = true; cur.snap = snapshot(); cur.snap = cur.snap.map((i) => (i.id === cur.orig.id ? cloneItem(cur.orig) : i)); }
    translate(cur.it, cur.orig, dx, dy);
    rerenderItemPage(cur.it);
  } else if (cur.kind === 'resize') {
    e.preventDefault();
    const p = toPage(cur.svg, e);
    if (!cur.moved) { cur.moved = true; cur.snap = snapshot().map((i) => (i.id === cur.orig.id ? cloneItem(cur.orig) : i)); }
    resize(cur.it, cur.orig, cur.h, p, cur.start);
    rerenderItemPage(cur.it);
  } else if (cur.kind === 'tap' || cur.kind === 'tapEmpty') {
    if (Math.hypot(e.clientX - cur.x, e.clientY - cur.y) > 12) cur.kind = 'cancelled';
  }
}

function translate(it, o, dx, dy) {
  if (o.pts) it.pts = o.pts.map((p) => [p[0] + dx, p[1] + dy]);
  else if (o.t === 'line' || o.t === 'arrow') { it.x1 = o.x1 + dx; it.y1 = o.y1 + dy; it.x2 = o.x2 + dx; it.y2 = o.y2 + dy; }
  else if (o.rects) { /* markup is not movable */ }
  else { it.x = o.x + dx; it.y = o.y + dy; }
}

function resize(it, o, h, p) {
  const MIN = 10;
  if (h === 'p1') { it.x1 = p.x; it.y1 = p.y; return; }
  if (h === 'p2') { it.x2 = p.x; it.y2 = p.y; return; }
  if (it.t === 'text') { it.w = Math.max(40, p.x - o.x); return; }
  const left = h.includes('w'), top = h.includes('n');
  const ax = left ? o.x + o.w : o.x, ay = top ? o.y + o.h : o.y;      // fixed (opposite) corner
  let w = Math.max(MIN, Math.abs(p.x - ax)), hh = Math.max(MIN, Math.abs(p.y - ay));
  if (it.t === 'img') { const ratio = o.h / o.w; hh = w * ratio; }
  it.w = w; it.h = hh;
  it.x = left ? ax - w : ax;
  it.y = top ? ay - hh : ay;
}

function onPointerUp(e) {
  pointers.delete(e.pointerId);
  if (!cur || e.pointerId !== cur.id) return;
  const c = cur;
  cur = null;
  if (c.kind === 'pen') {
    const live = c.svg.querySelector('#live'); if (live) live.innerHTML = '';
    if (c.pts.length) addItem({ t: 'ink', p: parseInt(c.svg.dataset.page, 10) - 1, pts: c.pts, c: settings.penColor, w: settings.penWidth });
  } else if (c.kind === 'shape') {
    const live = c.svg.querySelector('#live'); if (live) live.innerHTML = '';
    const { a, b } = c;
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(a.x - b.x), h = Math.abs(a.y - b.y);
    const p = parseInt(c.svg.dataset.page, 10) - 1;
    if (Math.max(w, h) * a.scale < 12) return;
    const col = settings.shapeColor, w2 = settings.shapeWidth;
    if (tool === 'rect') addItem({ t: 'rect', p, x, y, w, h, c: col, w2, fill: null }, { select: false });
    else if (tool === 'ell') addItem({ t: 'ell', p, x, y, w, h, c: col, w2 });
    else if (tool === 'cover') addItem({ t: 'cover', p, x, y, w, h, c: '#ffffff' });
    else if (tool === 'area') addItem({ t: 'area', p, x, y, w, h, c: settings.hlColor, o: 0.4 });
    else if (tool === 'redact') addItem({ t: 'redact', p, x, y, w, h, c: '#000000' });
    else if (tool === 'link' || tool === 'field') { const it = addItem({ t: tool, p, x, y, w, h, c: '#C23B3B' }); if (hooks.shapeMade) hooks.shapeMade(it); }
    else addItem({ t: tool, p, x1: a.x, y1: a.y, x2: b.x, y2: b.y, c: col, w2 });
  } else if (c.kind === 'tap' && Date.now() - c.t < 600) {
    placeAt(c.svg, c.pt);
  } else if (c.kind === 'move') {
    if (c.moved) { undoStack.push(c.snap); redoStack = []; emit(); }
    else if (c.wasSel && c.it.t === 'text' && hooks.editText) hooks.editText(c.it, false);
    else if (c.wasSel && c.it.t === 'note' && hooks.editNote) hooks.editNote(c.it, false);
    else if (c.wasSel && (c.it.t === 'link' || c.it.t === 'field') && hooks.shapeMade) hooks.shapeMade(c.it, true);
  } else if (c.kind === 'resize') {
    if (c.moved) { undoStack.push(c.snap); redoStack = []; emit(); }
  } else if (c.kind === 'tapEmpty' && Date.now() - c.t < 500) {
    if (selId != null) select(null);
    if (hooks.tapEmpty) hooks.tapEmpty();
  }
}

function onPointerCancel(e) {
  pointers.delete(e.pointerId);
  if (cur && cur.id === e.pointerId) {
    if ((cur.kind === 'move' || cur.kind === 'resize') && cur.moved) { Object.assign(cur.it, cur.orig); rerenderItemPage(cur.it); }
    cancelCurrent();
  }
}

function placeAt(svg, pt) {
  const p = parseInt(svg.dataset.page, 10) - 1;
  if (tool === 'text') {
    const w = Math.min(200, Math.max(80, pt.W - pt.x - 8));
    const it = addItem({ t: 'text', p, x: Math.max(4, Math.min(pt.x, pt.W - 90)), y: Math.max(4, pt.y - settings.textSize / 2), w, h: 24, text: '', size: settings.textSize, c: settings.textColor, font: 'helv', bold: false, italic: false, align: 'auto' }, { select: false });
    setTool('select');
    select(it.id);
    if (hooks.editText) hooks.editText(it, true);
  } else if (tool === 'sig') {
    if (hooks.pickSignature) hooks.pickSignature({ p, x: pt.x, y: pt.y, W: pt.W, H: pt.H });
  } else if (tool === 'stamp') {
    if (hooks.pickStamp) hooks.pickStamp({ p, x: pt.x, y: pt.y, W: pt.W, H: pt.H });
  } else if (tool === 'note') {
    const it = addItem({ t: 'note', p, x: Math.max(2, Math.min(pt.x - 10, pt.W - 24)), y: Math.max(2, Math.min(pt.y - 10, pt.H - 24)), w: 22, h: 22, text: '', c: '#FFC53D' }, { select: false });
    setTool('select'); select(it.id);
    if (hooks.editNote) hooks.editNote(it, true);
  } else if (tool === 'edittext') {
    if (hooks.editBlock) hooks.editBlock({ p, x: pt.x, y: pt.y, W: pt.W, H: pt.H });
  } else if (tool === 'img') {
    if (hooks.pickImage) hooks.pickImage({ p, x: pt.x, y: pt.y, W: pt.W, H: pt.H });
  }
}

/** Places a picture (signature / photo) centred on (cx,cy), sized to ~widthPts. */
export function placeImage({ p, cx, cy, W, H, src, w, h, kind }) {
  const targetW = Math.min(kind === 'sig' ? 150 : 220, W * 0.6);
  const ww = targetW, hh = (targetW * h) / w;
  const x = Math.max(4, Math.min(cx - ww / 2, W - ww - 4));
  const y = Math.max(4, Math.min(cy - hh / 2, H - hh - 4));
  const it = addItem({ t: 'img', p, x, y, w: ww, h: hh, src, kind }, { select: false });
  setTool('select');
  select(it.id);
}

export const getBlocks = (n) => blocks.get(n) || [];
export const pageSize = pageDims;
export function visiblePage() { return viewer ? viewer.currentPageNumber : 1; }
