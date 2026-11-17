#!/bin/sh
# Build Bloch.app for Apple Silicon and ad-hoc sign it.
# Usage: electron/build-mac.sh [output-dir]      (default: dist)   Run `npm install` once first.
set -e
SRC="$(cd "$(dirname "$0")/.." && pwd)"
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
"$SRC/node_modules/.bin/electron-packager" "$STAGE" Bloch --platform=darwin --arch=arm64 --out="$OUT" --overwrite \
  --icon="$SRC/electron/icon.icns" --app-bundle-id=local.bloch.app \
  --extend-info="$SRC/electron/extend-info.plist" --prune=false
rm -rf "$STAGE"
# the packager's icon step is flaky on newer macOS: set it by hand, then re-sign ad hoc
APP="$OUT/Bloch-darwin-arm64/Bloch.app"
cp "$SRC/electron/icon.icns" "$APP/Contents/Resources/electron.icns"
codesign --force --deep -s - "$APP"
echo "Built $APP (version $VERSION)"
