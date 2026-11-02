#!/usr/bin/env bash
# Builds, aligns and signs the APK.  Usage: tools/build.sh [out.apk]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/dist/CyberHayatBasirah.apk}"
case "$OUT" in /*) ;; *) OUT="$PWD/$OUT";; esac
B="$ROOT/build"; AJ=/usr/lib/android-sdk/platforms/android-23/android.jar
rm -rf "$B"; mkdir -p "$B"/{gen,classes,stage} "$(dirname "$OUT")"
# 1. resources + manifest (+ web assets under assets/www)
mkdir -p "$B/assets"; cp -r "$ROOT/web" "$B/assets/www"
aapt package -f -M "$ROOT/android/AndroidManifest.xml" -S "$ROOT/android/res" -A "$B/assets" \
  -I "$AJ" -J "$B/gen" --min-sdk-version 24 --target-sdk-version 34 \
  --version-code 1 --version-name 1.0.0 -F "$B/stage/base.apk" --auto-add-overlay
# 2. java -> dex
javac -nowarn -source 8 -target 8 -bootclasspath "$AJ" -d "$B/classes" "$ROOT"/android/src/com/folio/pdfstudio/*.java 2>&1 | grep -v "^Note:\|warning:" || true
"$(command -v dx || echo /usr/lib/android-sdk/build-tools/debian/dx)" --dex --min-sdk-version=24 --output="$B/stage/classes.dex" "$B/classes"
# 3. assemble
cd "$B/stage"; cp base.apk unsigned.apk; zip -q -j unsigned.apk classes.dex
# 4. align + sign
zipalign -f -p 4 unsigned.apk aligned.apk
KS="$ROOT/keystore/folio-release.jks"
if [ ! -f "$KS" ]; then mkdir -p "$ROOT/keystore"; keytool -genkeypair -keystore "$KS" -storepass folio-pdf-2026 -keypass folio-pdf-2026 \
  -alias folio -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Folio PDF, O=Folio, C=PK" 2>/dev/null; fi
apksigner sign --ks "$KS" --ks-pass pass:folio-pdf-2026 --key-pass pass:folio-pdf-2026 --out "$OUT" aligned.apk
apksigner verify --verbose "$OUT" | head -5
ls -la "$OUT"
