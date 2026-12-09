//! `#[tauri::command]`s backing the `window.a7` contract (src/a7.ts), app state and event helpers.
//! Events: "history" (History), "sync" (SyncState), "update" (UpdateState), "mediakey" ('playpause'|'next'|'prev'),
//! "mini" (bool), "dl" (downloads index without file lists), "dlmove" (download folder move progress).
use crate::client::Client;
use crate::error::{A7Error, Kind, Res};
use crate::events::{EventStore, EventsInfo, EventsSync, GenreEntry, GenreReq, Genres};
use crate::gist::{ConnectResult, GistSync, SyncState};
use crate::history::{self as H, History};
use crate::net::Net;
use crate::parsers::{SeriesCard, SeriesDetail};
use crate::store::{HistoryStore, Secrets, Settings, SettingsStore};
use crate::sync_router::SyncRouter;
use crate::videoproto;
use crate::dl_worker::{DlManager, EnqueueItem, EnqueueResult};
use crate::downloads::{DlStatus, Usage};
use crate::fairy::FairyCatalog;
use crate::firebase::auth::{qr_url, CancelToken, DeviceCode, FirebaseAuth};
use crate::firebase::migration::{MigrateResult, MigrationRunner};
use crate::firebase::{config as fb_config, qr, FbErr};
use crate::firebase::events::FirebaseEvents;
use crate::fourhd::HdCatalog;
use crate::ytcatalog::YtCatalog;
use serde::Serialize;
use serde_json::{Map, Value};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, State};
use tauri_plugin_updater::{Update, UpdaterExt};

pub struct AppState {
    pub net: Arc<Net>,
    pub client: Arc<Client>,
    pub yt: Arc<YtCatalog>,
    pub hd: Arc<HdCatalog>,
    pub fa: Arc<FairyCatalog>,
    pub store: Arc<HistoryStore>,
    pub settings: SettingsStore,
    pub gist: Arc<GistSync>,
    pub router: Arc<SyncRouter>,
    pub fb_auth: Arc<FirebaseAuth>,
    pub secrets: Arc<dyn Secrets>,
    pub fb_migration: Arc<MigrationRunner>,
    /// The device-flow code being waited on, and the switch that stops the wait.
    pub fb_login: Mutex<Option<(DeviceCode, Arc<CancelToken>)>>,
    pub events: Arc<EventStore>,
    pub events_sync: Arc<EventsSync>,
    pub fb_events: Arc<FirebaseEvents>,
    pub genres: Arc<Genres>,
    pub dl: Arc<DlManager>,
    pub update: Mutex<UpdateInner>,
    pub mini: Mutex<MiniState>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind")]
pub enum UpdateState {
    Idle,
    Checking,
    UpToDate,
    Available { version: String },
    Downloading { pct: u32 },
    Ready { version: String },
    Failed { message: String },
}

pub struct UpdateInner {
    pub state: UpdateState,
    pub pending: Option<Update>,
    /// Installer bytes downloaded in the background; install() runs them.
    pub bytes: Option<Vec<u8>>,
    /// Version the last restart-and-update tried to install but the app is still older (see `update_marker_check`).
    pub failed: Option<String>,
}

/// Written right before the installer runs; read (and removed) at the next start.
fn update_marker(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("update-pending.json"))
}

/// At start-up: if the previous run launched the installer for version X but we are not X now,
/// the update did not take. Returns that version so the UI can say so.
pub fn update_marker_check(app: &AppHandle) -> Option<String> {
    let path = update_marker(app)?;
    let raw = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let to = v.get("to")?.as_str()?.to_string();
    let now = app.package_info().version.to_string();
    if to == now {
        None
    } else {
        eprintln!("update to {to} did not take: still {now} (marker {raw})");
        Some(to)
    }
}

#[derive(Default)]
pub struct MiniState {
    pub active: bool,
    prev: Option<Bounds>,
    last_mini: Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>,
}

struct Bounds {
    pos: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    maximized: bool,
    fullscreen: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoInfo {
    pub src: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub poster: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_vtt: Option<String>,
    /// 123-HD only: label of the server in use (`พากย์ไทย` / `ซับไทย`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio: Option<String>,
    /// 123-HD only: labels of every server of the episode (dub first). Empty for other sources.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub audios: Vec<String>,
}

type S<'a> = State<'a, AppState>;

// ---------------------------------------------------------------- library

#[tauri::command]
pub async fn home(st: S<'_>) -> Res<Vec<SeriesCard>> {
    st.client.home().await
}

#[tauri::command]
pub async fn series(st: S<'_>, id: i64) -> Res<SeriesDetail> {
    st.client.series(id).await
}

#[tauri::command]
pub async fn search(st: S<'_>, q: String) -> Res<Vec<SeriesCard>> {
    st.client.search(&q).await
}

#[tauri::command]
pub async fn yt_catalog(st: S<'_>) -> Res<Vec<SeriesCard>> {
    Ok(st.yt.cards())
}

#[tauri::command]
pub async fn hd_catalog(st: S<'_>) -> Res<Vec<SeriesCard>> {
    // the Western row: 4hd + 123-HD
    let mut cards = st.hd.cards();
    cards.extend(st.client.hdr.cards());
    Ok(cards)
}

#[tauri::command]
pub async fn fairy_catalog(st: S<'_>) -> Res<Vec<SeriesCard>> {
    Ok(st.fa.cards())
}

pub async fn video_info(client: &Client, play_id: i64) -> Res<VideoInfo> {
    let v = client.video_source(play_id).await?;
    Ok(VideoInfo {
        src: videoproto::to_proto_url(&v.manifest_url),
        poster: v.poster_url.as_deref().map(videoproto::to_proto_url),
        preview_vtt: v.preview_vtt_url.as_deref().map(videoproto::to_proto_url),
        audio: None,
        audios: vec![],
    })
}

#[tauri::command]
pub async fn video(st: S<'_>, play_id: i64) -> Res<VideoInfo> {
    video_info(&st.client, play_id).await
}

/// 4hd episode (by its 4hd.me page URL) -> a7v:// master playlist; resolved fresh on every call.
#[tauri::command]
pub async fn video_4hd(st: S<'_>, url: String) -> Res<VideoInfo> {
    let m = st.client.fourhd_source(&url).await?;
    Ok(VideoInfo { src: videoproto::to_proto_url(&m.url), poster: None, preview_vtt: None, audio: None, audios: vec![] })
}

/// FairyAnime episode (by its fairyanime.net watch URL) -> a7v:// master playlist; resolved fresh on every call.
#[tauri::command]
pub async fn video_fairy(st: S<'_>, url: String) -> Res<VideoInfo> {
    let m = st.client.fairy_source(&url).await?;
    Ok(VideoInfo { src: videoproto::to_proto_url(&m), poster: None, preview_vtt: None, audio: None, audios: vec![] })
}

/// 123-HD episode (by its 123-hdr.com page URL) -> a7v:// master playlist + the server label + all server labels;
/// resolved fresh on every call. `preferred` = the server label to try first (then the dub, then the rest).
#[tauri::command]
pub async fn video_hdr(st: S<'_>, url: String, preferred: Option<String>) -> Res<VideoInfo> {
    let m = st.client.hdr_source(&url, preferred.as_deref()).await?;
    Ok(VideoInfo { src: videoproto::to_proto_url(&m.url), poster: None, preview_vtt: None, audio: Some(m.audio), audios: m.audios })
}

// ---------------------------------------------------------------- history

#[tauri::command]
pub fn history_get(st: S<'_>) -> History {
    st.store.snapshot()
}

/// pos/dur/ep/url/title/seriesUrl/poster/done/nextUrl; the first `done: true` pushes to the gist soon; later patches are throttled (60 s).
#[tauri::command]
pub fn history_progress(st: S<'_>, slug: String, patch: Map<String, Value>) {
    let patch: Map<String, Value> = patch.into_iter().map(|(k, v)| (k, H::normalize_numbers(&v))).collect();
    // Only the false -> true edge of `done` is "episode end" and pushes right away. The player keeps sending
    // done:true every 5 s once past 90 %; those are plain throttled progress saves.
    // `finished` (whole series marked / unmarked) is a deliberate user action: it goes out right away too.
    let push_now = (patch.get("done").and_then(|d| d.as_bool()).unwrap_or(false) && !st.store.is_done(&slug)) || patch.contains_key("finished");
    st.store.update(&slug, &patch, push_now);
}

#[tauri::command]
pub fn history_mark_watched(st: S<'_>, slug: String, ep: i64) {
    st.store.mark_watched(&slug, ep);
}

#[tauri::command]
pub fn history_set_skip(st: S<'_>, slug: String, intro_end: Option<f64>, outro_skip: Option<f64>) {
    st.store.set_skip(&slug, intro_end, outro_skip);
}

#[tauri::command]
pub fn history_remove(st: S<'_>, slug: String) {
    st.store.delete(&slug);
}

// ---------------------------------------------------------------- sync

#[tauri::command]
pub async fn sync_connect(st: S<'_>, token: String) -> Res<ConnectResult> {
    st.gist.connect(&token).await.map_err(|m| A7Error::network(m))
}

#[tauri::command]
pub fn sync_disconnect(st: S<'_>) {
    st.gist.disconnect();
}

#[tauri::command]
pub async fn sync_pull(st: S<'_>) -> Res<()> {
    st.router.sync_now().await.map_err(|m| A7Error::network(m))
}

#[tauri::command]
pub fn sync_state(st: S<'_>) -> SyncState {
    st.router.state()
}

// ---------------------------------------------------------------- Google sign-in (Firebase sync)

/// Event "fb" and the `fb_info` answer: what the settings row and the connect dialog show.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FbInfo {
    pub signed_in: bool,
    /// Signed in once but the refresh token is dead: only a new sign-in helps.
    pub needs_relogin: bool,
    pub email: Option<String>,
    /// The old GitHub token is still stored: the migration is not finished (or never ran).
    pub has_gist_token: bool,
    /// False = this build cannot do the code sign-in.
    pub has_tv_secret: bool,
    pub migrating: bool,
    /// Debug build pointed at the Firebase emulator (the test sign-in is available).
    pub emulator: bool,
}

fn fb_info_of(st: &AppState) -> FbInfo {
    FbInfo {
        signed_in: st.fb_auth.signed_in(),
        needs_relogin: st.fb_auth.needs_relogin(),
        email: st.fb_auth.email(),
        // A7_NO_SYNC never reads the credential store
        has_gist_token: !crate::gist::sync_disabled_by_env() && st.secrets.token().is_some(),
        has_tv_secret: st.fb_auth.has_tv_secret(),
        migrating: st.fb_migration.running(),
        emulator: fb_config::emulator().is_some(),
    }
}

fn fb_err(e: FbErr) -> A7Error {
    A7Error::network(e.msg)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FbLoginStart {
    pub user_code: String,
    pub verification_url: String,
    pub qr_svg: String,
    pub expires_at_ms: i64,
}

#[derive(Serialize)]
pub struct FbLoginDone {
    pub email: Option<String>,
}

#[tauri::command]
pub fn fb_info(st: S<'_>) -> FbInfo {
    fb_info_of(&st)
}

/// Asks Google for a code to type at google.com/device; a code still being waited on is cancelled.
#[tauri::command]
pub async fn fb_login_start(st: S<'_>) -> Res<FbLoginStart> {
    let code = st.fb_auth.start_device_flow().await.map_err(fb_err)?;
    if let Some((_, old)) = st.fb_login.lock().unwrap().replace((code.clone(), Arc::new(CancelToken::default()))) {
        old.cancel();
    }
    Ok(FbLoginStart {
        qr_svg: qr::svg(&qr_url(&code)).unwrap_or_default(),
        user_code: code.user_code,
        verification_url: code.verification_url,
        expires_at_ms: code.expires_at_ms,
    })
}

/// Waits until the code is approved, signs in to Firebase, switches the router and starts the migration.
#[tauri::command]
pub async fn fb_login_wait(app: AppHandle, st: S<'_>) -> Res<FbLoginDone> {
    let (code, cancel) = st.fb_login.lock().unwrap().clone().ok_or_else(|| A7Error::network("ยังไม่ได้ขอรหัส"))?;
    let google = st.fb_auth.await_device_flow(&code, &cancel).await.map_err(fb_err);
    {
        let mut cur = st.fb_login.lock().unwrap();
        if cur.as_ref().is_some_and(|(c, _)| *c == code) {
            *cur = None;
        }
    }
    st.fb_auth.sign_in_with_google_id_token(&google?).await.map_err(fb_err)?;
    Ok(finish_sign_in(&app, &st))
}

#[tauri::command]
pub fn fb_login_cancel(st: S<'_>) {
    if let Some((_, c)) = st.fb_login.lock().unwrap().take() {
        c.cancel();
    }
}

/// Debug build + Firebase emulator only: signs in with an unsigned fake Google token (the Auth emulator accepts it).
#[tauri::command]
pub async fn fb_login_test(app: AppHandle, st: S<'_>) -> Res<FbLoginDone> {
    if !cfg!(debug_assertions) || fb_config::emulator().is_none() {
        return Err(A7Error::network("ใช้ได้เฉพาะ debug build ที่ตั้ง A7_FIREBASE_EMULATOR"));
    }
    let fake = serde_json::json!({"sub": "emu-user-1", "email": "test@example.com"}).to_string();
    st.fb_auth.sign_in_with_google_id_token(&fake).await.map_err(fb_err)?;
    Ok(finish_sign_in(&app, &st))
}

/// After a sign-in: the router moves to Firebase, the UI hears about it, the old gist data moves over in the background.
fn finish_sign_in(app: &AppHandle, st: &AppState) -> FbLoginDone {
    st.router.on_signed_in_changed();
    let _ = app.emit("fb", fb_info_of(st));
    let a = app.clone();
    tauri::async_runtime::spawn(async move {
        migrate_and_emit(&a).await;
    });
    FbLoginDone { email: st.fb_auth.email() }
}

async fn migrate_and_emit(app: &AppHandle) -> MigrateResult {
    let st = app.state::<AppState>();
    let runner = st.fb_migration.clone();
    let a = app.clone();
    let r = runner
        .run(move || {
            let st = a.state::<AppState>();
            let _ = a.emit("fb", fb_info_of(&st));
        })
        .await;
    // the gist token may be gone now: the router's fallback backend must see it
    st.router.gist().resync_state();
    r
}

/// Moves the old gist data to Firebase (also the "try again" button). Safe to run any number of times.
#[tauri::command]
pub async fn fb_migrate(app: AppHandle) -> Res<MigrateResult> {
    Ok(migrate_and_emit(&app).await)
}

/// Firebase secrets cleared; the router goes back to the gist (if a GitHub token is still there) or Off. Local history stays.
#[tauri::command]
pub fn fb_sign_out(app: AppHandle, st: S<'_>) {
    if let Some((_, c)) = st.fb_login.lock().unwrap().take() {
        c.cancel();
    }
    st.fb_auth.sign_out();
    st.router.firebase().reset();
    st.fb_events.reset();
    st.router.on_signed_in_changed();
    let _ = app.emit("fb", fb_info_of(&st));
}

// ---------------------------------------------------------------- stats log (docs/stats/SPEC.md)

/// Record one event (`{type, ...fields}`; id / t / dev are added here). Dropped while collection is off.
#[tauri::command]
pub fn events_append(st: S<'_>, ev: Value) {
    let ty = ev.get("type").and_then(|t| t.as_str()).unwrap_or("").to_string();
    if st.events.append(&ev).is_some() {
        // config / genre_set go out almost at once, everything else on the timer (Firebase 60 s, gist 5 min)
        let now = matches!(ty.as_str(), "config" | "genre_set");
        if st.router.using_firebase() {
            st.fb_events.schedule_push(now);
        } else {
            st.events_sync.schedule(now);
        }
    }
}

/// Every event after the latest clear, sorted by (t, id).
#[tauri::command]
pub fn events_all(st: S<'_>) -> Vec<Value> {
    st.events.all()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventsInfoOut {
    #[serde(flatten)]
    pub info: EventsInfo,
    /// Events gist id (null = events sync off / not created yet). Shown only in the "ask Claude" text, never written to files.
    pub gist_id: Option<String>,
    pub sync_on: bool,
    /// Events travel through Firebase (signed in with Google); `uid` is the account's id for the "ask Claude" command.
    pub firebase: bool,
    pub uid: Option<String>,
}

#[tauri::command]
pub fn events_info(st: S<'_>) -> EventsInfoOut {
    if st.router.using_firebase() {
        return EventsInfoOut { info: st.events.info(), gist_id: None, sync_on: true, firebase: true, uid: st.fb_auth.uid() };
    }
    EventsInfoOut { info: st.events.info(), gist_id: st.events_sync.gist_id(), sync_on: st.events_sync.enabled(), firebase: false, uid: None }
}

/// "ลบสถิติทั้งหมด": drops every event here, then the gist is cleaned and other devices follow on their next pull.
#[tauri::command]
pub fn events_clear(st: S<'_>) {
    st.events.clear();
    if st.router.using_firebase() {
        st.fb_events.schedule_push(true);
    } else {
        st.events_sync.schedule(true);
    }
}

/// Pull + push now (stats page opens). Errors are returned for logging only.
#[tauri::command]
pub async fn events_sync(st: S<'_>) -> Res<()> {
    if st.router.using_firebase() {
        return st.fb_events.sync().await.map_err(A7Error::network);
    }
    st.events_sync.sync().await.map_err(A7Error::network)
}

#[tauri::command]
pub fn genres_cache(st: S<'_>) -> std::collections::BTreeMap<String, GenreEntry> {
    st.genres.cache()
}

/// Look the given titles up on AniList (cached; only unknown slugs cost a request).
#[tauri::command]
pub async fn genres_fetch(st: S<'_>, items: Vec<GenreReq>) -> Res<std::collections::BTreeMap<String, GenreEntry>> {
    Ok(st.genres.fetch(items).await)
}

/// Save dialog + write a text file (stats CSV / JSON export). Returns the chosen path, null when cancelled.
#[tauri::command]
pub async fn export_save(app: AppHandle, name: String, content: String) -> Res<Option<String>> {
    let ext = std::path::Path::new(&name).extension().and_then(|e| e.to_str()).unwrap_or("txt").to_string();
    let Some(path) = crate::folder_dialog::pick_save(&app, &name, &ext.to_uppercase(), &ext) else {
        return Ok(None);
    };
    std::fs::write(&path, content.as_bytes()).map_err(|e| A7Error::network(e.to_string()))?;
    Ok(Some(path.to_string_lossy().to_string()))
}

// ---------------------------------------------------------------- settings

#[tauri::command]
pub fn settings_get(st: S<'_>) -> Settings {
    st.settings.get()
}

#[tauri::command]
pub fn settings_set(st: S<'_>, partial: Value) -> Settings {
    st.settings.set(&partial)
}

// ---------------------------------------------------------------- offline downloads

#[tauri::command]
pub fn dl_list(st: S<'_>) -> std::collections::BTreeMap<String, DlStatus> {
    st.dl.statuses()
}

#[tauri::command]
pub fn dl_enqueue(st: S<'_>, items: Vec<EnqueueItem>) -> EnqueueResult {
    st.dl.enqueue(items)
}

#[tauri::command]
pub fn dl_pause(st: S<'_>, key: String) {
    st.dl.pause(&key);
}

#[tauri::command]
pub fn dl_resume(st: S<'_>, key: String) {
    st.dl.resume(&key);
}

#[tauri::command]
pub fn dl_cancel(st: S<'_>, key: String) {
    st.dl.cancel(&key);
}

/// Deletes the files of an episode (any state).
#[tauri::command]
pub fn dl_remove(st: S<'_>, key: String) -> bool {
    st.dl.remove(&key)
}

#[tauri::command]
pub fn dl_remove_series(st: S<'_>, slug: String) -> usize {
    st.dl.remove_series(&slug)
}

#[tauri::command]
pub fn dl_make_auto(st: S<'_>, key: String) {
    st.dl.make_auto(&key);
}

#[tauri::command]
pub fn dl_keep(st: S<'_>, key: String) {
    st.dl.keep(&key);
}

#[tauri::command]
pub fn dl_retry(st: S<'_>, key: String) {
    st.dl.retry(&key);
}

#[tauri::command]
pub fn dl_usage(st: S<'_>) -> Usage {
    st.dl.usage()
}

#[tauri::command]
pub fn dl_settings(st: S<'_>) -> Value {
    st.dl.settings()
}

#[tauri::command]
pub fn dl_set_settings(st: S<'_>, partial: Value) -> Value {
    st.dl.set_settings(&partial)
}

#[tauri::command]
pub async fn dl_move_dir(st: S<'_>, new_dir: String) -> Res<()> {
    st.dl.move_dir(new_dir).await.map_err(A7Error::network)
}

#[tauri::command]
pub fn dl_open_folder(app: AppHandle, st: S<'_>) -> Res<()> {
    use tauri_plugin_opener::OpenerExt;
    let dir = st.dl.store.root();
    let _ = std::fs::create_dir_all(&dir);
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| A7Error::network(e.to_string()))
}

/// Folder picker; None when the user cancels.
#[tauri::command]
pub async fn dl_pick_dir(app: AppHandle, st: S<'_>) -> Res<Option<String>> {
    let start = st.dl.store.root();
    Ok(crate::folder_dialog::pick_folder(&app, start).map(|p| p.to_string_lossy().to_string()))
}

/// `a7v://` URL of a finished download (null when the episode is not downloaded).
#[tauri::command]
pub fn dl_offline_src(st: S<'_>, key: String) -> Option<String> {
    st.dl.offline_src(&key)
}

// ---------------------------------------------------------------- update

fn set_update(app: &AppHandle, st: &AppState, s: UpdateState) {
    st.update.lock().unwrap().state = s.clone();
    let _ = app.emit("update", s);
}

#[tauri::command]
pub async fn update_check(app: AppHandle, st: S<'_>) -> Res<()> {
    // Already downloading or downloaded: nothing to do (start-up check, 6 h timer and the button can overlap).
    if matches!(st.update.lock().unwrap().state, UpdateState::Downloading { .. } | UpdateState::Ready { .. }) {
        return Ok(());
    }
    set_update(&app, &st, UpdateState::Checking);
    let upd = match app.updater() {
        Ok(u) => u.check().await.map_err(|e| e.to_string()),
        Err(e) => Err(e.to_string()),
    };
    let u = match upd {
        Ok(Some(u)) => u,
        Ok(None) => {
            set_update(&app, &st, UpdateState::UpToDate);
            return Ok(());
        }
        Err(m) => {
            set_update(&app, &st, UpdateState::Failed { message: m });
            return Ok(());
        }
    };
    let version = u.version.clone();
    st.update.lock().unwrap().pending = Some(u.clone());
    set_update(&app, &st, UpdateState::Available { version: version.clone() });

    // Download quietly in the background; the user only confirms the restart (UI shows Ready).
    set_update(&app, &st, UpdateState::Downloading { pct: 0 });
    let mut got: u64 = 0;
    let mut last_pct = 0u32;
    let app2 = app.clone();
    let res = u
        .download(
            move |chunk, total| {
                got += chunk as u64;
                if let Some(t) = total.filter(|t| *t > 0) {
                    let pct = ((got * 100) / t).min(100) as u32;
                    if pct != last_pct {
                        last_pct = pct;
                        let _ = app2.emit("update", UpdateState::Downloading { pct });
                    }
                }
            },
            || {},
        )
        .await;
    match res {
        Ok(bytes) => {
            st.update.lock().unwrap().bytes = Some(bytes);
            set_update(&app, &st, UpdateState::Ready { version });
        }
        Err(e) => set_update(&app, &st, UpdateState::Failed { message: e.to_string() }),
    }
    Ok(())
}

#[tauri::command]
pub async fn update_install(app: AppHandle, st: S<'_>) -> Res<()> {
    let (u, bytes) = {
        let g = st.update.lock().unwrap();
        (g.pending.clone(), g.bytes.clone())
    };
    let Some(u) = u else {
        return Err(A7Error::new(Kind::NotFound, "no update available"));
    };
    let marker = update_marker(&app);
    if let Some(m) = &marker {
        let body = serde_json::json!({
            "from": app.package_info().version.to_string(),
            "to": u.version,
            "at": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
        });
        let _ = std::fs::write(m, body.to_string());
    }
    let res = match bytes {
        // On Windows this launches the NSIS installer and exits the app; the installer restarts it.
        Some(b) => u.install(b),
        None => u.download_and_install(|_, _| {}, || {}).await,
    };
    if let Err(e) = res {
        if let Some(m) = &marker {
            let _ = std::fs::remove_file(m);
        }
        set_update(&app, &st, UpdateState::Failed { message: e.to_string() });
    }
    Ok(())
}

/// Version a previous restart-and-update failed to install (null when the last update took).
#[tauri::command]
pub fn update_failed(st: S<'_>) -> Option<String> {
    st.update.lock().unwrap().failed.clone()
}

#[tauri::command]
pub fn update_state(st: S<'_>) -> UpdateState {
    st.update.lock().unwrap().state.clone()
}

// ---------------------------------------------------------------- window

#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub async fn win_pin(app: AppHandle, on: bool) -> Res<bool> {
    let w = app.get_webview_window("main").ok_or_else(|| A7Error::network("no window"))?;
    w.set_always_on_top(on).map_err(|e| A7Error::network(e.to_string()))?;
    Ok(on)
}

#[tauri::command]
pub async fn win_fullscreen(app: AppHandle, on: Option<bool>) -> Res<bool> {
    let w = app.get_webview_window("main").ok_or_else(|| A7Error::network("no window"))?;
    let target = match on {
        Some(v) => v,
        None => !w.is_fullscreen().unwrap_or(false),
    };
    w.set_fullscreen(target).map_err(|e| A7Error::network(e.to_string()))?;
    Ok(target)
}

#[tauri::command]
pub async fn win_mini(app: AppHandle, on: bool) -> Res<bool> {
    set_mini(&app, on);
    let active = app.state::<AppState>().mini.lock().unwrap().active;
    Ok(active)
}

const MINI_W: f64 = 440.0;
const MINI_H: f64 = 248.0;

/// Mini player: small, frameless, always on top; the previous bounds come back when it ends.
pub fn set_mini(app: &AppHandle, on: bool) {
    let Some(w) = app.get_webview_window("main") else { return };
    let st = app.state::<AppState>();
    let mut m = st.mini.lock().unwrap();
    if m.active == on {
        return;
    }
    if on {
        let fullscreen = w.is_fullscreen().unwrap_or(false);
        let maximized = w.is_maximized().unwrap_or(false);
        if fullscreen {
            let _ = w.set_fullscreen(false);
        }
        if maximized {
            let _ = w.unmaximize();
        }
        if let (Ok(pos), Ok(size)) = (w.outer_position(), w.inner_size()) {
            m.prev = Some(Bounds { pos, size, maximized, fullscreen });
        }
        let _ = w.set_min_size(Some(LogicalSize::new(320.0, 180.0)));
        let _ = w.set_decorations(false);
        let _ = w.set_always_on_top(true);
        match m.last_mini {
            Some((pos, size)) => {
                let _ = w.set_size(size);
                let _ = w.set_position(pos);
            }
            None => {
                let _ = w.set_size(LogicalSize::new(MINI_W, MINI_H));
                if let Ok(Some(mon)) = w.current_monitor() {
                    let sf = mon.scale_factor();
                    let (mw, mh) = ((MINI_W * sf) as i32, (MINI_H * sf) as i32);
                    let margin = (24.0 * sf) as i32;
                    let p = PhysicalPosition::new(
                        mon.position().x + mon.size().width as i32 - mw - margin,
                        mon.position().y + mon.size().height as i32 - mh - margin * 2,
                    );
                    let _ = w.set_position(p);
                }
            }
        }
    } else {
        if let (Ok(pos), Ok(size)) = (w.outer_position(), w.inner_size()) {
            m.last_mini = Some((pos, size));
        }
        let _ = w.set_always_on_top(false);
        let _ = w.set_decorations(true);
        let _ = w.set_min_size(Some(LogicalSize::new(960.0, 600.0)));
        if let Some(b) = m.prev.take() {
            let _ = w.set_size(b.size);
            let _ = w.set_position(b.pos);
            if b.maximized {
                let _ = w.maximize();
            }
            if b.fullscreen {
                let _ = w.set_fullscreen(true);
            }
        }
    }
    m.active = on;
    drop(m);
    let _ = app.emit("mini", on);
}

// ---------------------------------------------------------------- Cloudflare window report

#[tauri::command]
pub fn cf_report(id: String, html: String, ua: String) {
    crate::cf::report(&id, html, ua);
}

// ---------------------------------------------------------------- dev smoke helpers

/// Appends a line to `%TEMP%\a7-smoke.log` (dev smoke screen only).
#[tauri::command]
pub fn debug_log(msg: String) {
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(std::env::temp_dir().join("a7-smoke.log")) {
        let _ = writeln!(f, "{msg}");
    }
}

/// `A7_AUTOTEST=1` makes the smoke screen drive itself (hls + YouTube) and exit.
#[tauri::command]
pub fn debug_autotest() -> bool {
    std::env::var("A7_AUTOTEST").map(|v| v == "1").unwrap_or(false)
}

#[tauri::command]
pub fn debug_exit(app: AppHandle) {
    app.exit(0);
}
