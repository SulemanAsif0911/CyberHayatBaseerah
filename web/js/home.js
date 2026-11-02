// Home screen + settings.
import { S, actions, applyTheme } from './app.js';
import * as Native from './bridge.js';
import { settings, saveSettings, getRecents, removeRecent, recentIds, upsertRecent } from './store.js';
import { promptDialog } from './ui.js';
import { $, $$, h, ic, esc, toast, openSheet, openMenu, confirmDialog, progress, fmtSize, fmtDate } from './ui.js';
import { applyReaderSettings } from './viewer.js';

let root, query = '', filter = 'all';

export function initHome() {
  root = document.getElementById('screen-home');
  root.innerHTML = `
    <div class="appbar"><div class="brand"><img src="img/logo-192.png" alt="">Cyber Hayat Basirah</div>
      <button class="icon-btn" id="hm-settings" aria-label="Settings">${ic('settings')}</button></div>
    <div class="home-scroll" id="hm-scroll"></div>`;
  $('#hm-settings', root).addEventListener('click', openSettings);
  actions.refreshHome = render;
  render();
}

function render() {
  const sc = $('#hm-scroll', root);
  const all = getRecents();
  const folders = Array.from(new Set(all.map((r) => r.folder).filter(Boolean))).sort();
  if (filter !== 'all' && filter !== 'fav' && !folders.includes(filter)) filter = 'all';
  let list = filter === 'fav' ? all.filter((r) => r.fav) : filter !== 'all' ? all.filter((r) => r.folder === filter) : all;
  if (query) list = list.filter((r) => r.name.toLowerCase().includes(query.toLowerCase()));
  const hasOrg = all.some((r) => r.fav || r.folder);
  sc.innerHTML = `
    <div class="hero"><h1>Read, mark up &amp; sign PDFs</h1><p>Everything stays on your device — no account, no uploads.</p>
      <button class="btn" id="hm-open">${ic('folder-open')} Open PDF</button></div>
    <div class="section-title">Tools</div>
    <div class="tools-grid">
      <button class="tool-tile" data-t="scan"><span class="ti">${ic('scan')}</span>Scan</button>
      <button class="tool-tile" data-t="convert"><span class="ti">${ic('arrow-left-right')}</span>Convert</button>
      <button class="tool-tile" data-t="merge"><span class="ti">${ic('merge')}</span>Merge</button>
      <button class="tool-tile" data-t="images"><span class="ti">${ic('images')}</span>Images to PDF</button>
      <button class="tool-tile" data-t="split"><span class="ti">${ic('scissors')}</span>Split</button>
      <button class="tool-tile" data-t="compress"><span class="ti">${ic('download')}</span>Compress</button>
      <button class="tool-tile" data-t="protect"><span class="ti">${ic('lock')}</span>Protect</button>
      <button class="tool-tile" data-t="pics"><span class="ti">${ic('images')}</span>PDF to Pictures</button>
      <button class="tool-tile" data-t="organize"><span class="ti">${ic('layout-grid')}</span>Organize</button>
      <button class="tool-tile" data-t="compare"><span class="ti">${ic('git-compare')}</span>Compare</button>
      <button class="tool-tile" data-t="find"><span class="ti">${ic('search')}</span>Search files</button>
      <button class="tool-tile" data-t="more"><span class="ti">${ic('layout-dashboard')}</span>More tools</button>
    </div>
    <div class="section-title"><span>Recent</span></div>
    ${hasOrg ? `<div class="chips fl-chips"><button class="chip ${filter === 'all' ? 'on' : ''}" data-f="all">All</button><button class="chip ${filter === 'fav' ? 'on' : ''}" data-f="fav">${ic('star', 'sm')} Favourites</button>${folders.map((f) => `<button class="chip ${filter === f ? 'on' : ''}" data-f="${esc(f)}">${ic('folder', 'sm')} ${esc(f)}</button>`).join('')}</div>` : ''}
    ${all.length > 5 ? `<label class="search-field">${ic('search', 'sm')}<input id="hm-q" type="search" placeholder="Search recent files" value="${esc(query)}"></label>` : ''}
    <div id="hm-list">${list.length ? '' : (all.length ? '<div class="empty">No files match your search.</div>' : `<div class="empty">${ic('file-text')}<div><b>No recent files yet</b></div><div style="font-size:13px;margin-top:4px">Open a PDF to get started.</div></div>`)}</div>`;
  const lst = $('#hm-list', sc);
  list.forEach((r) => {
    const pct = r.pages ? Math.round(((r.page || 1) / r.pages) * 100) : 0;
    const el = h(`<div class="recent" data-id="${esc(r.id)}" role="button" tabindex="0">
      <div class="thumb" ${r.thumb ? `style="background-image:url(${r.thumb})"` : ''}>${r.thumb ? '' : ic('file-text')}</div>
      <div class="meta"><div class="name">${r.fav ? `<span class="fav-star">${ic('star', 'sm')}</span>` : ''}${esc(r.name)}</div><div class="sub">${r.pages ? r.pages + (r.pages === 1 ? ' page' : ' pages') + ' · ' : ''}${fmtSize(r.size)} · ${fmtDate(r.opened)}${r.folder ? ' · ' + esc(r.folder) : ''}</div>
      ${r.pages > 1 ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}</div>
      <button class="icon-btn" data-more aria-label="More">${ic('ellipsis-vertical')}</button></div>`);
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-more]')) { rowMenu(r); return; }
      actions.openRecent(r);
    });
    lst.appendChild(el);
  });
  $('#hm-open', sc).addEventListener('click', () => Native.pickPdf());
  $$('.fl-chips .chip', sc).forEach((c) => c.addEventListener('click', () => { filter = c.dataset.f; render(); }));
  $$('.tool-tile', sc).forEach((t) => t.addEventListener('click', () => actions.tool(t.dataset.t)));
  const q = $('#hm-q', sc);
  if (q) q.addEventListener('input', () => { query = q.value; const pos = q.selectionStart; render(); const q2 = $('#hm-q', root); q2.focus(); q2.setSelectionRange(pos, pos); });
}

function rowMenu(r) {
  openMenu([
    { icon: 'book-open', label: 'Open', onClick: () => actions.openRecent(r) },
    { icon: 'share-2', label: 'Share', onClick: async () => {
      const b = progress('Preparing…');
      try { const bytes = await Native.docBytes(r); await Native.exportFile(bytes, { mode: 'share', name: r.name }); } catch (e) { toast('Could not share this file.', { error: true }); } finally { b.close(); }
    } },
    { icon: 'star', label: r.fav ? 'Remove from favourites' : 'Add to favourites', onClick: () => { upsertRecent({ id: r.id, fav: !r.fav }); render(); } },
    { icon: 'folder', label: r.folder ? 'Change folder…' : 'Move to folder…', onClick: () => moveToFolder(r) },
    { hr: true },
    { icon: 'trash-2', label: 'Remove from list', danger: true, onClick: async () => {
      if (await confirmDialog('Remove from recent files?', 'The original file is not deleted.', 'Remove', true)) { removeRecent(r.id); Native.deleteDoc(r.id); render(); }
    } },
  ]);
}

async function moveToFolder(r) {
  const existing = Array.from(new Set(getRecents().map((x) => x.folder).filter(Boolean))).sort();
  const wrap = h(`<div>${existing.map((f) => `<button class="row" data-f="${esc(f)}">${ic('folder')}<span class="grow">${esc(f)}</span></button>`).join('')}
    <button class="row" data-new="1">${ic('folder-plus')}<span class="grow">New folder…</span></button>${r.folder ? `<button class="row" data-none="1">${ic('x')}<span class="grow">Remove from folder</span></button>` : ''}</div>`);
  const sheet = openSheet({ title: 'Move to folder', html: wrap });
  wrap.addEventListener('click', async (e) => {
    const f = e.target.closest('[data-f]'), n = e.target.closest('[data-new]'), z = e.target.closest('[data-none]');
    if (f) { upsertRecent({ id: r.id, folder: f.dataset.f }); sheet.close(true); render(); }
    else if (z) { upsertRecent({ id: r.id, folder: '' }); sheet.close(true); render(); }
    else if (n) { sheet.close(true); const name = await promptDialog('New folder', '', { message: 'Folder name' }); if (name && name.trim()) { upsertRecent({ id: r.id, folder: name.trim().slice(0, 30) }); render(); } }
  });
}

export function openSettings() {
  const wrap = h('<div></div>');
  const draw = () => {
    wrap.innerHTML = `
      <div class="group-title" style="margin-top:0">Appearance</div>
      <div class="seg" data-k="theme"><button data-v="system" class="${settings.theme === 'system' ? 'on' : ''}">System</button><button data-v="light" class="${settings.theme === 'light' ? 'on' : ''}">Light</button><button data-v="dark" class="${settings.theme === 'dark' ? 'on' : ''}">Dark</button></div>
      <div class="group-title">Reading defaults</div>
      <div class="seg" data-k="pageTheme"><button data-v="normal" class="${settings.pageTheme === 'normal' ? 'on' : ''}">Normal</button><button data-v="night" class="${settings.pageTheme === 'night' ? 'on' : ''}">Night</button><button data-v="sepia" class="${settings.pageTheme === 'sepia' ? 'on' : ''}">Sepia</button></div>
      <div class="seg" data-k="scrollMode" style="margin-top:10px"><button data-v="vertical" class="${settings.scrollMode === 'vertical' ? 'on' : ''}">Scroll</button><button data-v="horizontal" class="${settings.scrollMode === 'horizontal' ? 'on' : ''}">Horizontal</button><button data-v="page" class="${settings.scrollMode === 'page' ? 'on' : ''}">Page by page</button></div>
      <button class="row" data-sw="keepAwake" style="margin-top:6px"><span class="grow">Keep screen on while reading</span><span class="switch ${settings.keepAwake ? 'on' : ''}"></span></button>
      <button class="row" data-sw="rememberPage"><span class="grow">Reopen at last page</span><span class="switch ${settings.rememberPage ? 'on' : ''}"></span></button>
      <div class="group-title">Security &amp; language</div>
      <button class="row" id="st-lock">${ic('lock-keyhole')}<span class="grow">App lock<div class="sub">${settings.lockHash ? 'On — PIN required' : 'Off'}</div></span></button>
      <button class="row" id="st-lang">${ic('languages')}<span class="grow">Language<div class="sub">${settings.lang === 'ur' ? 'اردو' : 'English'}</div></span></button>
      <div class="group-title">Storage</div>
      <button class="row" id="st-clear">${ic('trash-2')}<span class="grow">Clear recent files<div class="sub">Removes the list and Cyber Hayat Basirah’s internal copies. Your original files are untouched.</div></span></button>
      <div class="group-title">About</div>
      <div class="about-logo"><img src="img/logo-192.png" alt=""><div><b>Cyber Hayat Basirah</b><div class="sub" style="color:var(--dim)">Version ${esc(Native.info().version || '1.2.0')}</div></div></div>
      <div class="row" style="align-items:flex-start">${ic('shield-check')}<span class="grow">Private by design<div class="sub">Cyber Hayat Basirah works completely offline. Documents are opened, edited and saved on this device only.</div></span></div>
      <div class="row" style="align-items:flex-start">${ic('book-open')}<span class="grow">Open-source components<div class="sub">PDF.js (Apache-2.0) · pdf-lib (MIT) · Lucide icons (ISC) · Inter typeface (OFL)</div></span></div>`;
  };
  draw();
  openSheet({ title: 'Settings', html: wrap, full: true });
  wrap.addEventListener('click', async (e) => {
    const seg = e.target.closest('.seg button');
    if (seg) { settings[seg.parentElement.dataset.k] = seg.dataset.v; saveSettings(); applyTheme(); applyReaderSettings(); draw(); return; }
    const sw = e.target.closest('[data-sw]');
    if (sw) { settings[sw.dataset.sw] = !settings[sw.dataset.sw]; saveSettings(); draw(); return; }
    if (e.target.closest('#st-lock')) { (await import('./applock.js')).appLockSheet(); return; }
    if (e.target.closest('#st-lang')) { (await import('./i18n.js')).languageSheet(); return; }
    if (e.target.closest('#st-clear')) {
      if (await confirmDialog('Clear recent files?', 'This removes the list and Cyber Hayat Basirah’s internal copies. Your original files are not deleted.', 'Clear', true)) {
        recentIds().forEach((id) => { removeRecent(id); }); Native.pruneDocs([]); render(); toast('Recent files cleared');
      }
    }
  });
}
