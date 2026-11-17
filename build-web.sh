#!/bin/sh
# Build the browser version for a static host (Cloudflare Pages, Netlify, GitHub Pages, any web server).
# Usage: ./build-web.sh [output-dir]      → web-dist/ and Bloch-web.zip next to this script
set -e
SRC="$(cd "$(dirname "$0")" && pwd)"
OUT="${1:-$SRC/web-dist}"
rm -rf "$OUT"; mkdir -p "$OUT"
cd "$SRC" && cp -R index.html style.css js vendor samples docs "$OUT/"
# keep it out of search engines, and make hosts serve fresh files after an update
printf 'User-agent: *\nDisallow: /\n' > "$OUT/robots.txt"
printf '/*\n  Cache-Control: no-cache\n  X-Robots-Tag: noindex, nofollow\n  X-Content-Type-Options: nosniff\n' > "$OUT/_headers"
rm -f "$SRC/Bloch-web.zip"; (cd "$OUT" && zip -qr "$SRC/Bloch-web.zip" .)
du -sh "$OUT" "$SRC/Bloch-web.zip"
