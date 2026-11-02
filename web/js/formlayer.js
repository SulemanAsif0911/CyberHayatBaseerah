// Interactive AcroForm fields drawn as HTML inputs on top of the PDFium bitmap.
// Field structure comes from pdf-lib; typed values are kept on the document and written back on save.
const cache = new WeakMap();

async function loadFields(pdf) {
  if (cache.has(pdf)) return cache.get(pdf);
  const job = (async () => {
    const { PDFDocument } = window.PDFLib;
    const lib = await PDFDocument.load(pdf.srcBytes, { ignoreEncryption: true, updateMetadata: false });
    const pages = lib.getPages();
    const refIndex = new Map(pages.map((p, i) => [p.ref.toString(), i]));
    const list = [];
    for (const f of lib.getForm().getFields()) {
      const L = window.PDFLib;
      const kind = f instanceof L.PDFTextField ? 'text' : f instanceof L.PDFCheckBox ? 'check' : f instanceof L.PDFRadioGroup ? 'radio'
        : f instanceof L.PDFDropdown ? 'select' : f instanceof L.PDFOptionList ? 'list' : null;
      if (!kind) continue;
      let value = '', options = [];
      try {
        if (kind === 'text') value = f.getText() || '';
        else if (kind === 'check') value = f.isChecked();
        else if (kind === 'radio') { value = f.getSelected() || ''; options = f.getOptions(); }
        else { options = f.getOptions(); value = (f.getSelected() || [])[0] || ''; }
      } catch (e) { /* unreadable value */ }
      const ro = (() => { try { return f.isReadOnly(); } catch (e) { return false; } })();
      const multi = kind === 'text' && (() => { try { return f.isMultiline(); } catch (e) { return false; } })();
      const widgets = f.acroField.getWidgets();
      widgets.forEach((w, wi) => {
        const r = w.getRectangle();
        let pi = -1;
        try { const pr = w.P(); if (pr) pi = refIndex.get(pr.toString()); } catch (e) { /* no /P */ }
        if (pi === undefined || pi < 0) {
          // widgets without /P: find the page listing the annotation
          pi = pages.findIndex((p) => { const an = p.node.Annots(); return an && an.asArray().some((x) => x === w.dict || (x && x.toString && w.dict && lib.context.lookup(x) === w.dict)); });
        }
        if (pi < 0) return;
        let on = '';
        try { on = kind === 'radio' ? w.getOnValue().decodeText() : ''; } catch (e) { /* none */ }
        list.push({ name: f.getName(), kind, page: pi, rect: r, value, options, ro, multi, on, wi });
      });
    }
    return list;
  })().catch(() => []);
  cache.set(pdf, job);
  return job;
}

export async function buildFormLayer(pdf, pageIndex, layer, vp1, onChange) {
  if (!pdf.hasForm()) return;
  const fields = (await loadFields(pdf)).filter((f) => f.page === pageIndex);
  layer.textContent = '';
  const cur = (f) => (pdf.formValues.has(f.name) ? pdf.formValues.get(f.name) : f.value);
  for (const f of fields) {
    const [x0, y0] = vp1.convertToViewportPoint(f.rect.x, f.rect.y);
    const [x1, y1] = vp1.convertToViewportPoint(f.rect.x + f.rect.width, f.rect.y + f.rect.height);
    const left = Math.min(x0, x1), top = Math.min(y0, y1), w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
    let el;
    const set = (v) => { pdf.formValues.set(f.name, v); onChange && onChange(f.name, v); };
    if (f.kind === 'text') {
      el = document.createElement(f.multi ? 'textarea' : 'input');
      if (!f.multi) el.type = 'text';
      el.value = cur(f);
      el.style.fontSize = Math.max(7, Math.min(h * (f.multi ? 0.22 : 0.62), 16)) + 'px';
      el.addEventListener('input', () => set(el.value));
    } else if (f.kind === 'check') {
      el = document.createElement('input'); el.type = 'checkbox'; el.className = 'ff-check';
      el.checked = !!cur(f);
      el.style.fontSize = Math.max(8, Math.min(h * 0.9, w * 0.9)) + 'px';
      el.addEventListener('change', () => set(el.checked));
    } else if (f.kind === 'radio') {
      el = document.createElement('input'); el.type = 'radio'; el.className = 'ff-check ff-radio'; el.name = f.name + '_' + pageIndex;
      el.checked = cur(f) === f.on;
      el.addEventListener('change', () => { if (el.checked) set(f.on); });
    } else {
      el = document.createElement('select');
      const blank = document.createElement('option'); blank.value = ''; blank.textContent = ''; el.appendChild(blank);
      f.options.forEach((o) => { const op = document.createElement('option'); op.value = o; op.textContent = o; el.appendChild(op); });
      el.value = cur(f);
      el.style.fontSize = Math.max(7, Math.min(h * 0.6, 16)) + 'px';
      el.addEventListener('change', () => set(el.value));
    }
    el.classList.add('ff'); el.disabled = !!f.ro; el.setAttribute('aria-label', f.name);
    el.style.cssText += `;left:${left}px;top:${top}px;width:${w}px;height:${h}px`;
    layer.appendChild(el);
  }
}
