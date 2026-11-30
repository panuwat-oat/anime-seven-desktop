# Offline download (desktop) — parity with Android 1.0.20

Approved mockup: `G:\My Drive\Work\[Personal] anime-seven-helper\mockup\v7-desktop-download.html`
(4 screens — follow its layout and Thai copy exactly). Android reference implementation (same rules,
port the logic, not the UI): `C:\Users\Aa082\dev\anime-seven-app\docs\manual-download.md` and
`app/src/main/java/local/animeseven/download/{PrefetchPlanner,DownloadBudget,ManualQueue,Downloads,EpisodeDownloader}.kt`,
`ui/series/DownloadSelection.kt`.

The desktop app has NO download/prefetch today (only `src/lib/prefetch.ts`, which just pre-resolves
links). This adds both manual downloads and automatic prefetch.

## Rules (same as Android)

- Episode key `"<slug>#<ep>"` — same slugs/ep numbers as history (shared gist).
- Manual episodes stay until the user deletes them; never removed by cap eviction or watched-cleanup.
- Auto prefetch (default ON): recent series (history `updated` within 14 days, not deleted, not YouTube),
  current ep if not done + next 3, skip watched, max 8 total; re-plan on start, every 6 h, and 30 s after
  the set of (slug, ep, done, watched-count) changes. Watched auto episodes older than the 2 most recent
  watched of the series are deleted. Auto episodes are also deleted oldest-first when the total exceeds the cap.
- Cap: settings, 25 / 50 / 100 GB, default 50. Manual enqueue refused ("พื้นที่ไม่พอ") when manual bytes
  (done real size + unfinished at estimate) + estimate > cap, or estimate > free disk.
- Estimate per episode: average real size of Done episodes of that slug, else 800 MB for `4hd-*`, else 350 MB.
- YouTube (`yt-*`) cannot be downloaded: no chip, no download items in the context menu.
- No mobile-data question on desktop.

## Storage (Rust, new module `src-tauri/src/downloads.rs` + submodules as needed)

- Root dir: setting `downloadDir`, default `<app_local_data_dir>/downloads` (shows as
  `AppData\Local\Anime Seven\downloads`). Files: `files/<sha256(storeKey)>` + `index.json`.
- `storeKey(url)`: for plasmacdn hosts (`videoproto::is_plasma_host`) = `host + path` (token query dropped —
  path is stable, token changes every resolve); for every other host = full URL.
- Stored content: raw playlists (master + chosen media playlists, NOT rewritten), segments already
  processed (anime-seven segments PNG-stripped with `videoproto::strip_png_header`; plasma/fairy as-is).
- `index.json`: `{ "<slug>#<ep>": { state: queued|downloading|paused|done|failed, bytes, percent, manual,
  updatedMs, playId, url, seriesId, seriesTitle, poster, error, manifestUrl, files: [storeKey...] } }`.
  `manifestUrl` = the original upstream master/manifest URL used for the download (for offline play).
  On load, `downloading` → `queued`. Write atomically (tmp + rename).
- What to download: resolve the source exactly like the `video`, `video_4hd`, `video_fairy` commands
  (upstream URL, before `to_proto_url`). Fetch the manifest; if master: store it, pick the highest
  BANDWIDTH variant + every `#EXT-X-MEDIA TYPE=AUDIO` URI (4hd Thai + English); else it is the media
  playlist. Store each media playlist, then every segment (+ `#EXT-X-MAP` URIs). Use the same request
  headers as `videoproto::handle` (factor the header logic into a shared fn; don't duplicate it).
  3 segments in parallel per episode, one episode at a time, retries x2 per segment. Progress = segments
  done / total, bytes = sum written.
- Proxy (`videoproto::handle`): BEFORE any network request, look up `storeKey(target)` in the store;
  if present serve from disk with the same content-type / rewrite logic (playlists → `rewrite_m3u8`
  with base = target; segments → `video/mp2t`, already stripped, never strip twice). This makes both
  offline play and online play of downloaded episodes come from disk.
- Worker: one background tokio task owned by AppState; queue order = manual queued (oldest first),
  then auto plan. Pause/cancel stop the running episode promptly (cancellation token). Cancel/delete
  removes the episode's files that no other episode references, then the index entry. Survives app
  restart (re-reads index).
- Auto plan needs episode lists: reuse the existing series fetch (anime-seven by history `seriesUrl`,
  4hd via fourhd module, FairyAnime via bundled catalog) — see how `series` command / catalog modules do it.
  Must respect `A7_NO_SYNC`-style test runs: no extra behaviour needed, but never write to the gist.
- Emit Tauri event `dl` with the whole index (without `files`) on every state change, progress
  throttled to ~2 per second.

## Commands (add to `window.a7` in `src/a7.ts` + types in `src/shared-types.ts`, document in docs/PLAN.md)

`dl.list() -> Record<key, DlStatus>`, `dl.onChange(cb)`, `dl.enqueue(items: {slug, ep, playId, url,
seriesId, seriesTitle, poster}[])`, `dl.pause(key)`, `dl.resume(key)`, `dl.cancel(key)`, `dl.remove(key)`
(delete files), `dl.removeSeries(slug)`, `dl.makeAuto(key)`, `dl.keep(key)` (auto → manual),
`dl.retry(key)`, `dl.usage() -> {total, manual, auto, freeDisk, cap}`, `dl.settings()/setSettings
({autoPrefetch, capGb, dir})`, `dl.moveDir(newDir)` (move files, progress via event), `dl.openFolder()`,
`dl.pickDir()` (folder dialog — tauri-plugin-dialog if not present, add it), `dl.offlineSrc(key) -> string|null`
(= `to_proto_url(manifestUrl)` when Done).

## UI (React, existing components/styles; match the mockup)

- Sidebar (`components/Sidebar.tsx`): new item "ที่โหลดไว้" (download icon) between ค้นหา and ตั้งค่า,
  shows `NN%` of the running download; sync foot shows "ออฟไลน์" when `!navigator.onLine`.
- New screen `screens/Downloads.tsx`: storage card (total / cap, free disk, "เปิดโฟลเดอร์", bar + legend
  manual green / auto grey), "กำลังโหลด · N" rows (poster, "เรื่อง · ตอน N", "x / y MB · p% · speed",
  progress, pause/resume, ✕), "เก็บไว้" grouped by series (poster, title, "N ตอน · X GB · เลือกเอง k",
  trash → confirm Dialog, click → series), settings (auto prefetch switch, folder + "เปลี่ยน…", cap 25/50/100).
- Series screen (`screens/Series.tsx`): chip "เลือกตอนโหลด"; line "โหลดไว้ N ตอน · X GB"; badges
  top-left of each episode cell (auto done grey check, manual done green bookmark, downloading ring %,
  queued clock, paused pause, failed red); right-click context menu per state (see mockup caption: play,
  โหลดตอนนี้ (enqueue immediately), เลือกหลายตอน…, เก็บไว้ (auto→manual), ให้ลบเองหลังดูจบ,
  ดูในหน้าที่โหลดไว้, หยุดชั่วคราว/โหลดต่อ, ยกเลิก, ลองใหม่ (+reason), ลบไฟล์ตอนนี้ (Del));
  delete toast with "เลิกทำ" 5 s (real delete after). Select mode: click toggles, Shift+click range,
  Ctrl+A page, Esc exits, quick chips 5 ตอนถัดไป / ที่ยังไม่ดูทั้งหมด / ทั้งหน้า / ล้าง, done/queued/
  downloading/paused cells disabled, failed selectable; floating bottom bar ("เลือกแล้ว N ตอน · ประมาณ X GB",
  free disk + usage, mini bar, ยกเลิก (Esc), "โหลด N ตอน" / "พื้นที่ไม่พอ").
- Offline (`navigator.onLine` false + `online/offline` events): banner "ไม่มีเน็ต · เล่นได้เฉพาะตอนที่โหลดไว้",
  filter chip "เฉพาะที่โหลดไว้" auto-on (toggleable), clicking a not-downloaded episode → toast
  "ตอน N ยังไม่ได้โหลด" / "ต้องต่อเน็ตก่อนถึงจะดูตอนนี้ได้" instead of opening the player.
- Player controller (`player/controller.ts`): when offline and the episode is Done → use
  `dl.offlineSrc(key)` instead of resolving; when online resolve fails and it is Done → fall back to it.
  The episode panel in the player shows the same small badges if cheap to add.

## Tests

Rust: storeKey (plasma drops query), index round-trip + old/absent file, planner (port Kotlin tests),
estimate/fits, proxy serves stored playlist/segment without network, file refcount on delete.
TS (vitest): selection helpers (range select, next 5, unwatched, disabled), badge/state mapping.
