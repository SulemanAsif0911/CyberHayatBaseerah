// Reader screen: PDF.js viewer, gestures, search, contents, view settings.
import { S, actions, show, syncBars } from './app.js';
import * as Native from './bridge.js';
import * as Annots from './annots.js';
import { settings, saveSettings, upsertRecent, findRecent } from './store.js';
import { $, $$, h, ic, esc, toast, openSheet, openMenu, dialog, promptDialog, confirmDialog, fmtSize, baseName, clamp, hasOverlay } from './ui.js';
import { renderPage } from './pdfops.js';
import { PdfiumViewer } from './pdfview.js';

const pdfjsLib = window.pdfjsLib;
const SCROLL = { vertical: 0, horizontal: 1, page: 3 };

export let pdfViewer = null, eventBus = null;
let container, viewerEl, els = {};
let pendingRestore = null, fitWidthScale = 0, saveTimer = 0;
const readerListeners = new Set();
export const onReader = (fn) => { readerListeners.add(fn); return () => readerListeners.delete(fn); };
const fire = (ev, data) => readerListeners.forEach((fn) => fn(ev, data));

// ======================================================================= build
export function initReader() {
  const root = document.getElementById('screen-reader');
  root.innerHTML = `
    <div class="appbar reader-chrome" id="rd-bar-view">
      <button class="icon-btn" id="rd-back" aria-label="Back">${ic('arrow-left')}</button>
      <div class="title"><span id="rd-title"></span><small id="rd-sub"></small></div>
      <button class="icon-btn" id="rd-search" aria-label="Search">${ic('search')}</button>
      <button class="icon-btn" id="rd-contents" aria-label="Contents">${ic('list')}</button>
      <button class="icon-btn" id="rd-more" aria-label="More">${ic('ellipsis-vertical')}<i class="dot" id="rd-dirty" hidden></i></button>
    </div>
    <div class="appbar reader-chrome" id="rd-bar-edit" hidden>
      <button class="icon-btn" id="ed-done" aria-label="Done editing">${ic('x')}</button>
      <div class="title">Edit</div>
      <button class="icon-btn" id="ed-undo" aria-label="Undo">${ic('undo-2')}</button>
      <button class="icon-btn" id="ed-redo" aria-label="Redo">${ic('redo-2')}</button>
      <button class="btn primary sm" id="ed-save" style="margin:0 6px">${ic('save', 'sm')} Save</button>
    </div>
    <div class="reader-body" id="rd-body">
      <div id="viewerContainer"><div id="viewer" class="pdfViewer"></div></div>
      <div class="loading-veil" id="rd-loading"><div class="spinner"></div><div id="rd-loading-msg">Opening…</div></div>
      <div class="searchbar" id="rd-searchbar" hidden>
        <button class="icon-btn" id="sr-close" aria-label="Close search">${ic('arrow-left')}</button>
        <input id="sr-input" type="search" placeholder="Search in document" autocomplete="off" enterkeyhint="search">
        <span class="count" id="sr-count"></span>
        <button class="icon-btn" id="sr-prev" aria-label="Previous">${ic('chevron-up')}</button>
        <button class="icon-btn" id="sr-next" aria-label="Next">${ic('chevron-down')}</button>
      </div>
      <div class="selbar" id="rd-selbar" hidden></div>
      <button class="fab" id="rd-edit">${ic('pen-line')} Edit</button>
      <button class="page-pill" id="rd-pill" aria-label="Go to page"></button>
      <div class="dock" id="ed-dock" hidden>
        <div class="propbar" id="ed-prop"></div>
        <div class="tools" id="ed-tools"></div>
      </div>
    </div>`;
  container = $('#viewerContainer', root);
  viewerEl = $('#viewer', root);
  ['back', 'title', 'sub', 'search', 'contents', 'more', 'dirty', 'loading', 'loading-msg', 'searchbar', 'pill', 'edit'].forEach((k) => { els[k] = $('#rd-' + k, root); });
  els.root = root;

  pdfViewer = new PdfiumViewer({ container, viewer: viewerEl });
  eventBus = pdfViewer.bus;
  window.__pdfViewer = pdfViewer;
  Annots.attach(pdfViewer, container);

  eventBus.on('pagesinit', onPagesInit);
  eventBus.on('pagechanging', (e) => { updatePill(); if (S.doc) S.doc.page = e.pageNumber; scheduleProgressSave(); fire('page', e.pageNumber); });
  eventBus.on('pagerender', (e) => Annots.ensureLayer(e.pageNumber));
  eventBus.on('pagerendered', (e) => Annots.ensureLayer(e.pageNumber));
  eventBus.on('scalechanging', (e) => {
    if (e.presetValue === 'page-width') fitWidthScale = e.scale;
    Annots.onScale();
  });
  eventBus.on('updatefindmatchescount', (e) => updateFind(e.matchesCount));
  eventBus.on('updatefindcontrolstate', (e) => updateFind(e.matchesCount, e.state));

  els.back.addEventListener('click', () => readerBack());
  els.search.addEventListener('click', openSearch);
  els.contents.addEventListener('click', openContents);
  els.more.addEventListener('click', openOverflow);
  els.pill.addEventListener('click', gotoDialog);
  $('#sr-close', root).addEventListener('click', closeSearch);
  $('#sr-next', root).addEventListener('click', () => findAgain(false));
  $('#sr-prev', root).addEventListener('click', () => findAgain(true));
  const si = $('#sr-input', root);
  si.addEventListener('input', () => doFind(si.value));
  si.addEventListener('keydown', (e) => { if (e.key === 'Enter') findAgain(e.shiftKey); });

  initGestures();
  // external links open in the system browser / mail app (the WebView itself never navigates away)
  container.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    if (/^(https?:|mailto:|tel:)/i.test(href)) { e.preventDefault(); e.stopPropagation(); Native.openExternal(href); }
  }, true);
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', () => { if (document.hidden) persistProgress(); });
  window.__native.on('pickCancelled', () => { });
  applyReaderSettings();
}

export const readerEls = () => ({ root: els.root, container, viewerEl, body: $('#rd-body', els.root) });

// ======================================================================= document session
function makeTask(bytes, password) {
  return pdfjsLib.getDocument({ data: bytes.slice(), password });
}

async function loadPdf(doc, bytes) {
  const task = makeTask(bytes, doc.password);
  task.onPassword = async (update, reason) => {
    doc.encrypted = true;
    const pw = await promptDialog('Password required', '', {
      type: 'password', message: reason === 2 ? 'That password was incorrect. Try again.' : 'This PDF is protected. Enter the password to open it.', ok: 'Unlock', placeholder: 'Password',
    });
    if (pw === null) { task.destroy(); return; }
    doc.password = pw;
    update(pw);
  };
  const pdf = await task.promise;
  try { pdf.annotationStorage.onSetModified = () => fire('forms'); pdf.annotationStorage.onResetModified = () => fire('forms'); } catch (e) { /* older API */ }
  return pdf;
}

function setLoading(on, msg) {
  els.loading.hidden = !on;
  if (msg) $('#rd-loading-msg', els.root).textContent = msg;
}

/** Opens a document. info: {id,name,size,uri,writable,blob?}; opts.bytes for in-memory docs. */
export async function openDocument(info, opts = {}) {
  if (S.doc) await teardown();
  show('reader');
  S.editing = false;
  document.getElementById('screen-reader').classList.remove('edit-on');
  $('#rd-bar-view', els.root).hidden = false; $('#rd-bar-edit', els.root).hidden = true; $('#ed-dock', els.root).hidden = true;
  closeSearchSilently();
  els.title.textContent = info.name;
  els.sub.textContent = '';
  setLoading(true, 'Opening…');
  syncBars();
  const doc = { id: info.id, name: info.name, size: info.size, uri: info.uri || '', writable: !!info.writable, blob: info.blob, bytes: null, pdf: null, numPages: 0, encrypted: false, modified: false, isNew: !!opts.isNew, page: 1, password: undefined };
  S.doc = doc;
  try {
    const bytes = opts.bytes || (await Native.docBytes(info));
    if (!bytes || bytes.length < 8) throw new Error('The file is empty.');
    doc.bytes = bytes;
    doc.size = bytes.length;
    const rec = findRecent(doc.id);
    pendingRestore = { page: opts.page || (settings.rememberPage && rec && rec.page) || 1 };
    doc.pdf = await loadPdf(doc, bytes);
    doc.numPages = doc.pdf.numPages;
    Annots.reset();
    pdfViewer.setDocument(doc.pdf);
    els.sub.textContent = doc.numPages + (doc.numPages === 1 ? ' page' : ' pages') + ' · ' + fmtSize(doc.size);
    if (!doc.isNew) {
      upsertRecent({ id: doc.id, name: doc.name, size: doc.size, uri: doc.uri, writable: doc.writable, opened: Date.now(), pages: doc.numPages });
    }
    Native.keepScreenOn(settings.keepAwake);
    fire('opened', doc);
  } catch (e) {
    console.error(e);
    const msg = e && e.name === 'PasswordException' ? 'The password was not accepted.' : e && e.name === 'InvalidPDFException' ? 'This file is not a valid PDF.' : (e && e.message) || 'Unknown error';
    S.doc = null;
    setLoading(false);
    show('home');
    actions.refreshHome && actions.refreshHome();
    toast('Could not open file: ' + msg, { error: true, ms: 5000 });
  }
}

/** Replaces the current document's content (after saving / page operations). */
export async function reloadBytes(bytes, { modified = false, keepView = true } = {}) {
  const doc = S.doc;
  if (!doc) return;
  const page = pdfViewer.currentPageNumber, scale = pdfViewer.currentScaleValue;
  const old = doc.pdf;
  doc.bytes = bytes; doc.size = bytes.length; doc.modified = modified;
  doc.pdf = await loadPdf(doc, bytes);
  doc.numPages = doc.pdf.numPages;
  pendingRestore = keepView ? { page: Math.min(page, doc.numPages), scale: /^[\d.]+$/.test(scale) ? parseFloat(scale) : null, scaleValue: scale } : { page: 1 };
  pdfViewer.setDocument(doc.pdf);
  if (old) { try { old.destroy(); } catch (e) { /* ignore */ } }
  els.sub.textContent = doc.numPages + (doc.numPages === 1 ? ' page' : ' pages') + ' · ' + fmtSize(doc.size);
  fire('reloaded', doc);
}

async function teardown() {
  persistProgress();
  Annots.reset();
  try { pdfViewer.setDocument(null); } catch (e) { /* ignore */ }
  const d = S.doc;
  S.doc = null;
  if (d && d.pdf) { try { d.pdf.destroy(); } catch (e) { /* ignore */ } }
}

export function isDirty() {
  const d = S.doc;
  if (!d) return false;
  const forms = d.pdf && d.pdf.annotationStorage ? d.pdf.annotationStorage.size > 0 : false;
  return d.modified || Annots.count() > 0 || forms;
}

export async function closeReader({ force = false } = {}) {
  if (!S.doc) { show('home'); return true; }
  if (!force && isDirty()) {
    const choice = await dialog({
      title: 'Save changes?', message: 'This document has changes that have not been saved.', cancelValue: 'cancel',
      actions: [{ label: 'Cancel', value: 'cancel' }, { label: 'Discard', value: 'discard', danger: true }, { label: 'Save', value: 'save', primary: true }],
    });
    if (choice === 'cancel' || choice == null) return false;
    if (choice === 'discard') fire('discard', S.doc);
    if (choice === 'save') { const ok = await actions.save({ mode: 'auto' }); if (!ok) return false; }
  }
  Native.setFullscreen(false);
  Native.keepScreenOn(false);
  await teardown();
  show('home');
  actions.refreshHome && actions.refreshHome();
  return true;
}

function persistProgress() {
  const d = S.doc;
  if (!d || d.isNew || !pdfViewer || !pdfViewer.pagesCount) return;
  upsertRecent({ id: d.id, page: pdfViewer.currentPageNumber, pages: d.numPages });
}
function scheduleProgressSave() { clearTimeout(saveTimer); saveTimer = setTimeout(persistProgress, 800); }

async function onPagesInit() {
  const r = pendingRestore || {};
  pendingRestore = null;
  applyScrollMode();
  const sv = r.scaleValue && !/^[\d.]+$/.test(r.scaleValue) ? r.scaleValue : null;
  pdfViewer.currentScaleValue = r.scale ? String(r.scale) : (sv || 'page-width');
  if (r.page && r.page > 1) pdfViewer.currentPageNumber = r.page;
  setLoading(false);
  updatePill();
  els.root.classList.remove('chrome-hidden');
  makeThumbnailIfNeeded();
}

async function makeThumbnailIfNeeded() {
  const d = S.doc;
  if (!d || d.isNew) return;
  const rec = findRecent(d.id);
  if (rec && rec.thumb && !d.modified) return;
  try {
    const c = await renderPage(d.pdf, 1, { width: 120 });
    upsertRecent({ id: d.id, thumb: c.toDataURL('image/jpeg', 0.7), pages: d.numPages });
  } catch (e) { /* thumbnails are optional */ }
}

// ======================================================================= UI bits
function updatePill() {
  if (!pdfViewer || !S.doc) return;
  els.pill.textContent = pdfViewer.currentPageNumber + ' / ' + S.doc.numPages;
}

async function gotoDialog() {
  if (!S.doc) return;
  const v = await promptDialog('Go to page', String(pdfViewer.currentPageNumber), { type: 'number', min: 1, max: S.doc.numPages, message: `Enter a page from 1 to ${S.doc.numPages}.`, ok: 'Go' });
  const n = parseInt(v, 10);
  if (n >= 1 && n <= S.doc.numPages) pdfViewer.currentPageNumber = n;
}

export function setChrome(visible) {
  els.root.classList.toggle('chrome-hidden', !visible);
  Native.setFullscreen(!visible);
  setTimeout(() => pdfViewer && pdfViewer.update(), 60);
}
const chromeVisible = () => !els.root.classList.contains('chrome-hidden');

function applyScrollMode() {
  pdfViewer.scrollMode = SCROLL[settings.scrollMode] ?? 0;
  container.classList.toggle('page-mode', settings.scrollMode === 'page');
}
export function applyReaderSettings() {
  els.root.classList.toggle('pdf-night', settings.pageTheme === 'night');
  els.root.classList.toggle('pdf-sepia', settings.pageTheme === 'sepia');
  if (S.doc && pdfViewer && pdfViewer.pagesCount) { applyScrollMode(); }
  Native.keepScreenOn(S.screen === 'reader' && settings.keepAwake);
}

function onResize() {
  if (!pdfViewer || !S.doc || !pdfViewer.pagesCount) return;
  const v = pdfViewer.currentScaleValue;
  if (v === 'page-width' || v === 'page-fit' || v === 'auto' || v === 'page-actual') {
    clearTimeout(onResize.t);
    onResize.t = setTimeout(() => { pdfViewer.currentScaleValue = v; pdfViewer.update(); }, 120);
  }
}

// ---- back handling
export function readerBack() {
  if (!els.searchbar.hidden) { closeSearch(); return true; }
  if (window.getSelection && window.getSelection().toString()) { window.getSelection().removeAllRanges(); return true; }
  if (S.editing) { actions.exitEditing(); return true; }
  if (!chromeVisible()) { setChrome(true); return true; }
  closeReader();
  return true;
}

// ======================================================================= search
function openSearch() {
  if (!S.doc) return;
  els.searchbar.hidden = false;
  const i = $('#sr-input', els.root);
  i.focus(); i.select();
}
function closeSearchSilently() {
  els.searchbar.hidden = true;
  if (eventBus) eventBus.dispatch('findbarclose', { source: window });
  const c = $('#sr-count', els.root); if (c) c.textContent = '';
}
function closeSearch() { closeSearchSilently(); $('#sr-input', els.root).blur(); }
function doFind(q) {
  if (!q) { eventBus.dispatch('findbarclose', { source: window }); $('#sr-count', els.root).textContent = ''; return; }
  eventBus.dispatch('find', { source: window, type: '', query: q, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: false, matchDiacritics: true });
}
function findAgain(prev) {
  const q = $('#sr-input', els.root).value;
  if (!q) return;
  eventBus.dispatch('find', { source: window, type: 'again', query: q, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: prev, matchDiacritics: true });
}
function updateFind(mc, state) {
  const c = $('#sr-count', els.root);
  if (!mc) return;
  if (state === 3 /* PENDING */) { c.textContent = '…'; return; }
  c.textContent = mc.total ? `${mc.current}/${mc.total}` : ($('#sr-input', els.root).value ? 'None' : '');
}

// ======================================================================= gestures
let tapState = null, lastTap = { t: 0, x: 0, y: 0 }, chromeTimer = 0;

function initGestures() {
  container.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1) {
      const t = e.touches[0];
      tapState = { x: t.clientX, y: t.clientY, t: Date.now(), target: e.target, moved: false };
    } else { tapState = null; clearTimeout(chromeTimer); }
  }, { passive: true });

  container.addEventListener('touchmove', (e) => {
    if (tapState && e.touches.length === 1) {
      const t = e.touches[0];
      if (Math.hypot(t.clientX - tapState.x, t.clientY - tapState.y) > 10) tapState.moved = true;
    }
  }, { passive: true });

  const end = (e) => {
    if (!tapState || e.touches.length) return;
    const ts = tapState; tapState = null;
    const t = e.changedTouches[0];
    const dx = t.clientX - ts.x, dy = t.clientY - ts.y, dt = Date.now() - ts.t;
    // page-by-page mode: horizontal swipe turns the page
    if (settings.scrollMode === 'page' && S.doc && Math.abs(dx) > 70 && Math.abs(dy) < 60 && dt < 500 && Annots.getTool() === 'none') {
      const atL = container.scrollLeft <= 1, atR = container.scrollLeft + container.clientWidth >= container.scrollWidth - 1;
      if (dx < 0 && atR) { pdfViewer.nextPage(); container.scrollTop = 0; return; }
      if (dx > 0 && atL) { pdfViewer.previousPage(); container.scrollTop = 0; return; }
    }
    if (ts.moved || dt > 350) return;
    handleTap(ts, t);
  };
  container.addEventListener('touchend', end, { passive: true });
  container.addEventListener('touchcancel', () => { tapState = null; }, { passive: true });
}

function handleTap(ts, t) {
  if (S.editing || Annots.getTool() !== 'none') return;
  const tgt = ts.target;
  if (tgt && tgt.closest && tgt.closest('a, input, select, textarea, button, .annotationLayer section, .annotationLayer a')) return;
  if (window.getSelection().toString()) return;
  const now = Date.now();
  if (now - lastTap.t < 300 && Math.hypot(ts.x - lastTap.x, ts.y - lastTap.y) < 40) {
    clearTimeout(chromeTimer);
    lastTap.t = 0;
    const cur = pdfViewer.currentScale;
    if (fitWidthScale && Math.abs(cur - fitWidthScale) / fitWidthScale < 0.08) pdfViewer.zoomAnimated(fitWidthScale * 2.4, ts.x, ts.y);
    else pdfViewer.currentScaleValue = 'page-width';
    return;
  }
  lastTap = { t: now, x: ts.x, y: ts.y };
  clearTimeout(chromeTimer);
  chromeTimer = setTimeout(() => setChrome(!chromeVisible()), 290);
}

// ======================================================================= contents sheet
async function openContents() {
  if (!S.doc) return;
  const pdf = S.doc.pdf;
  const wrap = h('<div></div>');
  const seg = h(`<div class="seg" style="margin:4px 0 12px"><button data-t="pages" class="on">Pages</button><button data-t="outline">Outline</button><button data-t="marks">Bookmarks</button></div>`);
  const pane = h('<div></div>');
  wrap.append(seg, pane);
  const sheet = openSheet({ title: 'Contents', html: wrap, full: true, onClose: () => { cancelThumbs = true; } });
  let cancelThumbs = false;

  const show = (tab) => {
    $$('button', seg).forEach((b) => b.classList.toggle('on', b.dataset.t === tab));
    pane.innerHTML = '';
    if (tab === 'pages') renderThumbs();
    else if (tab === 'outline') renderOutline();
    else renderMarks();
  };
  seg.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) show(b.dataset.t); });

  function renderThumbs() {
    cancelThumbs = false;
    const grid = h('<div class="thumbs"></div>');
    const cur = pdfViewer.currentPageNumber;
    for (let n = 1; n <= S.doc.numPages; n++) {
      const it = h(`<button class="thumb-item ${n === cur ? 'cur' : ''}" data-n="${n}"><div class="pg"></div><span>${n}</span></button>`);
      grid.appendChild(it);
    }
    pane.appendChild(grid);
    const queue = [];
    let busy = false;
    const pump = async () => {
      if (busy) return; busy = true;
      while (queue.length && !cancelThumbs) {
        const el = queue.shift();
        try {
          const c = await renderPage(pdf, +el.dataset.n, { width: 220 });
          $('.pg', el).appendChild(c);
        } catch (e) { /* skip */ }
      }
      busy = false;
    };
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting && !en.target.dataset.done) { en.target.dataset.done = '1'; queue.push(en.target); } });
      pump();
    }, { root: sheet.body, rootMargin: '300px' });
    $$('.thumb-item', grid).forEach((el) => io.observe(el));
    grid.addEventListener('click', (e) => { const b = e.target.closest('.thumb-item'); if (b) { pdfViewer.currentPageNumber = +b.dataset.n; sheet.close(true); } });
    setTimeout(() => { const c = $('.cur', grid); if (c) c.scrollIntoView({ block: 'center' }); }, 50);
  }

  async function renderOutline() {
    pane.innerHTML = '<div class="hint">Loading…</div>';
    let outline = null;
    try { outline = await pdf.getOutline(); } catch (e) { /* none */ }
    pane.innerHTML = '';
    if (!outline || !outline.length) { pane.innerHTML = '<div class="empty">' + ic('list-tree') + '<div>This document has no outline.</div></div>'; return; }
    const build = (list, depth, parent) => {
      list.forEach((o) => {
        const row = h(`<div><button class="outline-item" style="padding-left:${4 + depth * 18}px"><span class="tw">${o.items && o.items.length ? ic('chevron-right', 'sm') : ''}</span><span class="t" ${o.bold ? 'style="font-weight:700"' : ''}>${esc(o.title || 'Untitled')}</span></button><div class="kids" hidden></div></div>`);
        const btn = $('.outline-item', row), kids = $('.kids', row), tw = $('.tw', row);
        if (o.items && o.items.length) {
          build(o.items, depth + 1, kids);
          tw.addEventListener('click', (e) => { e.stopPropagation(); kids.hidden = !kids.hidden; tw.style.transform = kids.hidden ? '' : 'rotate(90deg)'; });
        }
        btn.addEventListener('click', () => {
          if (o.url) { Native.openExternal(o.url); return; }
          if (o.pageIndex !== null && o.pageIndex !== undefined) { pdfViewer.currentPageNumber = o.pageIndex + 1; sheet.close(true); }
        });
        parent.appendChild(row);
      });
    };
    build(outline, 0, pane);
  }

  function marks() { const r = findRecent(S.doc.id); return (r && r.marks) || S.doc.marks || []; }
  function renderMarks() {
    const list = marks().slice().sort((a, b) => a - b);
    const addBtn = h(`<button class="btn block" style="margin-bottom:10px">${ic('bookmark')} Bookmark page ${pdfViewer.currentPageNumber}</button>`);
    addBtn.addEventListener('click', () => { toggleBookmark(); show('marks'); });
    pane.appendChild(addBtn);
    if (!list.length) { pane.appendChild(h('<div class="empty">' + ic('bookmark') + '<div>No bookmarks yet.</div></div>')); return; }
    list.forEach((n) => {
      const row = h(`<button class="row">${ic('bookmark')}<span class="grow">Page ${n}</span></button>`);
      row.addEventListener('click', () => { pdfViewer.currentPageNumber = n; sheet.close(true); });
      pane.appendChild(row);
    });
  }
  show('pages');
}

export function toggleBookmark() {
  const d = S.doc; if (!d) return;
  const n = pdfViewer.currentPageNumber;
  const rec = findRecent(d.id);
  const marks = new Set((rec && rec.marks) || d.marks || []);
  if (marks.has(n)) { marks.delete(n); toast('Bookmark removed'); } else { marks.add(n); toast('Page ' + n + ' bookmarked'); }
  d.marks = Array.from(marks);
  if (!d.isNew) upsertRecent({ id: d.id, marks: d.marks });
}

// ======================================================================= menus & sheets
function openOverflow() {
  if (!S.doc) return;
  openMenu([
    ...(isDirty() ? [{ icon: 'save', label: 'Save changes', onClick: () => actions.save({ mode: 'auto' }) }] : []),
    { icon: 'pen-line', label: 'Edit & annotate', onClick: () => actions.startEditing() },
    { icon: 'bookmark', label: 'Bookmark this page', onClick: toggleBookmark },
    { icon: 'volume-2', label: 'Read aloud', onClick: () => actions.readAloud() },
    { icon: 'list', label: 'Highlights & notes', onClick: () => actions.annotationsList() },
    { icon: 'scan', label: 'Trim margins', onClick: () => actions.trimMargins() },
    { icon: 'sliders-horizontal', label: 'View settings', onClick: openViewSettings },
    { hr: true },
    { icon: 'share-2', label: 'Share', onClick: () => actions.share() },
    { icon: 'save', label: 'Save a copy…', onClick: () => actions.save({ mode: 'saveas' }) },
    { icon: 'printer', label: 'Print / Save as PDF', onClick: () => actions.print() },
    { hr: true },
    { icon: 'layout-grid', label: 'Organize pages', onClick: () => actions.organize() },
    { icon: 'scissors', label: 'Split / extract pages', onClick: () => actions.splitCurrent() },
    { icon: 'images', label: 'Export pages as images', onClick: () => actions.exportImages() },
    { icon: 'hash', label: 'Add page numbers', onClick: () => actions.pageNumbers() },
    { icon: 'panel-top', label: 'Headers, footers & Bates', onClick: () => actions.headerFooter() },
    { icon: 'droplets', label: 'Add watermark', onClick: () => actions.watermark() },
    { icon: 'lock', label: 'Protect with password', onClick: () => actions.protect() },
    ...(S.doc && S.doc.encrypted ? [{ icon: 'lock', label: 'Remove password', onClick: () => actions.unlock() }] : []),
    { icon: 'download', label: 'Compress PDF', onClick: () => actions.compress() },
    { icon: 'eraser', label: 'Remove hidden data', onClick: () => actions.cleanHidden() },
    { icon: 'layers', label: 'Flatten', onClick: () => actions.flatten() },
    { icon: 'table', label: 'Convert to Excel', onClick: () => actions.convertExcel() },
    { icon: 'star', label: 'Add to favourites', onClick: () => actions.toggleFav() },
    { icon: 'file-output', label: 'Convert to Word', onClick: () => actions.convertWord() },
    { icon: 'file-type', label: 'Extract text (.txt)', onClick: () => actions.convertText() },
    { hr: true },
    { icon: 'info', label: 'Document info', onClick: openInfo },
  ]);
}

export function openViewSettings() {
  const wrap = h('<div></div>');
  const render = () => {
    const zoomChips = [['page-width', 'Fit width'], ['page-fit', 'Fit page'], ['page-actual', '100%'], ['1.5', '150%'], ['2', '200%']];
    wrap.innerHTML = `
      <div class="group-title">Page layout</div>
      <div class="seg" data-k="scrollMode"><button data-v="vertical" class="${settings.scrollMode === 'vertical' ? 'on' : ''}">Scroll</button><button data-v="horizontal" class="${settings.scrollMode === 'horizontal' ? 'on' : ''}">Horizontal</button><button data-v="page" class="${settings.scrollMode === 'page' ? 'on' : ''}">Page by page</button></div>
      <div class="group-title">Zoom</div>
      <div class="chips" id="zoomChips">${zoomChips.map(([v, l]) => `<button class="chip ${pdfViewer.currentScaleValue === v ? 'on' : ''}" data-z="${v}">${l}</button>`).join('')}</div>
      <div class="group-title">Page colour</div>
      <div class="seg" data-k="pageTheme"><button data-v="normal" class="${settings.pageTheme === 'normal' ? 'on' : ''}">Normal</button><button data-v="night" class="${settings.pageTheme === 'night' ? 'on' : ''}">Night</button><button data-v="sepia" class="${settings.pageTheme === 'sepia' ? 'on' : ''}">Sepia</button></div>
      <div class="group-title">Reading</div>
      <button class="row" data-k="keepAwake"><span class="grow">Keep screen on<div class="sub">Prevents the display from sleeping while you read</div></span><span class="switch ${settings.keepAwake ? 'on' : ''}"></span></button>
      <button class="row" id="vs-full">${ic('maximize')}<span class="grow">Full screen<div class="sub">Hide toolbars — tap the page to bring them back</div></span></button>`;
  };
  render();
  const sheet = openSheet({ title: 'View settings', html: wrap });
  wrap.addEventListener('click', (e) => {
    const seg = e.target.closest('.seg button');
    if (seg) { settings[seg.parentElement.dataset.k] = seg.dataset.v; saveSettings(); applyReaderSettings(); render(); return; }
    const z = e.target.closest('[data-z]');
    if (z) { pdfViewer.currentScaleValue = z.dataset.z; container.scrollLeft = 0; setTimeout(render, 80); return; }
    const k = e.target.closest('[data-k="keepAwake"]');
    if (k) { settings.keepAwake = !settings.keepAwake; saveSettings(); applyReaderSettings(); render(); return; }
    if (e.target.closest('#vs-full')) { sheet.close(true); setTimeout(() => setChrome(false), 80); }
  });
}

function pdfDate(s) {
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(s || '');
  if (!m) return s || '';
  const d = new Date(+m[1], (+m[2] || 1) - 1, +m[3] || 1, +m[4] || 0, +m[5] || 0, +m[6] || 0);
  return d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

async function openInfo() {
  const d = S.doc; if (!d) return;
  let meta = { info: {} };
  try { meta = await d.pdf.getMetadata(); } catch (e) { /* ignore */ }
  const i = meta.info || {};
  let size = '';
  try { const p = await d.pdf.getPage(1); const v = p.getViewport({ scale: 1 }); size = `${Math.round(v.width * 25.4 / 72)} × ${Math.round(v.height * 25.4 / 72)} mm`; } catch (e) { /* ignore */ }
  const rows = [
    ['File name', d.name], ['File size', fmtSize(d.bytes ? d.bytes.length : d.size)], ['Pages', d.numPages], ['Page size', size],
    ['Title', i.Title], ['Author', i.Author], ['Subject', i.Subject], ['Keywords', i.Keywords],
    ['Creator', i.Creator], ['Producer', i.Producer], ['Created', pdfDate(i.CreationDate)], ['Modified', pdfDate(i.ModDate)],
    ['PDF version', i.PDFFormatVersion], ['Protected', d.encrypted ? 'Yes (password)' : 'No'],
  ].filter((r) => r[1] !== undefined && r[1] !== '' && r[1] !== null);
  openSheet({ title: 'Document info', html: rows.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('') });
}

// ---- helpers used by other modules -------------------------------------------------------
export function setDockHeightVar() {
  const dock = $('#ed-dock', els.root);
  els.root.style.setProperty('--dock-h', (dock.offsetHeight || 124) + 'px');
}
export const currentPage = () => (pdfViewer ? pdfViewer.currentPageNumber : 1);
export { updatePill };
