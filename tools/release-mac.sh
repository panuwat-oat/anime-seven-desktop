#!/usr/bin/env bash
# Release from a Mac (Apple Silicon): bump the version, build the macOS app AND the Windows NSIS installer
# (cross-compiled with cargo-xwin), write latest.json with darwin-aarch64 + windows-x86_64, print the gh command.
# Usage: tools/release-mac.sh <version> "<notes>"
# One-time setup: brew install makensis llvm lld; rustup target add x86_64-pc-windows-msvc; cargo install --locked cargo-xwin
# Keys: ~/.tauri-keys/anime-seven.key (updater, never commit).
set -euo pipefail
[ $# -eq 2 ] || { echo "usage: $0 <version> \"<notes>\"" >&2; exit 2; }
VER=$1
NOTES=$2
cd "$(dirname "$0")/.."
REPO=panuwat-oat/anime-seven-desktop
DL="https://github.com/$REPO/releases/download/v$VER"

KEY="$HOME/.tauri-keys/anime-seven.key"
[ -f "$KEY" ] || { echo "updater key missing: $KEY" >&2; exit 1; }
export TAURI_SIGNING_PRIVATE_KEY="$(cat "$KEY")" TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
export PATH="/opt/homebrew/opt/llvm/bin:/opt/homebrew/opt/lld/bin:$(brew --prefix rustup)/bin:$HOME/.cargo/bin:$PATH"
# makensis aborts with std::bad_alloc when no locale is set
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 XWIN_ACCEPT_LICENSE=1

# bump tauri.conf.json, package.json, Cargo.toml (first version line)
VER="$VER" node -e '
const fs = require("fs"), v = process.env.VER
const sub = (f, re, to) => { const s = fs.readFileSync(f, "utf8"), t = s.replace(re, to); if (s === t && !s.includes(v)) throw new Error("no version in " + f); fs.writeFileSync(f, t) }
sub("src-tauri/tauri.conf.json", /"version":\s*"[^"]+"/, `"version": "${v}"`)
sub("package.json", /^(\s*"version":\s*)"[^"]+"/m, `$1"${v}"`)
sub("src-tauri/Cargo.toml", /^version\s*=\s*"[^"]+"/m, `version = "${v}"`)'

npx tauri build --bundles app,dmg
npx tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc

MAC=src-tauri/target/release/bundle
WIN=src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis
TGZ="$MAC/macos/Anime Seven.app.tar.gz"
DMG="$MAC/dmg/Anime Seven_${VER}_aarch64.dmg"
EXE="$WIN/Anime Seven_${VER}_x64-setup.exe"
for f in "$TGZ" "$TGZ.sig" "$DMG" "$EXE" "$EXE.sig"; do [ -f "$f" ] || { echo "missing: $f" >&2; exit 1; }; done

rm -rf release && mkdir release
cp "$EXE" "release/AnimeSeven-Setup-$VER.exe"
cp "$TGZ" "release/AnimeSeven-$VER-mac-arm64.app.tar.gz"
cp "$DMG" "release/AnimeSeven-$VER-mac-arm64.dmg"

VER="$VER" NOTES="$NOTES" DL="$DL" WSIG="$(cat "$EXE.sig")" MSIG="$(cat "$TGZ.sig")" node -e '
const e = process.env
const j = {
  version: e.VER, notes: e.NOTES, pub_date: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
  platforms: {
    "windows-x86_64": { signature: e.WSIG.trim(), url: `${e.DL}/AnimeSeven-Setup-${e.VER}.exe` },
    "darwin-aarch64": { signature: e.MSIG.trim(), url: `${e.DL}/AnimeSeven-${e.VER}-mac-arm64.app.tar.gz` },
  },
}
require("fs").writeFileSync("release/latest.json", JSON.stringify(j, null, 2))'

echo
ls -la release
echo "Commit the version bump (tauri.conf.json, package.json, Cargo.toml, Cargo.lock), push, then:"
echo "gh release create v$VER release/* -R $REPO --title v$VER --notes-file <notes.txt>"
