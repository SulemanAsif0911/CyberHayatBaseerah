// Convert screen: Word <-> PDF, Text <-> PDF.
import { S, actions } from './app.js';
import * as Native from './bridge.js';
import { $, h, ic, esc, toast, openSheet, progress, baseName } from './ui.js';
import { docxToPdf, textToPdf } from './docx2pdf.js';
import { pdfToDocx, pdfToText } from './pdf2docx.js';
import { toolScreen, deliverFile } from './tools.js';
import { settings, saveSettings } from './store.js';

const pdfjsLib = window.pdfjsLib;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

async function openPdfBytes(bytes) {
  return pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
}

async function run(title, job) {
  const busy = progress(title);
  try { return await job((f, m) => busy.update(f, m)); } finally { busy.close(); }
}

async function wordToPdf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    const out = await run('Converting to PDF…', (up) => docxToPdf(bytes, up));
    deliverFile(out, baseName(file.name) + '.pdf', 'application/pdf');
  } catch (e) { console.error(e); toast(e.message || 'Could not convert this file.', { error: true, ms: 6000 }); }
}

async function textFileToPdf(file) {
  try {
    const text = await file.text();
    const mono = /\.(log|csv|json|md|py|js|c|cpp|java|xml|yml|yaml|ini)$/i.test(file.name);
    const out = await run('Converting to PDF…', () => textToPdf(text, { mono, size: mono ? 10 : 11 }));
    deliverFile(out, baseName(file.name) + '.pdf', 'application/pdf');
  } catch (e) { console.error(e); toast('Could not convert this file.', { error: true }); }
}

export async function pdfBytesToWord(bytes, name) {
  const wrap = h(`<div><div class="hint">Choose how the Word file should be built.</div>
    <button class="row" data-m="editable">${ic('type')}<span class="grow">Editable text<div class="sub">Real, editable paragraphs.</div></span></button>
    <button class="row" data-m="images">${ic('images')}<span class="grow">Exact page look<div class="sub">Every page becomes a picture, so it looks identical but cannot be edited.</div></span></button></div>`);
  const sheet = openSheet({ title: 'PDF to Word', html: wrap });
  wrap.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    sheet.close(true);
    try {
      const out = await run('Converting to Word…', async (up) => {
        const pdf = await openPdfBytes(bytes);
        try { return await pdfToDocx(pdf, { mode: b.dataset.m }, up); } finally { pdf.destroy(); }
      });
      deliverFile(out, baseName(name) + '.docx', DOCX);
    } catch (err) { console.error(err); toast('Could not convert: ' + (err.message || err), { error: true, ms: 5000 }); }
  });
}

export async function pdfBytesToText(bytes, name) {
  try {
    const text = await run('Extracting text…', async (up) => {
      const pdf = await openPdfBytes(bytes);
      try { return await pdfToText(pdf, up); } finally { pdf.destroy(); }
    });
    if (!text.trim()) { toast('No text found. This PDF looks like a scan.', { ms: 4500 }); return; }
    deliverFile(new TextEncoder().encode(text), baseName(name) + '.txt', 'text/plain');
  } catch (err) { console.error(err); toast('Could not extract text.', { error: true }); }
}

async function pickPdf() {
  const f = (await Native.pickFiles({ accept: 'application/pdf,.pdf', multiple: false }))[0];
  if (!f) return null;
  return { bytes: new Uint8Array(await f.arrayBuffer()), name: f.name };
}

export function convertScreen() {
  const { body } = toolScreen('Convert');
  const items = [
    ['file-input', 'Word to PDF', 'Turn a .docx document into a PDF', async () => {
      const f = (await Native.pickFiles({ accept: DOCX + ',.docx', multiple: false }))[0];
      if (f) wordToPdf(f);
    }],
    ['file-output', 'PDF to Word', 'Create an editable .docx from a PDF', async () => { const p = await pickPdf(); if (p) pdfBytesToWord(p.bytes, p.name); }],
    ['file-text', 'Text to PDF', 'Turn a .txt file into a PDF', async () => {
      const f = (await Native.pickFiles({ accept: 'text/plain,.txt,.md,.csv,.log', multiple: false }))[0];
      if (f) textFileToPdf(f);
    }],
    ['file-type', 'PDF to Text', 'Extract all text from a PDF into a .txt file', async () => { const p = await pickPdf(); if (p) pdfBytesToText(p.bytes, p.name); }],
  ];
  body.innerHTML = `<div class="hint">Everything is converted on your device. Nothing is uploaded.</div>`
    + items.map(([icon, title, sub], i) => `<button class="row" data-i="${i}">${ic(icon)}<span class="grow">${esc(title)}<div class="sub">${esc(sub)}</div></span>${ic('chevron-right', 'sm')}</button>`).join('');
  body.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) items[+b.dataset.i][3](); });
}
void S; void actions; void $;
