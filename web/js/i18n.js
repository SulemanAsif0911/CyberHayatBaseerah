// Urdu interface. A translation table is applied to the screen's text (and again whenever the screen changes).
import { settings, saveSettings } from './store.js';
import { h, openSheet, ic } from './ui.js';

const UR = {
  'Scan': 'اسکین', 'Convert': 'تبدیل کریں', 'Merge': 'یکجا کریں', 'Images to PDF': 'تصاویر سے PDF', 'Split': 'تقسیم کریں', 'Compress': 'سائز کم کریں', 'Protect': 'محفوظ کریں',
  'PDF to Pictures': 'PDF سے تصاویر', 'Organize': 'صفحات ترتیب', 'Compare': 'موازنہ', 'Search files': 'فائلیں تلاش کریں', 'More tools': 'مزید ٹولز',
  'Read, mark up & sign PDFs': 'PDF پڑھیں، نشان لگائیں اور دستخط کریں', 'Everything stays on your device — no account, no uploads.': 'سب کچھ آپ کے فون میں رہتا ہے — نہ اکاؤنٹ، نہ اپ لوڈ۔',
  'Open PDF': 'PDF کھولیں', 'Tools': 'ٹولز', 'Recent': 'حالیہ', 'No recent files yet': 'ابھی کوئی حالیہ فائل نہیں', 'Open a PDF to get started.': 'شروع کرنے کے لیے PDF کھولیں۔',
  'No files match your search.': 'تلاش سے کوئی فائل نہیں ملی۔', 'All': 'سب', 'Favourites': 'پسندیدہ', ' Favourites': ' پسندیدہ',
  'Open': 'کھولیں', 'Share': 'شیئر کریں', 'Remove from list': 'فہرست سے ہٹائیں', 'Add to favourites': 'پسندیدہ میں شامل کریں', 'Remove from favourites': 'پسندیدہ سے ہٹائیں',
  'Move to folder…': 'فولڈر میں منتقل کریں…', 'Change folder…': 'فولڈر تبدیل کریں…', 'Move to folder': 'فولڈر میں منتقل کریں', 'New folder…': 'نیا فولڈر…', 'New folder': 'نیا فولڈر', 'Remove from folder': 'فولڈر سے نکالیں', 'Folder name': 'فولڈر کا نام',
  'Settings': 'ترتیبات', 'Appearance': 'ظاہری شکل', 'System': 'سسٹم', 'Light': 'روشن', 'Dark': 'تاریک', 'Reading defaults': 'پڑھنے کی ترتیبات', 'Normal': 'عام', 'Night': 'رات', 'Sepia': 'سیپیا',
  'Scroll': 'اسکرول', 'Keep screen on while reading': 'پڑھتے وقت اسکرین آن رکھیں', 'Reopen at last page': 'آخری صفحے پر دوبارہ کھولیں', 'Storage': 'اسٹوریج', 'Clear recent files': 'حالیہ فائلیں صاف کریں', 'About': 'تعارف', 'Private by design': 'بنیادی طور پر نجی',
  'Edit & annotate': 'ترمیم اور نشان دہی', 'Bookmark this page': 'اس صفحے پر بُک مارک', 'Read aloud': 'بلند آواز سے پڑھیں', 'Highlights & notes': 'ہائی لائٹس اور نوٹس', 'Trim margins': 'حاشیے کم کریں',
  'View settings': 'دیکھنے کی ترتیبات', 'Save a copy…': 'کاپی محفوظ کریں…', 'Print / Save as PDF': 'پرنٹ / PDF محفوظ کریں', 'Organize pages': 'صفحات ترتیب دیں', 'Split / extract pages': 'صفحات الگ کریں',
  'Export pages as images': 'صفحات بطور تصاویر', 'Add page numbers': 'صفحہ نمبر شامل کریں', 'Headers, footers & Bates': 'ہیڈر، فوٹر اور بیٹس', 'Add watermark': 'واٹر مارک شامل کریں', 'Protect with password': 'پاس ورڈ لگائیں',
  'Remove password': 'پاس ورڈ ہٹائیں', 'Compress PDF': 'PDF کا سائز کم کریں', 'Remove hidden data': 'پوشیدہ معلومات ہٹائیں', 'Flatten': 'فلیٹن کریں', 'Convert to Excel': 'Excel میں تبدیل کریں', 'Convert to Word': 'Word میں تبدیل کریں',
  'Extract text (.txt)': 'متن نکالیں (.txt)', 'Document info': 'دستاویز کی معلومات', 'Bookmarks': 'بُک مارکس', 'Outline': 'فہرست', 'Pages': 'صفحات', 'Search': 'تلاش', 'Find in document': 'دستاویز میں تلاش کریں',
  'Cancel': 'منسوخ کریں', 'OK': 'ٹھیک ہے', 'Save': 'محفوظ کریں', 'Close': 'بند کریں', 'Apply': 'لاگو کریں', 'Start': 'شروع کریں', 'Create': 'بنائیں', 'Continue': 'جاری رکھیں', 'Done': 'مکمل', 'Delete': 'حذف کریں',
  'Remove': 'ہٹائیں', 'Clear': 'صاف کریں', 'Export': 'برآمد کریں', 'Clean': 'صاف کریں', 'Save to device': 'فون میں محفوظ کریں', 'Open in Cyber Hayat Basirah': 'سائبر حیات بصیرہ میں کھولیں', 'Your PDF is ready': 'آپ کی PDF تیار ہے', 'Your file is ready': 'آپ کی فائل تیار ہے',
  'Please wait…': 'براہ کرم انتظار کریں…', 'Choose a folder and file name': 'فولڈر اور فائل کا نام منتخب کریں', 'Send with any app': 'کسی بھی ایپ سے بھیجیں', 'View and keep editing': 'دیکھیں اور ترمیم جاری رکھیں',
  'Word to PDF': 'Word سے PDF', 'PDF to Word': 'PDF سے Word', 'Text to PDF': 'متن سے PDF', 'PDF to Text': 'PDF سے متن', 'PDF to Excel': 'PDF سے Excel', 'Everything is converted on your device. Nothing is uploaded.': 'سب کچھ آپ کے فون پر تبدیل ہوتا ہے۔ کچھ اپ لوڈ نہیں ہوتا۔',
  'Draw': 'ڈرائنگ', 'Text': 'متن', 'Sign': 'دستخط', 'Image': 'تصویر', 'More': 'مزید', 'Undo': 'واپس', 'Redo': 'دوبارہ', 'Highlight': 'ہائی لائٹ', 'Underline': 'انڈر لائن', 'Pen': 'قلم', 'Erase': 'مٹائیں', 'Shapes': 'شکلیں',
  'Compare two PDFs': 'دو PDF کا موازنہ', 'Compare PDFs': 'PDF کا موازنہ', 'Search all my files': 'میری تمام فائلوں میں تلاش', 'Headers, footers & Bates numbers': 'ہیڈر، فوٹر اور بیٹس نمبر', 'Headers & footers': 'ہیڈر اور فوٹر',
  'Excel, PowerPoint or web page to PDF': 'Excel، PowerPoint یا ویب پیج سے PDF', 'App lock': 'ایپ لاک', 'Language': 'زبان', 'Older version': 'پرانا ورژن', 'Newer version': 'نیا ورژن', 'Tap to choose': 'منتخب کرنے کے لیے ٹیپ کریں',
  'Set a PIN': 'پن سیٹ کریں', 'Cyber Hayat Basirah is locked': 'سائبر حیات بصیرہ مقفل ہے', 'Enter your PIN': 'اپنا پن درج کریں', 'Change PIN': 'پن تبدیل کریں', 'Turn off app lock': 'ایپ لاک بند کریں', 'Choose a PIN': 'پن منتخب کریں', 'Repeat the PIN': 'پن دوبارہ لکھیں',
  'Enter current PIN': 'موجودہ پن لکھیں', 'PIN length': 'پن کی لمبائی', 'Header': 'ہیڈر', 'Footer': 'فوٹر', 'Left': 'بائیں', 'Centre': 'درمیان', 'Right': 'دائیں', 'Size': 'سائز', 'Result': 'نتیجہ', 'Format': 'فارمیٹ', 'Quality': 'معیار',
  'Pages ': 'صفحات ', 'Page': 'صفحہ', 'Highlights & notes ': 'ہائی لائٹس اور نوٹس', 'Export summary': 'خلاصہ برآمد کریں', 'Save report': 'رپورٹ محفوظ کریں', 'Stop': 'روکیں', 'Pause': 'وقفہ', 'Resume': 'جاری رکھیں',
  'Balanced': 'متوازن', 'Smaller': 'چھوٹا', 'Smallest': 'سب سے چھوٹا', 'Password': 'پاس ورڈ', 'Options': 'اختیارات', 'Select all': 'سب منتخب کریں', 'Rotate': 'گھمائیں', 'Duplicate': 'نقل بنائیں', 'Copy': 'کاپی', 'Paste': 'پیسٹ', 'Back': 'واپس',
};
const orig = new WeakMap();
let obs = null;

function trText(node) {
  const raw = node.nodeValue; const t = raw.trim(); if (!t) return;
  const ur = UR[t] || UR[raw];
  if (!orig.has(node)) { if (!ur) return; orig.set(node, raw); }
  if (ur) node.nodeValue = raw.replace(t, ur);
}
const ATTRS = ['placeholder', 'aria-label', 'title'];
function trEl(el) {
  for (const a of ATTRS) { const v = el.getAttribute && el.getAttribute(a); if (v && UR[v.trim()]) { if (!el.hasAttribute('data-en-' + a)) el.setAttribute('data-en-' + a, v); el.setAttribute(a, UR[v.trim()]); } }
}
function walk(root) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let n = root.nodeType === 3 ? root : w.currentNode;
  const visit = (x) => { if (x.nodeType === 3) { if (x.parentNode && !/^(SCRIPT|STYLE|TEXTAREA|INPUT)$/.test(x.parentNode.nodeName) && !x.parentNode.closest('.page, .textLayer, [data-noi18n]')) trText(x); } else trEl(x); };
  if (root.nodeType === 3) { visit(root); return; }
  visit(root); while ((n = w.nextNode())) visit(n);
}
function restore() {
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n; while ((n = w.nextNode())) if (orig.has(n)) { n.nodeValue = orig.get(n); orig.delete(n); }
  document.querySelectorAll('[data-en-placeholder],[data-en-aria-label],[data-en-title]').forEach((el) => ATTRS.forEach((a) => { if (el.hasAttribute('data-en-' + a)) { el.setAttribute(a, el.getAttribute('data-en-' + a)); el.removeAttribute('data-en-' + a); } }));
}

export function applyLang() {
  const ur = settings.lang === 'ur';
  const r = document.documentElement;
  r.setAttribute('lang', ur ? 'ur' : 'en'); r.setAttribute('dir', ur ? 'rtl' : 'ltr');
  if (obs) { obs.disconnect(); obs = null; }
  if (!ur) { restore(); return; }
  walk(document.body);
  let q = false;
  obs = new MutationObserver((muts) => {
    if (q) return; q = true;
    requestAnimationFrame(() => { q = false; obs.disconnect(); muts.forEach((m) => { m.addedNodes.forEach((n) => walk(n)); if (m.type === 'characterData') trText(m.target); if (m.type === 'attributes') trEl(m.target); }); obs.observe(document.body, OPTS); });
  });
  const OPTS = { childList: true, subtree: true, characterData: true };
  obs.observe(document.body, OPTS);
}

export function initI18n() { if (settings.lang === 'ur') applyLang(); }

export function languageSheet() {
  const wrap = h(`<div><button class="row" data-l="en">${ic(settings.lang !== 'ur' ? 'check-check' : 'languages')}<span class="grow">English</span></button>
    <button class="row" data-l="ur">${ic(settings.lang === 'ur' ? 'check-check' : 'languages')}<span class="grow" dir="rtl">اردو (Urdu)</span></button>
    <div class="hint" style="margin-top:8px">Menus, buttons and main screens are translated to Urdu with right-to-left layout. Long explanations and messages stay in English. Your PDFs are never changed.</div></div>`);
  const sheet = openSheet({ title: 'Language', html: wrap });
  wrap.addEventListener('click', (e) => { const b = e.target.closest('[data-l]'); if (!b) return; settings.lang = b.dataset.l; saveSettings(); sheet.close(true); applyLang(); });
}
