#!/bin/sh
# Build the browser version for a static host (Cloudflare Pages, Netlify, GitHub Pages, any web server).
# Usage: [NOTARIZED=1] ./build-web.sh [output-dir]      → web-dist/ and Bloch-web.zip next to this script
# Layout: download page at /, the app itself at /app/. NOTARIZED=1 drops the "Open Anyway" note from the page.
set -e
SRC="$(cd "$(dirname "$0")" && pwd)"
OUT="${1:-$SRC/web-dist}"
VERSION="$(node -p "JSON.parse(require('fs').readFileSync('$SRC/package.json', 'utf8')).version")"
DMG="$SRC/release/Bloch-$VERSION-universal.dmg"
rm -rf "$OUT"; mkdir -p "$OUT/app" "$OUT/img"
# the app lives under /app/, the download page at the site root
cd "$SRC" && cp -R index.html style.css js vendor samples docs "$OUT/app/"
rm -f "$OUT/app/docs/Bloch-User-Manual.pdf"
cp docs/img/overview.png "$OUT/img/"
# fill in the download page: version, and size and checksum of the disk image if it has been built
SHA="shown on the release page"; SIZE="about 210 MB"
if [ -f "$DMG" ]; then SHA="$(shasum -a 256 "$DMG" | cut -d' ' -f1)"; SIZE="$(( $(stat -f%z "$DMG") / 1000000 )) MB"; fi
NOTARIZED="${NOTARIZED:-0}" VERSION="$VERSION" SHA="$SHA" SIZE="$SIZE" python3 - "$SRC/site/index.html" "$OUT/index.html" <<'PY'
import os, re, sys
s = open(sys.argv[1], encoding='utf8').read()
if os.environ['NOTARIZED'] == '1':
    s = re.sub(r'<!--UNNOTARIZED-->.*?<!--/UNNOTARIZED-->\n?', '', s, flags=re.S)
for k in ('VERSION', 'SHA256', 'SIZE'):
    s = s.replace('{{%s}}' % k, os.environ['SHA' if k == 'SHA256' else k])
open(sys.argv[2], 'w', encoding='utf8').write(s)
PY
# let search engines in, and make hosts serve fresh files after an update
printf 'User-agent: *\nAllow: /\n' > "$OUT/robots.txt"
printf '/*\n  Cache-Control: no-cache\n  X-Content-Type-Options: nosniff\n' > "$OUT/_headers"
rm -f "$SRC/Bloch-web.zip"; (cd "$OUT" && zip -qr "$SRC/Bloch-web.zip" .)
du -sh "$OUT" "$SRC/Bloch-web.zip"
