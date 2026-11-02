#!/usr/bin/env python3
"""Copies third-party web assets into web/ and builds the SVG icon sprite."""
import os, re, shutil, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NM = os.path.join(ROOT, "vendor", "node_modules")
WEB = os.path.join(ROOT, "web")

def cp(src, dst):
    dst = os.path.join(WEB, dst)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copy2(os.path.join(NM, src), dst)

def cptree(src, dst):
    dst = os.path.join(WEB, dst)
    if os.path.exists(dst): shutil.rmtree(dst)
    shutil.copytree(os.path.join(NM, src), dst)

# PDF.js legacy build (Chrome 70+ compatible) -------------------------------
cp("pdf-lib/dist/pdf-lib.min.js", "js/vendor/pdf-lib.min.js")
cp("@embedpdf/pdfium/dist/index.browser.js", "js/vendor/pdfium/index.browser.js")
cp("@embedpdf/pdfium/dist/pdfium.wasm", "js/vendor/pdfium/pdfium.wasm")
cp("@techstark/opencv-js/dist/opencv.js", "js/vendor/opencv.js")
cp("jszip/dist/jszip.min.js", "js/vendor/jszip.min.js")
cp("@cantoo/pdf-lib/dist/pdf-lib.min.js", "js/vendor/pdf-lib-enc.min.js")
# OCR (tesseract.js + wasm core + language data), all offline
cp("@fontsource-variable/inter/files/inter-latin-wght-normal.woff2", "fonts/inter-latin-wght-normal.woff2")
[shutil.copy2(os.path.join(NM, "@embedpdf/pdfium", a), os.path.join(WEB, "licenses", b)) for a, b in (("LICENSE", "embedpdf-pdfium-LICENSE.txt"), ("LICENSE.pdfium", "pdfium-LICENSE.txt"))] if os.path.isdir(os.path.join(WEB,"licenses")) else None

# Icon sprite --------------------------------------------------------------
ICONS = """menu file search folder-open file-text share-2 save undo-2 redo-2 pen-line pen highlighter underline strikethrough type
square circle arrow-up-right minus image signature eraser trash-2 rotate-cw rotate-ccw copy plus x chevron-left chevron-right
chevron-up chevron-down moon sun settings info list layout-grid bookmark maximize minimize printer scissors merge download check
ellipsis-vertical mouse-pointer-2 zoom-in zoom-out lock clock star file-plus files images stamp hash droplets file-output move
grip-vertical arrow-left arrow-up arrow-down book-open folder-plus palette bold italic align-left align-center align-right
text-cursor-input history file-down file-up sun-moon smartphone expand scan-line hand sparkles shield-check wifi-off copy-plus
file-input file-spreadsheet presentation globe file-code circle-alert triangle-alert rectangle-horizontal list-tree text-search rows-3 columns-2 sliders-horizontal layers file-stack
file-minus-2 file-image gallery-vertical monitor panel-left check-check move-horizontal camera scan crop eye-off link sticky-note stamp square-check-big text-cursor mic volume-2 book-a languages fingerprint star folder folder-plus calendar-days sun contrast replace file-type zap arrow-left-right image-plus scan-text wand-sparkles git-compare panel-top table layout-dashboard lock-keyhole play pause key-round""".split()
out = ['<svg xmlns="http://www.w3.org/2000/svg" style="display:none">']
for n in ICONS:
    p = os.path.join(NM, "lucide-static", "icons", n + ".svg")
    s = open(p, encoding="utf8").read()
    inner = re.search(r"<svg[^>]*>(.*)</svg>", s, re.S).group(1)
    inner = re.sub(r"\s+", " ", inner).strip()
    out.append(f'<symbol id="i-{n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{inner}</symbol>')
out.append("</svg>")
open(os.path.join(WEB, "icons.svg"), "w", encoding="utf8").write("\n".join(out))
print("sprite icons:", len(ICONS))

