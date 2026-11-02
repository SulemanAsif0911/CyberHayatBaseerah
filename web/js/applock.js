// App lock: PIN screen on start and after the app has been in the background.
import * as Native from './bridge.js';
import { settings, saveSettings } from './store.js';
import { h, ic, toast, openSheet, confirmDialog } from './ui.js';

const enc = new TextEncoder();
const hex = (b) => Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, '0')).join('');
async function hashPin(pin, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256));
}
const rnd = () => hex(crypto.getRandomValues(new Uint8Array(12)));
const isSet = () => !!(settings.lockHash && settings.lockSalt);

let screen = null, hiddenAt = 0, fails = 0, until = 0;

/** Keypad overlay. mode 'unlock' verifies against the saved PIN; otherwise onEntry(pin) gets the digits typed. */
function keypad({ title, sub, length, onEntry, cancel, cover = false }) {
  const el = h(`<div class="lock-screen ${cover ? 'cover' : ''}" role="dialog" aria-modal="true">
    <div class="lock-card"><img src="img/logo-192.png" alt="" class="lock-logo"><h2>${title}</h2><div class="lock-sub">${sub || ''}</div>
      <div class="lock-dots">${Array.from({ length }, () => '<i></i>').join('')}</div>
      <div class="lock-keys">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-k="${n}">${n}</button>`).join('')}${cancel ? '<button data-c="1" class="soft">Cancel</button>' : '<span></span>'}<button data-k="0">0</button><button data-b="1" class="soft" aria-label="Delete">⌫</button></div></div></div>`);
  let v = '';
  const dots = () => el.querySelectorAll('.lock-dots i').forEach((d, i) => d.classList.toggle('on', i < v.length));
  const msg = (t, bad) => { const s = el.querySelector('.lock-sub'); s.textContent = t; s.classList.toggle('bad', !!bad); };
  el.addEventListener('click', async (e) => {
    const k = e.target.closest('[data-k]'), b = e.target.closest('[data-b]'), c = e.target.closest('[data-c]');
    if (c) { el.remove(); cancel(); return; }
    if (b) { v = v.slice(0, -1); dots(); return; }
    if (!k || v.length >= length) return;
    v += k.dataset.k; dots();
    if (v.length === length) { const pin = v; const r = await onEntry(pin, msg); v = ''; setTimeout(dots, 120); if (r) el.remove(); else { el.classList.add('shake'); setTimeout(() => el.classList.remove('shake'), 400); } }
  });
  document.body.appendChild(el);
  return el;
}

function lockNow() {
  if (screen || !isSet()) return;
  const len = settings.lockLen || 4;
  screen = keypad({ title: 'Cyber Hayat Basirah is locked', sub: 'Enter your PIN', length: len, cover: true, onEntry: async (pin, msg) => {
    if (Date.now() < until) { msg('Too many tries. Wait ' + Math.ceil((until - Date.now()) / 1000) + ' s', true); return false; }
    if (await hashPin(pin, settings.lockSalt) === settings.lockHash) { fails = 0; screen = null; return true; }
    fails++; if (fails >= 5) { until = Date.now() + 30000 * Math.min(8, fails - 4); msg('Too many tries. Wait ' + Math.ceil((until - Date.now()) / 1000) + ' s', true); } else msg('Wrong PIN (' + (5 - fails) + ' left)', true);
    return false;
  } });
}

export function initAppLock() {
  Native.setSecure(!!settings.lockSecure);
  if (isSet()) lockNow();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (isSet() && hiddenAt && Date.now() - hiddenAt >= (settings.lockDelay ?? 15) * 1000) lockNow();
  });
}

function ask(title, sub, length) { return new Promise((resolve) => { const k = keypad({ title, sub, length, cancel: () => resolve(null), onEntry: async (pin) => { resolve(pin); return true; } }); void k; }); }

export function appLockSheet() {
  const wrap = h('<div></div>');
  const draw = () => {
    wrap.innerHTML = isSet() ? `<div class="hint">A PIN is needed to open Cyber Hayat Basirah. There is no recovery if you forget it — the only way back in is clearing Cyber Hayat Basirah's data, which removes your recent files list.</div>
      <button class="row" data-a="change">${ic('key-round')}<span class="grow">Change PIN</span></button>
      <div class="group-title">Lock after leaving the app</div>
      <div class="seg" id="lk-d">${[[0, 'At once'], [15, '15 s'], [60, '1 min'], [300, '5 min']].map(([v, l]) => `<button data-v="${v}" class="${(settings.lockDelay ?? 15) === v ? 'on' : ''}">${l}</button>`).join('')}</div>
      <button class="row" data-a="secure" style="margin-top:10px"><span class="grow">Hide in recent apps &amp; block screenshots<div class="sub">The app preview is blank and screenshots are disabled</div></span><span class="switch ${settings.lockSecure ? 'on' : ''}"></span></button>
      <button class="row" data-a="off">${ic('x')}<span class="grow" style="color:var(--danger,#d93025)">Turn off app lock</span></button>`
      : `<div class="hint">Protect your documents with a PIN. Cyber Hayat Basirah asks for it every time it opens or returns from the background. Everything stays on this phone.</div>
      <div class="group-title">PIN length</div><div class="seg" id="lk-l">${[4, 6].map((n) => `<button data-v="${n}" class="${(settings.lockLen || 4) === n ? 'on' : ''}">${n} digits</button>`).join('')}</div>
      <button class="btn primary" data-a="set" style="margin-top:14px;width:100%">Set a PIN</button>`;
  };
  draw();
  const sheet = openSheet({ title: 'App lock', html: wrap });
  wrap.addEventListener('click', async (e) => {
    const d = e.target.closest('#lk-d button'), l = e.target.closest('#lk-l button'), a = e.target.closest('[data-a]');
    if (d) { settings.lockDelay = +d.dataset.v; saveSettings(); draw(); return; }
    if (l) { settings.lockLen = +l.dataset.v; saveSettings(); draw(); return; }
    if (!a) return;
    const act = a.dataset.a;
    if (act === 'secure') { settings.lockSecure = !settings.lockSecure; saveSettings(); Native.setSecure(settings.lockSecure); draw(); return; }
    const verify = async () => { const p = await ask('Enter current PIN', '', settings.lockLen || 4); return p && (await hashPin(p, settings.lockSalt)) === settings.lockHash; };
    if (act === 'off') { if (!(await verify())) { toast('That PIN is not correct.', { error: true }); return; } settings.lockHash = ''; settings.lockSalt = ''; settings.lockSecure = false; saveSettings(); Native.setSecure(false); toast('App lock is off'); sheet.close(true); return; }
    if (act === 'change' && !(await verify())) { toast('That PIN is not correct.', { error: true }); return; }
    const len = settings.lockLen || 4;
    const p1 = await ask('Choose a PIN', `${len} digits`, len); if (!p1) return;
    const p2 = await ask('Repeat the PIN', 'Type it once more', len); if (!p2) return;
    if (p1 !== p2) { toast('The two PINs did not match.', { error: true }); return; }
    settings.lockSalt = rnd(); settings.lockHash = await hashPin(p1, settings.lockSalt); saveSettings(); toast('PIN saved'); draw();
  });
}
void confirmDialog;
