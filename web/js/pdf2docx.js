// PDF -> Word (.docx) / plain text.
import { computeBlocks } from './textedit.js';
import { classifyFont } from './textops.js';
import { renderPage } from './pdfops.js';
import { settings } from './store.js';

const escXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;

async function fontStyle(page, block) {
  try {
    const f = page.commonObjs.has(block.font) ? page.commonObjs.get(block.font) : null;
    const name = (f && (f.name || f.fallbackName)) || '';
    const c = classifyFont(name);
    if (f && f.bold) c.bold = true;
    if (f && f.italic) c.italic = true;
    return { c, name };
  } catch (e) { return { c: { font: 'helv', bold: false, italic: false }, name: '' }; }
}

/** Plain text, page after page. */
export async function pdfToText(pdf, onProgress = () => {}) {
  const out = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    let blocks = await computeBlocks(page, 0);
    blocks.sort((a, b) => a.y - b.y || a.x - b.x);
    let prevBottom = null;
    const lines = [];
    for (const b of blocks) {
      if (prevBottom !== null && b.y - prevBottom > b.size * 0.6) lines.push('');
      lines.push(b.lines.length > 1 && b.lh && b.lines.length < 40 ? b.text : b.text);
      prevBottom = b.y + b.h;
    }
    out.push(lines.join('\n'));
    onProgress(n / pdf.numPages);
  }
  return out.join('\n\n\f\n\n').replace(/\f/g, '').trim() + '\n';
}

const FONTS = { helv: 'Arial', times: 'Times New Roman', cour: 'Courier New' };

/** mode: 'editable' (real text, scanned pages become pictures) | 'images' (each page is a picture). */
export async function pdfToDocx(pdf, { mode = 'editable' } = {}, onProgress = () => {}) {
  const first = await pdf.getPage(1);
  const vp0 = first.getViewport({ scale: 1 });
  const PW = Math.round(vp0.width * 20), PH = Math.round(vp0.height * 20);
  const marg = 54;
  const media = [];      // {name, bytes}
  let body = '';
  const image = async (page, n, widthPt) => {
    const cv = await renderPage(pdf, n, { scale: 1.6 });
    const bytes = await new Promise((res) => cv.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), 'image/jpeg', 0.85));
    const idx = media.length + 1;
    media.push({ name: `image${idx}.jpg`, bytes });
    const w = Math.round(widthPt * 12700), h = Math.round(widthPt * (cv.height / cv.width) * 12700);
    return `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${w}" cy="${h}"/><wp:docPr id="${idx}" name="Page ${n}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${idx}" name="image${idx}.jpg"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg${idx}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  };

  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const breakBefore = n > 1 ? '<w:pageBreakBefore/>' : '';
    let blocks = [];
    if (mode === 'editable') {
      try { await page.getOperatorList(); } catch (e) { /* fonts stay unknown */ }
      blocks = await computeBlocks(page, 0);
      blocks.sort((a, b) => a.y - b.y || a.x - b.x);
    }
    if (mode === 'images' || !blocks.length) {
      const wPt = Math.min(vp.width, (PW / 20) - 2 * 18);
      const img = await image(page, n, wPt);
      body += n > 1 ? img.replace('<w:pPr>', '<w:pPr><w:pageBreakBefore/>') : img;
    } else {
      let prevBottom = marg;
      let firstBlock = true;
      for (const b of blocks) {
        const st = await fontStyle(page, b);
        const rtl = RTL.test(b.text);
        const before = Math.max(0, Math.min(60, b.y - prevBottom)) * 20;
        const left = Math.max(0, b.x - marg) * 20;
        const props = `${firstBlock ? breakBefore : ''}<w:spacing w:before="${Math.round(before)}" w:after="0"/>${left > 40 && !rtl ? `<w:ind w:left="${Math.round(left)}"/>` : ''}${rtl ? '<w:bidi/><w:jc w:val="left"/>' : ''}`;
        const rpr = `<w:rFonts w:ascii="${FONTS[st.c.font]}" w:hAnsi="${FONTS[st.c.font]}" w:cs="${FONTS[st.c.font]}"/>${st.c.bold ? '<w:b/>' : ''}${st.c.italic ? '<w:i/>' : ''}<w:sz w:val="${Math.round(b.size * 2)}"/><w:szCs w:val="${Math.round(b.size * 2)}"/>${rtl ? '<w:rtl/>' : ''}`;
        body += `<w:p><w:pPr>${props}</w:pPr><w:r><w:rPr>${rpr}</w:rPr><w:t xml:space="preserve">${escXml(b.text)}</w:t></w:r></w:p>`;
        prevBottom = b.y + b.h;
        firstBlock = false;
      }
    }
    onProgress(n / pdf.numPages);
  }

  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';
  const sect = `<w:sectPr><w:pgSz w:w="${PW}" w:h="${PH}"/><w:pgMar w:top="${marg * 20}" w:right="${marg * 20}" w:bottom="${marg * 20}" w:left="${marg * 20}" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdSt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${media.map((m, i) => `<Relationship Id="rIdImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`).join('')}</Relationships>`);
  zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`);
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}${sect}</w:body></w:document>`);
  for (const m of media) zip.file('word/media/' + m.name, m.bytes);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
