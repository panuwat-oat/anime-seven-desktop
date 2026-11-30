# Anime Seven Desktop (Windows) — build plan

Windows desktop twin of the Android app at `C:\Users\Aa082\dev\anime-seven-app` (Kotlin, source of truth
for behavior). Approved UI mockup: `docs/mockup-v4-windows.html`
(also https://claude.ai/artifact/RdqbwBo8FscxxiEHHzpBuH). Design is APPROVED by the user — follow it.

## Stack (decided 2026-11-30: Tauri — user wants "ใช้งานได้ดี เร็ว กินสเปคน้อย")

- **Tauri 2** (Rust backend, WebView2 frontend). Rust 1.100 + WebView2 149 already on this PC.
- Frontend: **Vite + React + TypeScript**. Screens are being built separately in
  `C:\Users\Aa082\dev\a7-ui-screens`, the player in `C:\Users\Aa082\dev\a7-ui-player`; both talk only to
  `window.a7` and get merged into `src/` later.
- `window.a7` = thin TS shim (`src/a7.ts`) over `@tauri-apps/api` `invoke` + `listen`. Contract below.
- **hls.js** in `<video>`; video bytes come through a Tauri custom URI scheme (see videoproto).
- Rust crates: reqwest (rustls, cookies), scraper (HTML), serde/serde_json, base64, tokio,
  keyring (token + gistId in Windows Credential Manager), tauri-plugin-updater + tauri-plugin-process,
  tauri-plugin-single-instance, tauri-plugin-window-state, tauri-plugin-global-shortcut (media keys).
- Bundle: NSIS installer (`bundle.targets = ["nsis"]`), WebView2 download bootstrapper.
  Updater: GitHub Releases `latest.json` of `panuwat-oat/anime-seven-desktop`; Tauri updater keypair with the
  private key OUTSIDE the repo (`C:\Users\Aa082\.tauri-keys\anime-seven.key`), never committed.
- Tests: `cargo test` for pure logic (parsers vs fixtures, embed decode, history merge, png strip, m3u8 rewrite).
- Reference only: an abandoned Electron attempt with TS ports of parsers/history/gist/videoproto lives in
  `C:\Users\Aa082\dev\a7-electron-attempt\src`. Kotlin in the Android repo stays the source of truth.

## Layout

```
src-tauri/src/
  lib.rs / main.rs  setup, plugins, command registration, windows (main 1280x800, min 960x600, native
                    decorations dark theme), mini window (always-on-top, frameless, remembers bounds),
                    fullscreen, media keys → event
  net.rs            reqwest client (UA, Referer per call, cookie jar shared with CF results)
  cf.rs             Cloudflare fallback: hidden WebviewWindow loads the URL, waits until the real page is
                    there, sends document.documentElement.outerHTML back over IPC; copy cf_clearance cookie
                    into the reqwest jar when possible (port of CfWebFetcher.kt)
  parsers.rs        port of data/Parsers.kt
  client.rs         port of data/AnimeSevenClient.kt
  ytcatalog.rs      port of data/YtCatalog.kt (bundled resources/youtube.json + refresh from raw GitHub HEAD)
  fourhd.rs         4hd.me Western series, Thai dub (ids 2_000_000+, slug 4hd-<key>): bundled resources/4hd.json + refresh,
                    show page -> seasons/episodes, episode -> master.m3u8 in 5 calls (packer unpack). Token is bound to
                    net::FOURHD_UA, so videoproto proxies *.plasmacdn.com with that same UA (no PNG strip, no Referer)
  history.rs        port of sync/History.kt (byte-compatible gist JSON; whole numbers printed without .0)
  store.rs          history.json + settings.json in the app data dir
  gist.rs           port of sync/GistSync.kt (30 s throttle, immediate push on end/delete/skip)
  videoproto.rs     custom scheme `a7v` (register_asynchronous_uri_scheme_protocol): proxy to
                    cat.animenani.com with Referer https://nya.animenani.com/, rewrite playlist URLs to the
                    scheme's URL form (on Windows custom schemes are served as http://a7v.localhost/…),
                    strip the fake PNG header off segments (port of player/PngStripDataSource.kt), CORS headers.
                    Also proxies previewVtt + its sprite images.
  commands.rs       #[tauri::command]s backing the contract; events "history", "sync", "update", "mediakey"
src/                frontend (Vite React TS): a7.ts shim, app shell, screens, player
resources/          youtube.json, icons
```

## Site facts (from the Android spike — do not re-derive)

1. Series page `https://www.anime-seven.com/<id>/` → episodes `/play/<playId>/<slug>-<ep>.html`.
2. `GET /playervy/<playId>` with `Referer: https://www.anime-seven.com/playery/<playId>` (no referer = 403)
   → find `https://nya.animenani.com/embed/...`.
3. `GET embed` with `Referer: https://www.anime-seven.com/` → `<script>` has `const s="..."` → reverse
   string → base64url decode → decodeURIComponent → JSON `{manifestUrl, posterUrl, previewVttUrl, status}`.
4. `manifestUrl` = `https://cat.animenani.com/o/<oid>/a` (HLS master) → media playlist → segments
   `/o/<oid>/s/<x>.webp` = MPEG-TS with a fake PNG header in front. Every request to cat.animenani.com
   needs `Referer: https://nya.animenani.com/`. Not behind Cloudflare.
5. Search `/index.php?search=` and `/catalog/...` are behind a Cloudflare challenge → hidden window.
6. YouTube (Thai dub catalog): the embed requires an http(s) Referer (Android used base URL
   `https://local.animeseven`). Synthetic series ids `1_000_000+i`, slug `yt-<key>`, episodes numbered across
   seasons. See YtCatalog.kt + assets/yt_player.html + player/YouTubePlayer.kt (use `loadVideoById`, never
   cue+play; queue calls until the API is ready; ad heuristic: state=playing but time frozen > 1.5 s → hide
   app UI). In Tauri the page origin is `http://tauri.localhost` — verify the embed plays; if not, serve the
   yt wrapper page from a local scheme/localhost origin that sends a proper Referer.

## History / sync (MUST match userscript + Android exactly)

Port `sync/History.kt` and `sync/GistSync.kt` 1:1. Gist file name, description, record fields, tombstones,
`skip {introEnd,outroSkip,t}` merged by `skip.t`, `watched` union, integers printed without `.0`.
Built-in `SERIES_SKIP = { "swallowed-star": [140, 180] }`. Port the Android History/merge unit tests and
`merge.test.js` cases into `cargo test`.

Player logic lives in the frontend (TS): `SkipController` port (resume, skip intro, ED → next, ended → next),
save position every 5 s, >90% = watched, playbackRate remembered, prefetch next episode's video source.

## `window.a7` API (frontend contract)

```ts
home(): Promise<SeriesCard[]>
series(id: number): Promise<SeriesDetail>
search(q: string): Promise<SeriesCard[]>
ytCatalog(): Promise<SeriesCard[]>                     // YouTube dub row on home
hdCatalog(): Promise<SeriesCard[]>                     // 4hd.me row on home ("ซีรีส์ฝรั่ง พากย์ไทย")
video4hd(url: string): Promise<VideoInfo>              // 4hd episode page URL -> a7v:// master playlist (fresh every call)
video(playId: number): Promise<{ src: string; poster?: string; previewVtt?: string }> // src via a7v scheme
history.get(): Promise<Record<string, HistRecord>>
history.progress(slug, patch): Promise<void>           // pos/dur/ep/url/title/seriesUrl/poster
history.markWatched(slug, ep): Promise<void>
history.setSkip(slug, introEnd|null, outroSkip|null): Promise<void>
history.remove(slug): Promise<void>
onHistory(cb): unsubscribe                              // after pull/merge or local change
sync.connect(token): Promise<{found:boolean; seriesCount:number}>
sync.disconnect(); sync.pull(); sync.state(); onSync(cb)  // Off | Idle(lastSyncMs) | Syncing | Error(msg)
settings.get(); settings.set(partial)                    // autoNext, rate, miniOnMinimize, panelOpen
update.check(); update.install(); onUpdate(cb)           // Idle|Checking|UpToDate|Available|Downloading(pct)|Ready(ver)|Failed
win.mini(on:boolean); win.pin(on); win.fullscreen(on?); onMediaKey(cb)  // 'playpause'|'next'|'prev'
appVersion(): string
dl.*                                                    // offline downloads, see below
```

### Offline downloads (`window.a7.dl`, spec: docs/offline-download.md)

Keys are `"<slug>#<ep>"` (same slugs / numbers as history). States: `queued | downloading | paused | done | failed`.
`manual` = chosen by hand (never auto-deleted), otherwise automatic prefetch. YouTube (`yt-*`) cannot be downloaded.

```ts
dl.list(): Promise<Record<key, DlStatus>>       // DlStatus = {state, bytes, percent, manual, updatedMs, playId, url, seriesId,
                                                //   seriesTitle, poster, error, manifestUrl, speed}   (no file list)
dl.onChange(cb)                                 // event "dl": the whole index on every state change, progress ~2/s
dl.enqueue(items: {slug, ep, playId, url, seriesId, seriesTitle, poster}[]): Promise<{queued, refused}>
                                                // refused = manual bytes + estimate > cap, or estimate > free disk ("พื้นที่ไม่พอ")
dl.pause(key) / dl.resume(key) / dl.retry(key)
dl.cancel(key)                                  // unfinished only: stop, forget, delete partial files
dl.remove(key) / dl.removeSeries(slug)          // delete files of finished episodes (remove: any state)
dl.makeAuto(key) / dl.keep(key)                 // manual -> automatic ("ให้ลบเองหลังดูจบ") / automatic -> manual ("เก็บไว้")
dl.usage(): Promise<{total, manual, auto, freeDisk, cap}>
dl.settings(): Promise<{autoPrefetch, capGb, dir}> ; dl.setSettings({autoPrefetch?, capGb?})   // capGb 25 | 50 | 100, default 50
dl.moveDir(newDir) ; dl.onMove(cb)              // moves every file, event "dlmove" {done, total, finished, error?}
dl.openFolder() ; dl.pickDir(): Promise<string|null>   // folder dialog (tauri-plugin-dialog)
dl.offlineSrc(key): Promise<string|null>        // to_proto_url(manifestUrl) when Done
```

Backend: `downloads.rs` (store `<dir>/files/<sha256(storeKey)>` + `index.json`, budget, planner, HLS helpers),
`dl_worker.rs` (downloader, one-at-a-time worker, re-plan timer, `DlManager`), `folder_dialog.rs`. `videoproto::handle_with`
looks every request up in the store first, so downloaded episodes play from disk (offline or online). Settings live in
`downloads-settings.json` (app data dir); the default directory is `<app_local_data_dir>/downloads`.

Errors cross IPC as `{kind: 'NotFound'|'Blocked'|'Network'|'Parse', message}` (Rust returns a serializable
error; the shim rethrows it as an Error with `.kind`).

## Screens (see mockup)

1 Home (sidebar: ดูต่อ / ค้นหา / ตั้งค่า; hero = latest history; "กำลังดู" cards; "พากย์ไทยจาก YouTube" row;
update toast) · 2 Series (poster + resume left, chips for skip times (click → edit dialog), range tabs,
10-column episode grid with seen/current/new/prefetched states) · 3 Player in window (controls auto-hide 3 s,
timeline with OP orange / ED purple segments, hover preview thumbnail from previewVtt sprite, skip-OP toast
with ย้อนกลับ, ✂OP / ✂ED buttons, speed menu, episode side panel) · 4 Fullscreen next-episode countdown (3 s,
เล่นเลย / ดูเครดิต) · 5 Mini player window (frameless, always-on-top, draggable, remembers bounds) ·
6 Shortcuts dialog (`?`) · 7 Settings (update, sync connect form with token field, playback options,
shortcuts). Search screen + connect form + loading/error states follow the Android app's behavior.

Keys: Space play/pause · ←/→ ±10 s · ↑/↓ volume · S +85 s · N next · P prev · B start · F fullscreen ·
M mute · [ ] speed ∓0.25 · O set OP end · E set ED start · I mini window · L episode panel · Ctrl+K search ·
? shortcuts · Esc exit fullscreen / cancel countdown. Media keys global.

Tokens: copy CSS variables from the mockup `:root` (dark only). Fonts Inter + Noto Sans Thai bundled
locally (no CDN at runtime). Icons: lucide-react.

## Rules

- Never commit secrets; the GitHub token lives only in Windows Credential Manager on the user's machine;
  the Tauri updater private key lives outside the repo.
- Do not add Claude / AI attribution anywhere (commits, README, about screen).
- Repo files stay off Google Drive.

## Board

Ticket board: https://claude.ai/artifact/FMcJMYoWgsaRe7T7Qpd72S

## Decisions

- 2026-11-30 switched Electron → Tauri 2 before any commit (user wants light/fast/low RAM). Electron
  attempt kept for reference in `C:\Users\Aa082\dev\a7-electron-attempt`.
- 2026-11-30 backend built (Tauri 2.13, all modules in `src-tauri/src`). Decisions:
  - **Toolchain**: this PC's Rust is `x86_64-pc-windows-gnu` (no MSVC). MinGW (`dlltool`, `gcc`, `windres`) must be on
    PATH. The lib crate is `rlib` only: a `cdylib` crate-type fails to link on gnu ("export ordinal too large").
  - **YouTube**: no wrapper page or loopback server needed. The IFrame API runs directly in the app page
    (origin `http://tauri.localhost`) like the Android WebView version; verified with `loadVideoById` that Dr. STONE
    ep 1 plays (state 1, time advancing, no error 150/152/153). `a7.ytEmbed(id, start)` just returns the plain
    `youtube.com/embed/<id>?enablejsapi=1&origin=...` URL. The fallback in the plan (serve the wrapper from a local
    origin) was not needed.
  - **Cloudflare**: plain GET first; on a challenge (or 403) a hidden WebviewWindow (`cf-<n>`) loads the URL. An
    initialization script polls `document.title` (not "Just a moment") and calls the command `cf_report` with
    `outerHTML` + `navigator.userAgent`; the cf cookies (`cookies_for_url`) go into the reqwest jar and the UA into
    `Net`. If nothing arrives in 10 s the window is shown (interactive challenge), give up after 90 s.
    `cf_report` is the only command reachable from a remote origin: `build.rs` lists every command in the app
    manifest, `capabilities/cf.json` grants `allow-cf-report` to `cf-*` windows for anime-seven.com only, and
    `capabilities/default.json` grants the rest to `main`.
  - **a7v scheme**: on WebView2 it is `http://a7v.localhost/<upstream-host>/<path>?<query>` (first path segment =
    upstream host, only `*.animenani.com` allowed). Playlist lines and `URI="..."` attributes are rewritten into that
    form; segments (`/s/*.webp`) are fetched whole and stripped to the first 6x 0x47 run 188 bytes apart; the
    preview VTT and its sprite images are proxied the same way. CORS `*` on every response, `OPTIONS` answered.
  - **Secrets**: GitHub token and gist id live in Windows Credential Manager (service `anime-seven-desktop`, entries
    `github-token`, `gist-id`) through `keyring`.
  - **Window**: created in `setup` (not in tauri.conf) so `--selftest` can run without one; WebView2 gets
    `--autoplay-policy=no-user-gesture-required` (next episode autoplays). Debug builds also open CDP on port 9222.
  - **Extra IPC beyond the contract**: event `mini` (bool) when the backend toggles mini mode (minimize with
    `miniOnMinimize`), `a7.onMini`; dev-only commands `debug_log`, `debug_autotest`, `debug_exit` for the smoke screen.
  - **Updater**: `update.install()` downloads + installs (NSIS passive mode ends the process itself), emits
    Downloading(pct) -> Ready(version); the shim calls `relaunch()` as a fallback.
  - **Test layout**: fixtures in `src-tauri/tests/fixtures`; the gist history fixture is synthetic (no real watch data).
- 2026-11-30 screens + player merged (`src/App.tsx` etc. from a7-ui-screens, `src/player/` from a7-ui-player; one shared
  types file `src/shared-types.ts`). `src/Root.tsx` keeps the screens mounted (hidden) while `PlayerView` is open so Back
  returns to the same screen; every play request remounts the player. `win.mini` / `win.pin` / `win.fullscreen` return the
  new state. External `http(s)` links open through tauri-plugin-opener (`src/externalLinks.ts`). Window title follows the
  episode while playing. The YouTube iframe is oversized/clipped so its own title/speed overlay never covers our back button.
  The Cloudflare window must use the same `additional_browser_args` as the main window, otherwise WebView2 refuses to create
  it (0x8007139F) and search fails with Blocked. A release exe can be inspected with
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223`.
- 2026-11-30 version numbers are shared with the Android app: same number = same features (except platform-only features: Android offline prefetch + fold/split layouts; desktop mini window + keyboard shortcuts). Desktop jumped 1.0.1 → 1.0.11 after porting per-episode OP/ED (Android 6ccb13c).
