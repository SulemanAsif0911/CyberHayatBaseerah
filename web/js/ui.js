// Small UI toolkit: icons, sheets, dialogs, menus, toasts.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const ic = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
export function h(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function fmtSize(n) {
  if (n == null) return '';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
}
export function fmtDate(ts) {
  const d = new Date(ts), now = new Date();
  const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 86400000);
  if (days <= 0) return 'Today ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
export const baseName = (n) => n.replace(/\.pdf$/i, '');

const root = () => document.getElementById('overlay-root');
const stack = [];   // open overlays (top = last)

export function closeTopOverlay() {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.close(true);
  return true;
}
export const hasOverlay = () => stack.length > 0;

function register(entry) { stack.push(entry); return entry; }
function unregister(entry) { const i = stack.indexOf(entry); if (i >= 0) stack.splice(i, 1); }

/** Bottom sheet. opts: {title, html, full, foot:[{label,primary,danger,onClick}], onClose} */
export function openSheet(opts) {
  const scrim = h('<div class="scrim"></div>');
  const sheet = h(`<div class="sheet ${opts.full ? 'full' : ''}" role="dialog" aria-modal="true">
      <div class="grab"></div>
      <header><h2>${esc(opts.title || '')}</h2><button class="icon-btn" data-close aria-label="Close">${ic('x')}</button></header>
      <div class="body"></div>
      ${opts.foot ? '<div class="foot"></div>' : ''}
    </div>`);
  const body = $('.body', sheet);
  if (typeof opts.html === 'string') body.innerHTML = opts.html; else if (opts.html) body.appendChild(opts.html);
  const entry = register({
    body,
    sheet,
    close(byUser) {
      if (entry.closed) return;
      entry.closed = true;
      unregister(entry);
      scrim.remove();
      sheet.remove();
      if (opts.onClose) opts.onClose(!!byUser);
    },
  });
  if (opts.foot) {
    const foot = $('.foot', sheet);
    opts.foot.forEach((b) => {
      const el = h(`<button class="btn ${b.primary ? 'primary' : ''} ${b.danger ? 'danger' : ''}">${esc(b.label)}</button>`);
      el.addEventListener('click', () => { if (b.onClick) b.onClick(entry); else entry.close(true); });
      foot.appendChild(el);
    });
  }
  scrim.addEventListener('click', () => entry.close(true));
  $('[data-close]', sheet).addEventListener('click', () => entry.close(true));
  root().append(scrim, sheet);
  return entry;
}

/** Modal dialog. opts: {title,message,input:{type,value,placeholder},actions:[{label,value,primary,danger}]}. Resolves action value (or input text). */
export function dialog(opts) {
  return new Promise((resolve) => {
    const scrim = h('<div class="scrim"></div>');
    const box = h(`<div class="dialog" role="alertdialog" aria-modal="true">
      <h3>${esc(opts.title || '')}</h3>${opts.message ? `<p>${esc(opts.message)}</p>` : ''}
      ${opts.input ? `<input class="dlg-input" type="${opts.input.type || 'text'}" value="${esc(opts.input.value || '')}" placeholder="${esc(opts.input.placeholder || '')}" ${opts.input.min != null ? `min="${opts.input.min}"` : ''} ${opts.input.max != null ? `max="${opts.input.max}"` : ''} autocomplete="off" autocapitalize="off">` : ''}
      <div class="actions"></div></div>`);
    const input = $('.dlg-input', box);
    let entry;
    const finish = (v) => { if (entry.closed) return; entry.closed = true; unregister(entry); scrim.remove(); box.remove(); resolve(v); };
    entry = register({ close() { finish(opts.cancelValue === undefined ? null : opts.cancelValue); } });
    (opts.actions || [{ label: 'OK', value: true, primary: true }]).forEach((a) => {
      const b = h(`<button class="btn sm ${a.primary ? 'primary' : a.danger ? 'danger' : 'text'}">${esc(a.label)}</button>`);
      b.addEventListener('click', () => finish(input && a.primary ? input.value : a.value));
      $('.actions', box).appendChild(b);
    });
    scrim.addEventListener('click', () => entry.close());
    root().append(scrim, box);
    if (input) {
      setTimeout(() => { input.focus(); input.select(); }, 60);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(input.value); });
    }
  });
}
export const confirmDialog = (title, message, okLabel = 'OK', danger = false) =>
  dialog({ title, message, cancelValue: false, actions: [{ label: 'Cancel', value: false }, { label: okLabel, value: true, primary: !danger, danger }] });
export const promptDialog = (title, value = '', opts = {}) =>
  dialog({ title, message: opts.message, input: Object.assign({ value }, opts), cancelValue: null, actions: [{ label: 'Cancel', value: null }, { label: opts.ok || 'OK', primary: true }] });

/** Popup menu. items: [{icon,label,onClick,danger,hr}] */
export function openMenu(items, { up = false } = {}) {
  const scrim = h('<div class="scrim" style="background:transparent"></div>');
  const menu = h(`<div class="menu ${up ? 'up' : ''}" role="menu"></div>`);
  let entry;
  const close = () => { if (entry.closed) return; entry.closed = true; unregister(entry); scrim.remove(); menu.remove(); };
  entry = register({ close });
  items.forEach((it) => {
    if (it.hr) { menu.appendChild(document.createElement('hr')); return; }
    const b = h(`<button class="${it.danger ? 'danger' : ''}" role="menuitem">${it.icon ? ic(it.icon) : ''}<span>${esc(it.label)}</span></button>`);
    b.addEventListener('click', () => { close(); setTimeout(() => it.onClick && it.onClick(), 10); });
    menu.appendChild(b);
  });
  scrim.addEventListener('click', close);
  root().append(scrim, menu);
  return entry;
}

let toastEl = null, toastTimer = 0;
export function toast(msg, opts = {}) {
  if (toastEl) toastEl.remove();
  clearTimeout(toastTimer);
  toastEl = h(`<div class="toast ${opts.error ? 'err' : ''}" role="status"><span>${esc(msg)}</span>${opts.action ? `<button>${esc(opts.action)}</button>` : ''}</div>`);
  if (opts.action) $('button', toastEl).addEventListener('click', () => { toastEl.remove(); opts.onAction && opts.onAction(); });
  root().appendChild(toastEl);
  toastTimer = setTimeout(() => { toastEl && toastEl.remove(); toastEl = null; }, opts.ms || 3200);
}

/** Blocking progress overlay. Returns {update(frac,msg), close()} */
export function progress(message) {
  const scrim = h('<div class="scrim"></div>');
  const box = h(`<div class="dialog"><h3>${esc(message)}</h3><div class="progress"><i></i></div><p class="msg" style="margin:6px 0 0;font-size:13px">Please wait…</p></div>`);
  root().append(scrim, box);
  return {
    update(f, msg) { $('.progress i', box).style.width = Math.round(clamp(f, 0, 1) * 100) + '%'; if (msg) $('.msg', box).textContent = msg; },
    close() { scrim.remove(); box.remove(); },
  };
}

export function swatches(colors, current, onPick) {
  const wrap = h('<div class="swatches"></div>');
  colors.forEach((c) => {
    const s = h(`<button class="swatch ${c.toLowerCase() === (current || '').toLowerCase() ? 'on' : ''}" style="background:${c}" aria-label="${c}"></button>`);
    s.addEventListener('click', () => { $$('.swatch', wrap).forEach((x) => x.classList.remove('on')); s.classList.add('on'); onPick(c); });
    wrap.appendChild(s);
  });
  return wrap;
}
