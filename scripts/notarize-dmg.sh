#!/usr/bin/env bash
# Notarizes and staples the signed .dmg of the current version (electron-builder has done the app inside).
# Uses the notarytool keychain profile APPLE_KEYCHAIN_PROFILE (default: gonext-notary). One-time setup:
#   xcrun notarytool store-credentials gonext-notary --key ~/AuthKey_<key id>.p8 --key-id <key id> --issuer <issuer id>
set -euo pipefail
cd "$(dirname "$0")/.."
dmg="dist/Marsic-Cleanup-$(node -p 'require("./package.json").version')-arm64.dmg"
codesign -v "$dmg"
xcrun notarytool submit "$dmg" --keychain-profile "${APPLE_KEYCHAIN_PROFILE:-gonext-notary}" --wait
xcrun stapler staple "$dmg"
spctl -a -t open --context context:primary-signature -vv "$dmg"
spctl -a -t exec -vv "dist/mac-arm64/Marsic Cleanup.app"
rm -rf dist/mac-arm64  # 270 MB; the .dmg has the same app
echo "Ready: $PWD/$dmg"
