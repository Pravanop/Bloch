#!/bin/sh
# Sign Bloch.app with your Developer ID, have Apple notarize it, and make a signed, notarized disk image.
#
# One-time setup (needs the paid Apple Developer Program):
#   1. Xcode ▸ Settings ▸ Accounts ▸ Manage Certificates ▸ + ▸ "Developer ID Application"
#      (or create it at developer.apple.com ▸ Certificates). `security find-identity -v -p codesigning` lists it.
#   2. Make an app-specific password at appleid.apple.com (Sign-In and Security ▸ App-Specific Passwords), then:
#        xcrun notarytool store-credentials bloch-notary --apple-id YOU@EXAMPLE.COM --team-id YOURTEAMID
#      (it asks for the app-specific password and keeps it in your keychain).
#
# Each release:
#   ARCH=universal npm run build:mac           # builds dist/Bloch-darwin-universal/Bloch.app
#   IDENTITY="Developer ID Application: Your Name (TEAMID)" sh electron/notarize-mac.sh
#   NOTARIZED=1 sh build-web.sh                # download page without the "Open Anyway" note
#
# Optional: ARCH (default universal), PROFILE (default bloch-notary), OUT (default release).
set -e
SRC="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="${ARCH:-universal}"; PROFILE="${PROFILE:-bloch-notary}"; OUT="${OUT:-release}"
case "$OUT" in /*) ;; *) OUT="$SRC/$OUT" ;; esac
[ -n "$IDENTITY" ] || { echo "Set IDENTITY to your certificate name, e.g. IDENTITY=\"Developer ID Application: Your Name (TEAMID)\"" >&2; exit 1; }
VERSION="$(node -p "JSON.parse(require('fs').readFileSync('$SRC/package.json', 'utf8')).version")"
APP="$SRC/dist/Bloch-darwin-$ARCH/Bloch.app"
[ -d "$APP" ] || { echo "Build the app first: ARCH=$ARCH npm run build:mac" >&2; exit 1; }
mkdir -p "$OUT"; TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

echo "1/4 Signing the app with the hardened runtime"
# electron-osx-sign turns the hardened runtime on and applies Electron's standard entitlements by default
"$SRC/node_modules/.bin/electron-osx-sign" "$APP" --identity="$IDENTITY"
codesign --verify --deep --strict --verbose=2 "$APP"

echo "2/4 Notarizing the app (a few minutes)"
ditto -c -k --keepParent "$APP" "$TMP/Bloch.zip"
xcrun notarytool submit "$TMP/Bloch.zip" --keychain-profile "$PROFILE" --wait
xcrun stapler staple "$APP"

echo "3/4 Making the disk image"
sh "$SRC/electron/make-dmg.sh" "$APP" "$OUT" "$VERSION" "$ARCH" >/dev/null
DMG="$OUT/Bloch-$VERSION-$ARCH.dmg"
codesign --force --sign "$IDENTITY" --timestamp "$DMG"

echo "4/4 Notarizing the disk image"
xcrun notarytool submit "$DMG" --keychain-profile "$PROFILE" --wait
xcrun stapler staple "$DMG"

spctl --assess --type open --context context:primary-signature -v "$DMG" || true
echo "Done: $DMG"
shasum -a 256 "$DMG"
