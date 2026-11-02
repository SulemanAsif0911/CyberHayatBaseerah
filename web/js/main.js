// Bootstrap + routing.
import { S, actions, show, applyTheme, onScreen } from './app.js';
import * as Native from './bridge.js';
import * as Annots from './annots.js';
import { settings, findRecent, recentIds, upsertRecent } from './store.js';
import { $, toast, closeTopOverlay, hasOverlay } from './ui.js';
import { initHome } from './home.js';
import { initAppLock } from './applock.js';
import { initI18n } from './i18n.js';
import { initReader, openDocument, closeReader, readerBack, applyReaderSettings, isDirty } from './viewer.js';
import { initEditor, buildFinalBytes } from './editor.js';
import { openOrganize, organizeBack } from './organize.js';
import { mergeTool, imagesTool, splitPicker, splitCurrent, exportImages, pdfToPicturesPicker, pageNumbers, watermark } from './tools.js';
import { reloadBytes } from './viewer.js';
import { openScanner, scanBack } from './scan.js';
import { protectSheet, unlockCurrent, compressSheet, protectPicker, compressPicker } from './more.js';
import { convertScreen, pdfBytesToWord, pdfBytesToText } from './convert.js';
import { initMetrics } from './pdfops.js';

let afterOpen = null;

async function handleOpened(info) {
  if (S.doc) { const ok = await closeReader(); if (!ok) return; }
  const next = afterOpen; afterOpen = null;
  await openDocument(info);
  if (next && S.doc) setTimeout(next, 250);
}

async function boot() {
  try {
    const sprite = await (await fetch('icons.svg')).text();
    document.getElementById('sprite').innerHTML = sprite;
  } catch (e) { console.error('sprite', e); }

  const app = document.getElementById('app');
  ['home', 'reader', 'organize', 'tool', 'scan'].forEach((n) => { const s = document.createElement('section'); s.id = 'screen-' + n; s.className = 'screen'; s.hidden = n !== 'home'; app.appendChild(s); });

  applyTheme();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());
  initHome();
  initReader();
  initEditor();
  initI18n();
  initAppLock();
  initMetrics().catch((e) => console.error('metrics', e));

  actions.openRecent = (r) => openDocument(r);
  actions.organize = openOrganize;
  actions.splitCurrent = splitCurrent;
  actions.exportImages = exportImages;
  actions.pageNumbers = pageNumbers;
  actions.watermark = watermark;
  actions.readAloud = () => import('./readaloud.js').then((m) => m.readAloud());
  actions.trimMargins = () => import('./readaloud.js').then((m) => m.trimMargins());
  actions.annotationsList = () => import('./tools2.js').then((m) => m.annotationsSheet());
  actions.headerFooter = () => import('./tools2.js').then((m) => m.headerFooterSheet(true));
  actions.cleanHidden = () => import('./tools2.js').then((m) => m.cleanSheet(true));
  actions.flatten = () => import('./tools2.js').then((m) => m.flattenSheet(true));
  actions.convertExcel = async () => { const d = S.doc; if (!d) return; const b = await buildFinalBytes(); import('./tools2.js').then((m) => m.pdfToExcel(b, d.name)); };
  actions.toggleFav = () => { const d = S.doc; if (!d) return; const r = findRecent(d.id); if (!r) { toast('Open the file from your device first.'); return; } upsertRecent({ id: d.id, fav: !r.fav }); toast(r.fav ? 'Added to favourites' : 'Removed from favourites'); };
  actions.convertWord = async () => { const d = S.doc; if (!d) return; const b = await buildFinalBytes(); pdfBytesToWord(b, d.name); };
  actions.protect = async () => { const d = S.doc; if (!d) return; const b = d.encrypted ? d.bytes : await buildFinalBytes(); protectSheet(b, d.name, { password: d.password }); };
  actions.unlock = unlockCurrent;
  actions.compress = async () => { const d = S.doc; if (!d) return; if (d.encrypted) { toast('Remove the password first.'); return; } const b = await buildFinalBytes(); compressSheet(b, d.name, { onDone: (nb) => { reloadBytes(nb, { modified: true }); } }); };
  actions.convertText = async () => { const d = S.doc; if (!d) return; const b = await buildFinalBytes(); pdfBytesToText(b, d.name); };
  actions.tool = (t) => {
    if (t === 'merge') mergeTool();
    else if (t === 'images') imagesTool();
    else if (t === 'split') splitPicker();
    else if (t === 'convert') convertScreen();
    else if (t === 'compress') compressPicker();
    else if (t === 'protect') protectPicker();
    else if (t === 'pics') pdfToPicturesPicker();
    else if (t === 'compare') import('./tools2.js').then((m) => m.compareTool());
    else if (t === 'find') import('./tools2.js').then((m) => m.searchFilesTool());
    else if (t === 'more') import('./tools2.js').then((m) => m.moreToolsScreen());
    else if (t === 'scan') openScanner({ start: 'camera' });
    else if (t === 'organize') { afterOpen = () => openOrganize(); Native.pickPdf(); }
  };

  Native.on('docOpened', handleOpened);
  Native.on('error', (e) => toast(e.message || 'Something went wrong', { error: true, ms: 5000 }));

  window.__backHandler = () => {
    if (closeTopOverlay()) return true;
    if (S.screen === 'organize') return organizeBack();
    if (S.screen === 'tool') { show('home'); return true; }
    if (S.screen === 'scan') return scanBack();
    if (S.screen === 'reader') return readerBack();
    return false;
  };
  onScreen(() => { applyReaderSettings(); });

  const pending = Native.takePending();
  Native.pruneDocs(recentIds());
  if (pending) handleOpened(pending);
  window.__ready = true;
}

window.addEventListener('error', (e) => console.error('Uncaught', e.message, e.filename, e.lineno));
window.addEventListener('unhandledrejection', (e) => console.error('Unhandled', e.reason));
boot();
