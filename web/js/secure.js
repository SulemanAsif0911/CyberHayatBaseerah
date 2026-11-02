// Password protection, unlocking and compression.
import { decodeImage, renderPage, canvasToBytes, loadLib, saveLib } from './pdfops.js';

const Enc = () => window.PDFLibEnc;

export async function protectPdf(bytes, { userPassword, ownerPassword, allowPrint = true, allowCopy = true, allowEdit = false, password }) {
  const doc = await Enc().PDFDocument.load(bytes, { password, updateMetadata: false });
  doc.encrypt({
    userPassword, ownerPassword: ownerPassword || userPassword + '#owner',
    permissions: {
      printing: allowPrint ? 'highResolution' : undefined, copying: allowCopy, modifying: allowEdit, annotating: allowEdit,
      fillingForms: true, contentAccessibility: true, documentAssembly: allowEdit,
    },
  });
  return doc.save();
}

export async function unlockPdf(bytes, password) {
  const doc = await Enc().PDFDocument.load(bytes, { password, updateMetadata: false });
  return doc.save();
}

// ------------------------------------------------------------------------------------------- compression
const { PDFName, PDFRawStream, PDFNumber, PDFDict, decodePDFRawStream } = PDFLib;
const nameOf = (o) => (o && o.asString ? o.asString().replace(/^\//, '') : '');

const toBytes = (b) => new Uint8Array(b);
async function jpegFromCanvas(c, q) { return canvasToBytes(c, 'image/jpeg', q); }

/** Re-encodes embedded photos. Text and vectors are untouched. level: 'balanced' | 'small' */
export async function compressImages(bytes, { level = 'balanced', onProgress = () => {} } = {}) {
  const lib = await loadLib(bytes);
  const ctx = lib.context;
  const maxDim = level === 'small' ? 1100 : 1700;
  const quality = level === 'small' ? 0.5 : 0.68;
  const entries = ctx.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && nameOf(o.dict.lookup(PDFName.of('Subtype'))) === 'Image');
  let done = 0, saved = 0;
  for (const [ref, st] of entries) {
    onProgress(done++ / Math.max(1, entries.length));
    try {
      const d = st.dict;
      if (d.lookup(PDFName.of('ImageMask')) && String(d.lookup(PDFName.of('ImageMask'))) === 'true') continue;
      if (d.has(PDFName.of('Mask'))) continue;
      let filter = d.lookup(PDFName.of('Filter'));
      filter = filter && filter.asString ? nameOf(filter) : (filter && filter.size && filter.size() === 1 ? nameOf(filter.lookup(0)) : '');
      const w = (d.lookup(PDFName.of('Width')) || { asNumber: () => 0 }).asNumber();
      const h = (d.lookup(PDFName.of('Height')) || { asNumber: () => 0 }).asNumber();
      if (!w || !h || st.contents.length < 20000) continue;
      let blob = null, gray = false;
      if (filter === 'DCTDecode') {
        blob = new Blob([st.contents], { type: 'image/jpeg' });
        const cs = nameOf(d.lookup(PDFName.of('ColorSpace')));
        gray = cs === 'DeviceGray';
      } else if (filter === 'FlateDecode' && !d.has(PDFName.of('DecodeParms'))) {
        const cs = nameOf(d.lookup(PDFName.of('ColorSpace')));
        const bpc = (d.lookup(PDFName.of('BitsPerComponent')) || { asNumber: () => 8 }).asNumber();
        if (bpc !== 8 || (cs !== 'DeviceRGB' && cs !== 'DeviceGray')) continue;
        const raw = decodePDFRawStream(st).decode();
        const comps = cs === 'DeviceRGB' ? 3 : 1;
        if (raw.length < w * h * comps) continue;
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const g = c.getContext('2d');
        const id = g.createImageData(w, h);
        for (let i = 0, p = 0; i < w * h; i++) {
          if (comps === 3) { id.data[i * 4] = raw[p++]; id.data[i * 4 + 1] = raw[p++]; id.data[i * 4 + 2] = raw[p++]; }
          else { const v = raw[p++]; id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v; }
          id.data[i * 4 + 3] = 255;
        }
        g.putImageData(id, 0, 0);
        blob = new Blob([await jpegFromCanvas(c, 0.95)], { type: 'image/jpeg' });
        gray = comps === 1;
      } else continue;
      const dec = await decodeImage(blob);
      const k = Math.min(1, maxDim / Math.max(dec.w, dec.h));
      const nw = Math.max(1, Math.round(dec.w * k)), nh = Math.max(1, Math.round(dec.h * k));
      const c = document.createElement('canvas'); c.width = nw; c.height = nh;
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, nw, nh);
      g.drawImage(dec.src, 0, 0, nw, nh);
      const out = await jpegFromCanvas(c, quality);
      if (out.length >= st.contents.length * 0.92) continue;
      const nd = { Type: 'XObject', Subtype: 'Image', Width: nw, Height: nh, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' };
      const sm = d.get(PDFName.of('SMask'));
      if (sm) nd.SMask = sm;
      saved += st.contents.length - out.length;
      ctx.assign(ref, ctx.stream(out, nd));
    } catch (e) { /* leave this picture alone */ }
  }
  const result = await saveLib(lib);
  return { bytes: result, saved };
}

/** Rebuilds every page as a JPEG picture. Smallest result, but text is no longer selectable. */
export async function compressRaster(bytes, { dpi = 110, quality = 0.55, onProgress = () => {} } = {}) {
  const jsDoc = await window.pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  try {
    const out = await PDFLib.PDFDocument.create();
    for (let n = 1; n <= jsDoc.numPages; n++) {
      onProgress((n - 1) / jsDoc.numPages);
      const page = await jsDoc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const cv = await renderPage(jsDoc, n, { scale: dpi / 72 });
      const img = await out.embedJpg(await canvasToBytes(cv, 'image/jpeg', quality));
      const p = out.addPage([vp.width, vp.height]);
      p.drawImage(img, { x: 0, y: 0, width: vp.width, height: vp.height });
    }
    return await out.save({ useObjectStreams: true });
  } finally { jsDoc.destroy(); }
}
void toBytes; void PDFNumber; void PDFDict;
