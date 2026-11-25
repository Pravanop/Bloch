#!/bin/sh
# Make a drag-to-Applications disk image. Usage: electron/make-dmg.sh <path to Bloch.app> <output dir> <version> [arch name used in the file, default arm64]
set -e
APP="$1"; OUT="$2"; VER="$3"; ARCH="${4:-arm64}"
SRC="$(cd "$(dirname "$0")" && pwd)"
STAGE="$OUT/dmg-stage"
rm -rf "$STAGE"; mkdir -p "$STAGE"
ditto "$APP" "$STAGE/Bloch.app"                 # ditto keeps the code signature and attributes
ln -s /Applications "$STAGE/Applications"
cp "$SRC/dmg-readme.txt" "$STAGE/READ ME FIRST.txt"
# licence texts that travel with the app (Electron / Chromium, and Bloch's own notices)
DIST="$(dirname "$APP")"
mkdir -p "$STAGE/Licences"
for f in LICENSE LICENSES.chromium.html; do [ -f "$DIST/$f" ] && cp "$DIST/$f" "$STAGE/Licences/Electron-$f"; done
cp "$SRC/../THIRD_PARTY_NOTICES.md" "$STAGE/Licences/" 2>/dev/null || true
DMG="$OUT/Bloch-$VER-$ARCH.dmg"
rm -f "$DMG"
hdiutil create -volname "Bloch $VER" -srcfolder "$STAGE" -ov -format UDZO -fs HFS+ "$DMG" >/dev/null
rm -rf "$STAGE"
echo "$DMG"
