# Anime Seven Desktop

Windows desktop player for anime-seven.com, the twin of the Android app. Tauri 2 (Rust backend, WebView2 frontend),
React + TypeScript UI, HLS playback through hls.js, Thai-dub YouTube catalog, watch history synced through a GitHub
secret gist (same format as the Android app and the userscript).

Plan and decisions: [docs/PLAN.md](docs/PLAN.md).

## Requirements

- Rust (stable) with a working linker. This machine uses the `x86_64-pc-windows-gnu` toolchain; MinGW (`dlltool`,
  `gcc`, `windres`) must be on `PATH`, for example `C:\Users\<you>\scoop\apps\mingw\current\bin`.
- Node 24 / npm, WebView2 runtime.

## Dev commands

```
npm install
npm run tauri dev                      # vite on :1420 + the app (origin http://localhost:1420)
npm run build                          # tsc + vite build -> dist/
npm test                               # vitest: player controller / skip / format (21)
cd src-tauri && cargo test            # parsers, history merge, png strip, m3u8 rewrite, ...
cd src-tauri && cargo build --features custom-protocol   # debug exe that serves dist/ (origin http://tauri.localhost)
src-tauri\target\debug\anime-seven-desktop.exe --selftest # live checks against the real site, prints PASS/FAIL
```

`--selftest` checks: home cards, series(3113), video() of the latest episode, then master playlist, media playlist
and first segment through the same code the `a7v` scheme uses (segment must start with MPEG-TS sync bytes), preview
VTT + sprite, the YouTube catalog and a search that goes through the hidden Cloudflare window.

Dev smoke screen: with `A7_AUTOTEST=1` it plays the newest Swallowed Star episode with hls.js, then Dr. STONE ep 1
through the YouTube IFrame API, logs `currentTime` to `%TEMP%\a7-smoke.log` and exits.

## Layout

```
src-tauri/src   lib.rs (setup, plugins, window, media keys) net cf parsers client ytcatalog fourhd history store gist
                videoproto (a7v scheme) commands selftest
src             main.tsx Root.tsx PlayerView.tsx a7.ts (window.a7 shim) shared-types.ts externalLinks.ts, screens (App, screens/, components/, hooks/, lib/), player/, smoke/ (dev only, `?smoke` under tauri dev)
```

## Release (placeholder)

1. Bump the version in `package.json` and `src-tauri/tauri.conf.json`.
2. `TAURI_SIGNING_PRIVATE_KEY=<path to C:\Users\<you>\.tauri-keys\anime-seven.key> npm run tauri build`
   (the private key stays outside the repo; only the public key is in `tauri.conf.json`).
3. Upload the NSIS installer, its `.sig` and `latest.json` to a GitHub release of `panuwat-oat/anime-seven-desktop`
   (the updater endpoint is `releases/latest/download/latest.json`).

## Testing without touching your gist

Run any instance with `A7_NO_SYNC=1`: sync stays Off, nothing is pulled or pushed, credentials in Credential Manager are not read or cleared.

