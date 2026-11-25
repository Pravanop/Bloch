#!/bin/sh
# Build Bloch.app and ad-hoc sign it.
# Usage: [ARCH=arm64|x64|universal] electron/build-mac.sh [output-dir]      (default: arm64, dist)   Run `npm install` once first.
# ARCH=universal makes one app that runs natively on Apple Silicon and Intel Macs (about twice the size).
set -e
SRC="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="${ARCH:-arm64}"
OUT="${1:-dist}"; case "$OUT" in /*) ;; *) OUT="$SRC/$OUT" ;; esac
VERSION="$(node -p "JSON.parse(require('fs').readFileSync('$SRC/package.json', 'utf8')).version")"
[ -x "$SRC/node_modules/.bin/electron-packager" ] || { echo "Run 'npm install' first (Electron and the packager are dev dependencies)." >&2; exit 1; }
STAGE="$SRC/.build-stage"
rm -rf "$STAGE"; mkdir -p "$STAGE"
cd "$SRC" && cp -R index.html style.css js vendor samples docs electron LICENSE THIRD_PARTY_NOTICES.md "$STAGE/"
rm -f "$STAGE/electron/build-mac.sh" "$STAGE/electron/make-dmg.sh" "$STAGE/electron/dmg-readme.txt" "$STAGE/electron/make-pdf.cjs" "$STAGE/docs/Bloch-User-Manual.pdf"
cat > "$STAGE/package.json" <<JSON
{ "name": "bloch", "productName": "Bloch", "version": "$VERSION", "main": "electron/main.cjs", "description": "Crystal structure viewer and editor" }
JSON
"$SRC/node_modules/.bin/electron-packager" "$STAGE" Bloch --platform=darwin --arch="$ARCH" --out="$OUT" --overwrite \
  --icon="$SRC/electron/icon.icns" --app-bundle-id="${BUNDLE_ID:-io.github.pravanop.bloch}" \
  --extend-info="$SRC/electron/extend-info.plist" --prune=false
rm -rf "$STAGE"
# the packager's icon step is flaky on newer macOS: set it by hand, then re-sign ad hoc
APP="$OUT/Bloch-darwin-$ARCH/Bloch.app"
cp "$SRC/electron/icon.icns" "$APP/Contents/Resources/electron.icns"
codesign --force --deep -s - "$APP"
echo "Built $APP (version $VERSION)"
