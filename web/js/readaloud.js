// Read aloud (system text-to-speech) and trim-margins view.
import { S } from './app.js';
import { $, h, ic, toast } from './ui.js';
import { pdfViewer, readerEls } from './viewer.js';

let bar = null, speaking = false, paused = false, rate = 1, token = 0;
const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const supported = () => 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';

async function pageText(n) {
  const tc = await (await S.doc.pdf.getPage(n)).getTextContent();
  let out = '';
  for (const it of tc.items) { out += it.str; out += it.hasEOL ? '\n' : ' '; }
  return out.replace(/[ \t]+/g, ' ').replace(/-\n(?=\w)/g, '').replace(/\n(?!\n)/g, ' ').replace(/\s+/g, ' ').trim();
}
function chunks(t) {
  const parts = t.match(/[^.!?۔؟\n]+[.!?۔؟]?\s*/g) || [t], out = []; let cur = '';
  for (const p of parts) { if ((cur + p).length > 220 && cur) { out.push(cur); cur = p; } else cur += p; }
  if (cur.trim()) out.push(cur);
  return out;
}
function pickVoice(lang) {
  const vs = speechSynthesis.getVoices() || [];
  return vs.find((v) => v.lang && v.lang.toLowerCase().startsWith(lang)) || null;
}
function drawBar() {
  if (!bar) { bar = h('<div class="ra-bar"></div>'); readerEls().root.appendChild(bar); bar.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (!b) return; ({ pp: togglePause, stop: stopReading, slow: () => setRate(-0.25), fast: () => setRate(0.25) })[b.dataset.a](); }); }
  bar.innerHTML = `<button class="icon-btn" data-a="slow" aria-label="Slower">${ic('minus')}</button><span class="ra-rate">${rate.toFixed(2).replace(/0$/, '')}×</span><button class="icon-btn" data-a="fast" aria-label="Faster">${ic('plus')}</button>
    <button class="icon-btn pri" data-a="pp" aria-label="${paused ? 'Resume' : 'Pause'}">${ic(paused ? 'play' : 'pause')}</button><button class="icon-btn" data-a="stop" aria-label="Stop">${ic('x')}</button>`;
}
function setRate(d) { rate = Math.min(2, Math.max(0.5, rate + d)); drawBar(); if (speaking && !paused) { const n = pdfViewer.currentPageNumber; run(n, true); } }
function togglePause() { if (!speaking) return; paused = !paused; if (paused) speechSynthesis.pause(); else speechSynthesis.resume(); drawBar(); }
export function stopReading() { token++; speaking = false; paused = false; try { speechSynthesis.cancel(); } catch (e) { /* ignore */ } if (bar) { bar.remove(); bar = null; } }

async function run(n, restart) {
  const my = ++token; speechSynthesis.cancel();
  if (!restart) pdfViewer.currentPageNumber = n;
  let text = '';
  try { text = await pageText(n); } catch (e) { /* ignore */ }
  if (my !== token) return;
  if (!text) { if (n < S.doc.numPages) return run(n + 1); stopReading(); toast('No readable text on the remaining pages.', { ms: 3500 }); return; }
  const list = chunks(text); let i = 0;
  const next = () => {
    if (my !== token) return;
    if (i >= list.length) { if (n < S.doc.numPages) run(n + 1); else { stopReading(); toast('Finished reading.'); } return; }
    const u = new SpeechSynthesisUtterance(list[i++]);
    const rtl = RTL.test(u.text); u.lang = rtl ? 'ur-PK' : (document.documentElement.lang === 'ur' ? 'en-US' : (navigator.language || 'en-US'));
    const v = pickVoice(rtl ? 'ur' : u.lang.slice(0, 2).toLowerCase()); if (v) u.voice = v;
    u.rate = rate; u.onend = next; u.onerror = (ev) => { if (my === token && ev.error !== 'interrupted' && ev.error !== 'canceled') { stopReading(); toast('Reading stopped: ' + ev.error, { error: true }); } };
    speechSynthesis.speak(u);
  };
  next();
}

export function readAloud() {
  if (!S.doc || !pdfViewer) return;
  if (!supported()) { toast('This phone has no text-to-speech engine. Install “Speech Services by Google” from the Play Store.', { error: true, ms: 6000 }); return; }
  if (speaking) { stopReading(); return; }
  speaking = true; paused = false; drawBar();
  const go = () => run(pdfViewer.currentPageNumber);
  if (!(speechSynthesis.getVoices() || []).length) { let done = false; const t = setTimeout(() => { if (!done) { done = true; go(); } }, 600); speechSynthesis.onvoiceschanged = () => { if (!done) { done = true; clearTimeout(t); go(); } }; } else go();
}

// ------------------------------------------------------------------- trim margins
export async function trimMargins() {
  if (!S.doc || !pdfViewer) return;
  const pdf = S.doc.pdf, n = pdf.numPages, picks = new Set([1, Math.ceil(n / 2), n, Math.min(n, 2), Math.min(n, 3)]);
  let minL = 1e9, maxR = 0, W = 0;
  for (const p of picks) {
    const page = await pdf.getPage(p), vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    for (const it of tc.items) { if (!it.str.trim()) continue; const x = it.transform[4]; minL = Math.min(minL, x); maxR = Math.max(maxR, x + (it.width || 0)); }
    W = Math.max(W, vp.width);
  }
  if (!(maxR > minL) || maxR - minL > W * 0.97) { toast('This document has no extra margins to trim.', { ms: 3500 }); return; }
  const pad = 10, bw = maxR - minL + 2 * pad, cw = readerEls().container.clientWidth - 8;
  const scale = Math.min(4, cw / bw);
  pdfViewer.setScale(scale, null, String(scale), true);
  setTimeout(() => { readerEls().container.scrollLeft = Math.max(0, (minL - pad) * scale + 12 * 0); toast('Margins trimmed — zoom changed to fit the text.', { ms: 3000 }); }, 120);
}
void $;
