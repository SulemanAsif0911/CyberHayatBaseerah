# Cyber Hayat Basirah — PDF viewer + editor for Android

Themed with the Cyber Hayat brand: coral-red `#C23B3B` accent (gradient `#E2645A → #7A1F1F`), warm near-black ink `#111`, warm neutral surfaces, dark mode `#111214`. Launcher icon is the Cyber Hayat badge.

Native Android shell (WebView, `assets/www`) + PDF.js (rendering) + pdf-lib (editing). Fully offline.

## Layout
- `web/` – the app (HTML/CSS/ES modules). `web/js/*.js` are the app modules; `web/js/vendor` holds PDF.js / pdf-lib.
- `android/` – manifest, resources, 6 small Java classes (WebView host, asset server, file bridge, share provider, print adapter).
- `tools/build.sh` – builds + zipaligns + signs `dist/CyberHayatBasirah.apk` (needs: JDK, `aapt`, `dx`, `zipalign`, `apksigner`, Android API-23 `android.jar`; on Ubuntu: `apt install aapt apksigner zipalign dalvik-exchange android-sdk-platform-23`).
- `tools/assemble_vendor.py` – copies PDFium (WebAssembly) / pdf-lib / icons from `vendor/node_modules` (run `npm i @embedpdf/pdfium@2.15.1 pdf-lib@1.17.1 lucide-static @fontsource-variable/inter` in `vendor/`).
- `keystore/folio-release.jks` – signing key (store/key password: `folio-pdf-2026`). Keep it: updates must be signed with the same key. Change the password before publishing.

## Features
View: continuous / horizontal / page-by-page, pinch + double-tap zoom, search, outline, thumbnails, bookmarks, night / sepia, password PDFs, forms, links, print.
Edit: highlight / underline / strike from selected text, pen, text (incl. Urdu/Arabic), shapes, arrows, whiteout, signature, images, eraser, undo/redo, form filling; save in place / save a copy / share.
Pages & tools: organize (rotate, delete, duplicate, reorder, insert blank/PDF/images, extract), merge, split, images→PDF, export as images, page numbers, watermark.

## New in 1.1
- **Edit existing text** (Edit text tool): tap a line/paragraph, retype or delete it. The original glyphs are removed from the page content stream (`web/js/textops.js`), the replacement uses the matching font family, size and colour. Text that is part of an image/outlines is covered instead, and you are told.
- **Scanner** (camera or gallery): automatic page detection, draggable corners, perspective correction, Magic / B&W / Grayscale / Lighten filters, brightness & contrast, multi-page, export to PDF (`scan.js`, `imgproc.js`).
- **Convert**: Word (.docx) → PDF, PDF → Word (editable text or page pictures), Text → PDF, PDF → Text (`docx2pdf.js`, `pdf2docx.js`, `convert.js`).
- **Images → PDF** fixed: native multi-file picker, tolerant image decoding, result opens straight away.

Known limits: legacy `.doc` is not supported (save as .docx); PDF → Word does not recreate tables/pictures in editable mode; no OCR; password-protected PDFs cannot be edited; the Java layer was compiled but not run on a physical device here.


## New in 1.2
- **PDFium engine** (the engine inside Chrome) replaces PDF.js for drawing, text, search, links, outline and passwords (`web/js/pdfium.js`).
- **New page viewer** (`web/js/pdfview.js`): zoom is anchored to the page point under your fingers, so pinch / double-tap no longer jump; zoomed pages are drawn as a window so memory stays low on small phones.
- Form fields are real inputs (`formlayer.js`) and are written back into the PDF on save.
- Layout work for small phones, foldables, tablets, landscape; WebView-too-old warning instead of a blank screen.
- Password protect / unlock, compress and offline OCR (English + Urdu) from 1.1.x are included.

## New in 1.5
- OCR / AI reader removed. Home-screen **PDF to Pictures** tool saves any PDF's pages as PNG/JPG.

## New in 1.6
Compare two PDFs · Search all files (indexed, offline) · PDF to Excel · Excel / PowerPoint / web page to PDF · Headers, footers & Bates numbering · Remove hidden data · Flatten (forms + comments) · Highlights & notes list/export · Read aloud (system TTS) · Trim margins · Favourites & folders · PIN app lock (+ hide in recent apps) · Urdu interface (RTL) · ✓ / ✗ stamps and "fill a flat form". Redact, signature, initials, date stamp, night/sepia already existed.
