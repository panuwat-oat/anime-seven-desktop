#!/usr/bin/env bash
# Build the signed macOS (Apple Silicon) app + updater bundle and add "darwin-aarch64" to the release's latest.json.
# Usage: tools/release-mac.sh <version> ["notes"]
# Version must already be in tauri.conf.json (release.ps1 bumps it). Windows half of latest.json is kept:
# taken from release/latest.json if present, else downloaded from GitHub release v<version>.
set -euo pipefail
VER="${1:?usage: tools/release-mac.sh <version> [notes]}"
NOTES="${2:-}"
cd "$(dirname "$0")/.."
REPO=panuwat-oat/anime-seven-desktop

CONF_VER=$(node -p "require('./src-tauri/tauri.conf.json').version")
[ "$CONF_VER" = "$VER" ] || { echo "tauri.conf.json is $CONF_VER, not $VER (bump first)"; exit 1; }

KEY="$HOME/.tauri-keys/anime-seven.key"
[ -f "$KEY" ] || { echo "updater key missing: $KEY"; exit 1; }
export TAURI_SIGNING_PRIVATE_KEY="$(cat "$KEY")" TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
export PATH="$(brew --prefix rustup)/bin:$PATH"

npx tauri build --bundles app,dmg

B=src-tauri/target/release/bundle
TGZ="$B/macos/Anime Seven.app.tar.gz"
DMG=$(ls "$B"/dmg/*_"${VER}"_aarch64.dmg)
[ -f "$TGZ" ] && [ -f "$TGZ.sig" ] || { echo "updater bundle not built: $TGZ(.sig)"; exit 1; }

mkdir -p release
cp "$TGZ" "release/AnimeSeven-$VER-mac-arm64.app.tar.gz"
cp "$DMG" "release/AnimeSeven-$VER-mac-arm64.dmg"
[ -f release/latest.json ] && [ "$(node -p "require('./release/latest.json').version")" = "$VER" ] \
  || gh release download "v$VER" -R "$REPO" -p latest.json -D release --clobber 2>/dev/null \
  || echo "{\"version\":\"$VER\",\"notes\":\"\",\"pub_date\":\"$(date -u +%FT%TZ)\",\"platforms\":{}}" > release/latest.json

SIG="$(cat "$TGZ.sig")" VER="$VER" NOTES="$NOTES" node -e '
const fs = require("fs"), f = "release/latest.json", j = JSON.parse(fs.readFileSync(f, "utf8"))
if (j.version !== process.env.VER) throw new Error("latest.json is " + j.version)
if (process.env.NOTES) j.notes = process.env.NOTES
j.platforms["darwin-aarch64"] = {
  signature: process.env.SIG.trim(),
  url: `https://github.com/panuwat-oat/anime-seven-desktop/releases/download/v${process.env.VER}/AnimeSeven-${process.env.VER}-mac-arm64.app.tar.gz`,
}
fs.writeFileSync(f, JSON.stringify(j, null, 2))
console.log("platforms:", Object.keys(j.platforms).join(", "))'

echo
echo "Built release/AnimeSeven-$VER-mac-arm64.{dmg,app.tar.gz} and updated release/latest.json"
echo "Upload (release v$VER must exist; --clobber replaces latest.json):"
echo "gh release upload v$VER release/AnimeSeven-$VER-mac-arm64.dmg release/AnimeSeven-$VER-mac-arm64.app.tar.gz release/latest.json -R $REPO --clobber"
