//! Offline download engine: the HLS downloader, the one-at-a-time worker, auto prefetch planning and the
//! `DlManager` the commands talk to. Spec: docs/offline-download.md. Storage + pure rules: downloads.rs.
use crate::client::Client;
use crate::downloads::*;
use crate::error::Kind;
use crate::net::Net;
use crate::store::{atomic_write, now_ms, HistoryStore};
use crate::videoproto::{is_allowed_host, is_png_segment, strip_png_header, upstream_request};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Notify;
use url::Url;

/// Segments fetched at the same time inside one episode.
const PARALLEL: usize = 3;
const RETRIES: usize = 2;
const MIN_FREE_BYTES: u64 = 300 * MB;
const REPLAN_DEBOUNCE: Duration = Duration::from_secs(30);
const REPLAN_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

// ---------------------------------------------------------------- errors / cancel

#[derive(Debug, Clone, PartialEq)]
pub enum FetchErr {
    /// 404 / 410 / "no such episode": the source file is gone.
    Gone,
    Net(String),
    /// Any other user-facing Thai reason.
    Msg(String),
    Cancelled,
}

impl FetchErr {
    pub fn reason(&self) -> String {
        match self {
            FetchErr::Gone => GONE.to_string(),
            FetchErr::Net(_) => NET_LOST.to_string(),
            FetchErr::Msg(m) => m.clone(),
            FetchErr::Cancelled => String::new(),
        }
    }
}

fn from_a7(e: crate::error::A7Error) -> FetchErr {
    match e.kind {
        Kind::NotFound => FetchErr::Gone,
        Kind::Network | Kind::Blocked => FetchErr::Net(e.message),
        Kind::Parse => FetchErr::Msg(FAILED.to_string()),
    }
}

/// Stops the running episode promptly (every await of the downloader races it).
pub struct Cancel {
    flag: AtomicBool,
    notify: Notify,
}

impl Cancel {
    pub fn new() -> Cancel {
        Cancel { flag: AtomicBool::new(false), notify: Notify::new() }
    }
    pub fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }
    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }
    pub async fn cancelled(&self) {
        loop {
            if self.is_cancelled() {
                return;
            }
            // the sleep covers a notify that lands between the check and the wait
            tokio::select! {
                _ = self.notify.notified() => {}
                _ = tokio::time::sleep(Duration::from_millis(250)) => {}
            }
        }
    }
}

// ---------------------------------------------------------------- the downloader

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Progress {
    pub done: usize,
    pub total: usize,
    pub bytes: u64,
}

/// GET with the proxy's headers; retried twice (not on 404 / 410).
pub async fn fetch_upstream(net: &Net, u: &Url) -> Result<Vec<u8>, FetchErr> {
    let mut last = String::new();
    for attempt in 0..=RETRIES {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(400 * attempt as u64)).await;
        }
        match upstream_request(net, u).send().await {
            Ok(r) => {
                let s = r.status();
                if s.as_u16() == 404 || s.as_u16() == 410 {
                    return Err(FetchErr::Gone);
                }
                if !s.is_success() {
                    last = format!("HTTP {s}");
                    continue;
                }
                match r.bytes().await {
                    // 123-HD's malformed master is cleaned here so the stored copy is already well-formed
                    Ok(b) => return Ok(crate::hdr::clean_upstream(u, b.to_vec())),
                    Err(e) => last = e.to_string(),
                }
            }
            Err(e) => last = e.to_string(),
        }
    }
    Err(FetchErr::Net(last))
}

fn check_url(s: &str) -> Result<Url, FetchErr> {
    let u = Url::parse(s).map_err(|_| FetchErr::Msg(FAILED.to_string()))?;
    if u.scheme() != "https" || !u.host_str().map(is_allowed_host).unwrap_or(false) {
        return Err(FetchErr::Msg(FAILED.to_string()));
    }
    Ok(u)
}

async fn get<F, Fut>(fetch: &F, cancel: &Cancel, u: &Url) -> Result<Vec<u8>, FetchErr>
where
    F: Fn(Url) -> Fut + Sync,
    Fut: Future<Output = Result<Vec<u8>, FetchErr>> + Send,
{
    if cancel.is_cancelled() {
        return Err(FetchErr::Cancelled);
    }
    tokio::select! {
        r = fetch(u.clone()) => r,
        _ = cancel.cancelled() => Err(FetchErr::Cancelled),
    }
}

/// Writes `data` and records it for `key`; the entry being gone (cancelled / deleted) removes the file again.
fn put(store: &DlStore, key: &str, url: &str, data: &[u8]) -> Result<(), FetchErr> {
    let sk = store_key(url);
    store.write_file(&sk, data).map_err(|e| FetchErr::Msg(format!("เขียนไฟล์ไม่ได้ ({e})")))?;
    if !store.add_file(key, &sk) {
        store.remove_file(&sk);
        return Err(FetchErr::Cancelled);
    }
    Ok(())
}

async fn playlist<F, Fut>(store: &DlStore, key: &str, fetch: &F, cancel: &Cancel, u: &Url) -> Result<(String, usize), FetchErr>
where
    F: Fn(Url) -> Fut + Sync,
    Fut: Future<Output = Result<Vec<u8>, FetchErr>> + Send,
{
    let raw = get(fetch, cancel, u).await?;
    if !raw.starts_with(b"#EXTM3U") {
        return Err(FetchErr::Net("not a playlist".into()));
    }
    put(store, key, u.as_str(), &raw)?; // raw, NOT rewritten
    let text = String::from_utf8_lossy(&raw).into_owned();
    // 123-HD segment hosts rotate: a 24playerhd playlist names them, they must pass `check_url` before the segments do
    crate::hdr::learn_hosts(u.as_str(), &text);
    Ok((text, raw.len()))
}

async fn one_segment<F, Fut>(store: &DlStore, key: &str, fetch: &F, cancel: &Cancel, u: &Url) -> Result<u64, FetchErr>
where
    F: Fn(Url) -> Fut + Sync,
    Fut: Future<Output = Result<Vec<u8>, FetchErr>> + Send,
{
    let sk = store_key(u.as_str());
    if let Some(len) = store.file_len(&sk) {
        // a previous run got this one already (files are written atomically): resume
        if !store.add_file(key, &sk) {
            return Err(FetchErr::Cancelled);
        }
        return Ok(len);
    }
    let mut data = get(fetch, cancel, u).await?;
    if is_png_segment(u) {
        data = strip_png_header(data).map_err(FetchErr::Net)?;
    }
    put(store, key, u.as_str(), &data)?;
    Ok(data.len() as u64)
}

/// Downloads one episode into `store` under `key`: the manifest (master or media), the chosen media playlists
/// (best variant + every audio rendition) and all their segments. Returns the bytes written.
/// `fetch` is the HTTP layer (the real one is [`fetch_upstream`]; tests pass a fake).
pub async fn run_download<F, Fut>(
    store: &DlStore,
    key: &str,
    manifest: &str,
    fetch: F,
    cancel: &Cancel,
    on_progress: &(dyn Fn(Progress) + Sync),
) -> Result<u64, FetchErr>
where
    F: Fn(Url) -> Fut + Sync,
    Fut: Future<Output = Result<Vec<u8>, FetchErr>> + Send,
{
    let manifest_url = check_url(manifest)?;
    let (text, len) = playlist(store, key, &fetch, cancel, &manifest_url).await?;
    let mut bytes = len as u64;
    let mut medias: Vec<(Url, String)> = vec![];
    if is_master(&text) {
        let best = best_variant(&text, manifest).ok_or_else(|| FetchErr::Net("no variant".into()))?;
        let mut list = vec![best];
        for a in audio_playlists(&text, manifest) {
            if !list.contains(&a) {
                list.push(a);
            }
        }
        for m in list {
            let mu = check_url(&m)?;
            let (t, l) = playlist(store, key, &fetch, cancel, &mu).await?;
            bytes += l as u64;
            medias.push((mu, t));
        }
    } else {
        medias.push((manifest_url.clone(), text));
    }

    let mut urls: Vec<Url> = vec![];
    for (mu, t) in &medias {
        for s in segment_urls(t, mu.as_str()) {
            let su = check_url(&s)?;
            if !urls.contains(&su) {
                urls.push(su);
            }
        }
    }
    let total = urls.len();
    let written = AtomicU64::new(bytes);
    let next = AtomicUsize::new(0);
    let done = AtomicUsize::new(0);
    let stop = AtomicBool::new(false);
    on_progress(Progress { done: 0, total, bytes });

    // plain references (Copy) so each worker future owns what it needs and the closure can be called three times
    let (fetch_r, urls_r, written_r, next_r, done_r, stop_r) = (&fetch, &urls, &written, &next, &done, &stop);
    let worker = move || async move {
        loop {
            if stop_r.load(Ordering::SeqCst) || cancel.is_cancelled() {
                return Err(FetchErr::Cancelled);
            }
            let i = next_r.fetch_add(1, Ordering::SeqCst);
            if i >= total {
                return Ok(());
            }
            match one_segment(store, key, fetch_r, cancel, &urls_r[i]).await {
                Ok(n) => {
                    let b = written_r.fetch_add(n, Ordering::SeqCst) + n;
                    let d = done_r.fetch_add(1, Ordering::SeqCst) + 1;
                    on_progress(Progress { done: d, total, bytes: b });
                }
                Err(e) => {
                    stop_r.store(true, Ordering::SeqCst);
                    return Err(e);
                }
            }
        }
    };
    let results = tokio::join!(worker(), worker(), worker());
    let all = [results.0, results.1, results.2];
    debug_assert_eq!(all.len(), PARALLEL);
    if let Some(e) = all.iter().filter_map(|r| r.as_ref().err()).find(|e| **e != FetchErr::Cancelled) {
        return Err(e.clone());
    }
    if all.iter().any(|r| r.is_err()) {
        return Err(FetchErr::Cancelled);
    }
    Ok(written.load(Ordering::SeqCst))
}

// ---------------------------------------------------------------- manager

pub type Emit = Arc<dyn Fn(&str, Value) + Send + Sync>;

#[derive(Default)]
struct SpeedMeter {
    key: String,
    last_t: Option<Instant>,
    last_bytes: u64,
    speed: u64,
}

struct ReplanState {
    last_sig: String,
    due: Option<Instant>,
    last_full: Instant,
}

/// Result of `dl.enqueue`.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueResult {
    pub queued: usize,
    /// The batch does not fit (cap or free disk): nothing was queued ("พื้นที่ไม่พอ").
    pub refused: bool,
}

#[derive(serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueItem {
    pub slug: String,
    pub ep: i64,
    #[serde(default)]
    pub play_id: i64,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub series_id: i64,
    #[serde(default)]
    pub series_title: String,
    #[serde(default)]
    pub poster: String,
}

pub struct DlManager {
    pub store: Arc<DlStore>,
    settings: Mutex<DlSettings>,
    settings_file: PathBuf,
    default_dir: PathBuf,
    net: Arc<Net>,
    client: Arc<Client>,
    hist: Arc<HistoryStore>,
    emit: Emit,
    wake: Notify,
    run: Mutex<Option<(String, Arc<Cancel>)>>,
    speed: Mutex<SpeedMeter>,
    moving: AtomicBool,
    replan: Mutex<ReplanState>,
    last_emit: Mutex<Option<Instant>>,
    last_save: Mutex<Instant>,
}

fn anime_seven_id(series_url: &str) -> Option<i64> {
    let i = series_url.find("anime-seven.com/")? + "anime-seven.com/".len();
    let digits: String = series_url[i..].chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

impl DlManager {
    pub fn new(
        default_dir: PathBuf,
        settings_file: PathBuf,
        net: Arc<Net>,
        client: Arc<Client>,
        hist: Arc<HistoryStore>,
        emit: Emit,
    ) -> Arc<DlManager> {
        let settings = DlSettings::load(&settings_file);
        let dir = if settings.dir.trim().is_empty() { default_dir.clone() } else { PathBuf::from(&settings.dir) };
        let _ = std::fs::create_dir_all(&dir);
        let store = Arc::new(DlStore::open(dir));
        Arc::new(DlManager {
            store,
            settings: Mutex::new(settings),
            settings_file,
            default_dir,
            net,
            client,
            hist,
            emit,
            wake: Notify::new(),
            run: Mutex::new(None),
            speed: Mutex::new(SpeedMeter::default()),
            moving: AtomicBool::new(false),
            replan: Mutex::new(ReplanState { last_sig: String::new(), due: Some(Instant::now() + Duration::from_secs(5)), last_full: Instant::now() }),
            last_emit: Mutex::new(None),
            last_save: Mutex::new(Instant::now()),
        })
    }

    /// Spawns the worker and the re-plan timer. They live as long as the app.
    pub fn start(self: &Arc<Self>) {
        let me = self.clone();
        tauri::async_runtime::spawn(async move { me.worker_loop().await });
        let me = self.clone();
        tauri::async_runtime::spawn(async move { me.replan_loop().await });
    }

    // ---------------------------------------------------------- reads

    pub fn statuses(&self) -> BTreeMap<String, DlStatus> {
        let speed = self.speed.lock().unwrap();
        self.store
            .snapshot()
            .into_iter()
            .map(|(k, e)| {
                let sp = if speed.key == k && e.state == DlState::Downloading { speed.speed } else { 0 };
                (k, e.status(sp))
            })
            .collect()
    }

    pub fn settings(&self) -> Value {
        let s = self.settings.lock().unwrap().clone();
        json!({ "autoPrefetch": s.auto_prefetch, "capGb": s.cap_gb, "dir": self.store.root().to_string_lossy() })
    }

    pub fn default_dir(&self) -> PathBuf {
        self.default_dir.clone()
    }

    pub fn cap_bytes(&self) -> u64 {
        self.settings.lock().unwrap().cap_bytes()
    }

    pub fn usage(&self) -> Usage {
        usage(&self.store.snapshot(), free_disk(&self.store.root()), self.cap_bytes())
    }

    /// `to_proto_url(manifestUrl)` when the episode is Done.
    pub fn offline_src(&self, key: &str) -> Option<String> {
        let e = self.store.get(key)?;
        (e.state == DlState::Done && !e.manifest_url.is_empty()).then(|| crate::videoproto::to_proto_url(&e.manifest_url))
    }

    fn emit_all(&self) {
        let v = serde_json::to_value(self.statuses()).unwrap_or(Value::Null);
        (self.emit)("dl", v);
    }

    /// Persist + tell the UI (state changes).
    fn changed(&self) {
        self.store.save();
        self.emit_all();
    }

    // ---------------------------------------------------------- commands

    /// Queues manual downloads. Refused as a whole when manual bytes + the estimate would pass the cap or the free disk.
    pub fn enqueue(&self, items: Vec<EnqueueItem>) -> EnqueueResult {
        let idx = self.store.snapshot();
        let mut add: u64 = 0;
        let mut fresh: Vec<&EnqueueItem> = vec![];
        for it in &items {
            let k = key(&it.slug, it.ep);
            match idx.get(&k) {
                Some(e) if e.state == DlState::Done => {}
                Some(e) if e.manual && e.state != DlState::Failed => {}
                _ => {
                    add += per_ep(&it.slug, &idx);
                    fresh.push(it);
                }
            }
        }
        if fresh.is_empty() {
            return EnqueueResult { queued: 0, refused: false };
        }
        let free = free_disk(&self.store.root());
        if !fits(manual_bytes(&idx), add, self.cap_bytes(), free) {
            return EnqueueResult { queued: 0, refused: true };
        }
        let now = now_ms();
        let mut fresh_sorted = fresh.clone();
        fresh_sorted.sort_by_key(|i| (i.slug.clone(), i.ep));
        for (i, it) in fresh_sorted.iter().enumerate() {
            let k = key(&it.slug, it.ep);
            let stamp = now + i as i64;
            let existed = self.store.update(&k, |e| {
                e.manual = true;
                if matches!(e.state, DlState::Failed | DlState::Paused) {
                    e.state = DlState::Queued;
                }
                e.error.clear();
                e.updated_ms = stamp;
            });
            if existed.is_none() {
                self.store.insert(
                    &k,
                    DlEntry {
                        state: DlState::Queued,
                        manual: true,
                        updated_ms: stamp,
                        play_id: it.play_id,
                        url: it.url.clone(),
                        series_id: it.series_id,
                        series_title: it.series_title.clone(),
                        poster: it.poster.clone(),
                        ..Default::default()
                    },
                );
            }
        }
        self.changed();
        self.wake.notify_one();
        EnqueueResult { queued: fresh_sorted.len(), refused: false }
    }

    fn stop_if_running(&self, key: &str) {
        if let Some((k, c)) = self.run.lock().unwrap().as_ref() {
            if k == key {
                c.cancel();
            }
        }
    }

    pub fn pause(&self, key: &str) {
        let did = self.store.update(key, |e| {
            if matches!(e.state, DlState::Queued | DlState::Downloading) {
                e.state = DlState::Paused;
                true
            } else {
                false
            }
        });
        if did == Some(true) {
            self.stop_if_running(key);
            self.changed();
        }
    }

    pub fn resume(&self, key: &str) {
        let did = self.store.update(key, |e| {
            if e.state == DlState::Paused {
                e.state = DlState::Queued;
                e.updated_ms = now_ms();
                true
            } else {
                false
            }
        });
        if did == Some(true) {
            self.changed();
            self.wake.notify_one();
        }
    }

    pub fn retry(&self, key: &str) {
        let did = self.store.update(key, |e| {
            if e.state == DlState::Failed {
                e.state = DlState::Queued;
                e.error.clear();
                e.updated_ms = now_ms();
                true
            } else {
                false
            }
        });
        if did == Some(true) {
            self.changed();
            self.wake.notify_one();
        }
    }

    /// Stops and forgets a queued / running / paused / failed download (and its partial files). Finished ones stay.
    pub fn cancel(&self, key: &str) {
        match self.store.get(key) {
            Some(e) if e.state != DlState::Done => {
                self.remove(key);
            }
            _ => {}
        }
    }

    /// Deletes an episode's files and its index entry, whatever its state.
    pub fn remove(&self, key: &str) -> bool {
        self.stop_if_running(key);
        let had = self.store.remove(key).is_some();
        if had {
            self.changed();
        }
        had
    }

    /// Deletes every finished episode of a series (manual and automatic).
    pub fn remove_series(&self, slug: &str) -> usize {
        let keys: Vec<String> = self
            .store
            .snapshot()
            .into_iter()
            .filter(|(k, e)| e.state == DlState::Done && parse_key(k).is_some_and(|(s, _)| s == slug))
            .map(|(k, _)| k)
            .collect();
        for k in &keys {
            self.store.remove(k);
        }
        if !keys.is_empty() {
            self.changed();
        }
        keys.len()
    }

    /// manual -> automatic ("ให้ลบเองหลังดูจบ").
    pub fn make_auto(&self, key: &str) {
        if self.store.update(key, |e| e.manual = false).is_some() {
            self.changed();
        }
    }

    /// automatic -> manual ("เก็บไว้").
    pub fn keep(&self, key: &str) {
        if self.store.update(key, |e| e.manual = true).is_some() {
            self.changed();
        }
    }

    /// `autoPrefetch` and `capGb` only; the directory changes through [`DlManager::move_dir`].
    pub fn set_settings(&self, partial: &Value) -> Value {
        {
            let mut s = self.settings.lock().unwrap();
            let before = s.auto_prefetch;
            if let Some(b) = partial.get("autoPrefetch").and_then(|v| v.as_bool()) {
                s.auto_prefetch = b;
            }
            if let Some(g) = partial.get("capGb").and_then(|v| v.as_u64()).filter(|g| [25, 50, 100].contains(g)) {
                s.cap_gb = g;
            }
            s.save(&self.settings_file);
            if s.auto_prefetch != before {
                self.replan.lock().unwrap().due = Some(Instant::now());
            }
        }
        self.enforce_cap();
        self.changed();
        self.settings()
    }

    // ---------------------------------------------------------- worker

    fn next_queued(&self) -> Option<String> {
        let idx = self.store.snapshot();
        let pick = |manual: bool| {
            idx.iter().filter(|(_, e)| e.state == DlState::Queued && e.manual == manual).min_by_key(|(_, e)| e.updated_ms).map(|(k, _)| k.clone())
        };
        pick(true).or_else(|| pick(false))
    }

    async fn worker_loop(self: Arc<Self>) {
        loop {
            if self.moving.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(500)).await;
                continue;
            }
            match self.next_queued() {
                Some(k) => self.run_one(k).await,
                None => {
                    tokio::select! {
                        _ = self.wake.notified() => {}
                        _ = tokio::time::sleep(Duration::from_secs(60)) => {}
                    }
                }
            }
        }
    }

    async fn run_one(self: &Arc<Self>, key: String) {
        let cancel = Arc::new(Cancel::new());
        let started = self.store.update(&key, |e| {
            e.state = DlState::Downloading;
            e.error.clear();
            e.bytes = 0;
            e.percent = 0.0;
        });
        if started.is_none() {
            return;
        }
        *self.run.lock().unwrap() = Some((key.clone(), cancel.clone()));
        *self.speed.lock().unwrap() = SpeedMeter { key: key.clone(), ..Default::default() };
        self.changed();

        let res = self.download_episode(&key, &cancel).await;

        *self.run.lock().unwrap() = None;
        *self.speed.lock().unwrap() = SpeedMeter::default();
        match res {
            Ok(bytes) => {
                self.store.update(&key, |e| {
                    e.state = DlState::Done;
                    e.bytes = bytes;
                    e.percent = 100.0;
                    e.updated_ms = now_ms();
                    e.error.clear();
                });
            }
            // paused / cancelled / deleted: the entry already says so. Stopped for any other reason (moving): requeue.
            Err(FetchErr::Cancelled) => {
                self.store.update(&key, |e| {
                    if e.state == DlState::Downloading {
                        e.state = DlState::Queued;
                    }
                });
            }
            Err(err) => {
                let why = err.reason();
                self.store.update(&key, |e| {
                    if e.state == DlState::Downloading {
                        e.state = DlState::Failed;
                        e.error = why;
                    }
                });
            }
        }
        self.enforce_cap();
        self.changed();
    }

    async fn download_episode(self: &Arc<Self>, key: &str, cancel: &Arc<Cancel>) -> Result<u64, FetchErr> {
        let entry = self.store.get(key).ok_or(FetchErr::Cancelled)?;
        let (slug, _ep) = parse_key(key).ok_or(FetchErr::Cancelled)?;
        if free_disk(&self.store.root()) < MIN_FREE_BYTES {
            return Err(FetchErr::Msg("พื้นที่ดิสก์ไม่พอ".into()));
        }
        let manifest = tokio::select! {
            r = self.resolve(&slug, &entry) => r?,
            _ = cancel.cancelled() => return Err(FetchErr::Cancelled),
        };
        self.store.update(key, |e| e.manifest_url = manifest.clone());
        let net = self.net.clone();
        let fetch = move |u: Url| {
            let net = net.clone();
            async move { fetch_upstream(&net, &u).await }
        };
        let me = self.clone();
        let k = key.to_string();
        run_download(&self.store, key, &manifest, fetch, cancel, &move |p| me.on_progress(&k, p)).await
    }

    /// The upstream master / manifest URL (before `to_proto_url`) of an episode, resolved fresh.
    async fn resolve(&self, slug: &str, e: &DlEntry) -> Result<String, FetchErr> {
        if slug.starts_with("4hd-") {
            if !crate::fourhd::is_episode_url(&e.url) {
                return Err(FetchErr::Gone);
            }
            return self.client.fourhd_source(&e.url).await.map(|m| m.url).map_err(from_a7);
        }
        if slug.starts_with("fa-") {
            return self.client.fairy_source(&e.url).await.map_err(from_a7);
        }
        if slug.starts_with("hdr-") {
            if !crate::hdr::is_episode_url(&e.url) {
                return Err(FetchErr::Gone);
            }
            return self.client.hdr_source(&e.url, None).await.map(|m| m.url).map_err(from_a7);
        }
        if e.play_id <= 0 {
            return Err(FetchErr::Gone);
        }
        self.client.video_source(e.play_id).await.map(|v| v.manifest_url).map_err(from_a7)
    }

    fn on_progress(&self, key: &str, p: Progress) {
        let pct = if p.total == 0 { 0.0 } else { p.done as f64 * 100.0 / p.total as f64 };
        self.store.update(key, |e| {
            e.bytes = p.bytes;
            e.percent = pct;
        });
        {
            let mut m = self.speed.lock().unwrap();
            let now = Instant::now();
            match m.last_t {
                None => {
                    m.last_t = Some(now);
                    m.last_bytes = p.bytes;
                }
                Some(t) if now.duration_since(t) >= Duration::from_secs(1) => {
                    let inst = (p.bytes.saturating_sub(m.last_bytes) as f64 / now.duration_since(t).as_secs_f64()) as u64;
                    m.speed = if m.speed == 0 { inst } else { (m.speed + inst) / 2 };
                    m.last_t = Some(now);
                    m.last_bytes = p.bytes;
                }
                _ => {}
            }
        }
        // ~2 UI updates per second; the index (with its file list) is persisted every 5 s
        let emit_now = {
            let mut l = self.last_emit.lock().unwrap();
            let due = l.map(|t| t.elapsed() >= Duration::from_millis(500)).unwrap_or(true);
            if due {
                *l = Some(Instant::now());
            }
            due
        };
        if emit_now {
            self.emit_all();
        }
        let mut s = self.last_save.lock().unwrap();
        if s.elapsed() >= Duration::from_secs(5) {
            *s = Instant::now();
            self.store.save();
        }
    }

    // ---------------------------------------------------------- cap

    /// Over the cap: delete automatic finished episodes, oldest first. Manual ones are never touched.
    pub fn enforce_cap(&self) {
        let cap = self.cap_bytes();
        let mut dropped = false;
        loop {
            let idx = self.store.snapshot();
            let total: u64 = idx.values().map(|e| e.bytes).sum();
            if total <= cap {
                break;
            }
            let victim = idx.iter().filter(|(_, e)| e.state == DlState::Done && !e.manual).min_by_key(|(_, e)| e.updated_ms).map(|(k, _)| k.clone());
            match victim {
                Some(k) => {
                    self.store.remove(&k);
                    dropped = true;
                }
                None => break,
            }
        }
        if dropped {
            self.store.save();
            self.emit_all();
        }
    }

    // ---------------------------------------------------------- auto prefetch

    /// History changed: re-plan 30 s after the (slug, ep, done, watched count) set of the recent series changes.
    pub fn on_history(&self, h: &crate::history::History) {
        let sig = signature(h, now_ms());
        let mut r = self.replan.lock().unwrap();
        if sig != r.last_sig {
            r.last_sig = sig;
            r.due = Some(Instant::now() + REPLAN_DEBOUNCE);
        }
    }

    async fn replan_loop(self: Arc<Self>) {
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let go = {
                let mut r = self.replan.lock().unwrap();
                match r.due {
                    Some(t) if Instant::now() >= t => {
                        r.due = None;
                        true
                    }
                    _ => r.last_full.elapsed() >= REPLAN_EVERY,
                }
            };
            if go {
                self.do_replan().await;
                self.replan.lock().unwrap().last_full = Instant::now();
            }
        }
    }

    /// Series id for a history record: anime-seven from its url, 4hd / 123-HD / FairyAnime from the catalog slug.
    fn series_id_for(&self, slug: &str, r: &serde_json::Map<String, Value>) -> Option<i64> {
        if slug.starts_with("4hd-") {
            return self.client.hd.cards().iter().find(|c| c.slug.as_deref() == Some(slug)).map(|c| c.id);
        }
        if slug.starts_with("hdr-") {
            return self.client.hdr.cards().iter().find(|c| c.slug.as_deref() == Some(slug)).map(|c| c.id);
        }
        if slug.starts_with("fa-") {
            return self.client.fa.cards().iter().find(|c| c.slug.as_deref() == Some(slug)).map(|c| c.id);
        }
        r.get("seriesUrl").and_then(|u| u.as_str()).and_then(anime_seven_id)
    }

    pub async fn do_replan(self: &Arc<Self>) {
        let h = self.hist.snapshot();
        let now = now_ms();
        let auto = self.settings.lock().unwrap().auto_prefetch;
        if auto {
            let mut eps: HashMap<String, Vec<PlanEp>> = HashMap::new();
            let mut info: HashMap<String, (i64, String, String)> = HashMap::new();
            for (slug, r) in candidates(&h, now).into_iter().take(MAX_TOTAL) {
                let Some(id) = self.series_id_for(&slug, &r) else { continue };
                // offline / site down: this series is just left out of the plan
                let Ok(d) = self.client.series(id).await else { continue };
                eps.insert(slug.clone(), d.episodes.iter().map(|e| PlanEp { ep: e.ep, play_id: e.play_id, url: e.url.clone() }).collect());
                info.insert(slug, (d.id, d.title.clone(), d.poster_url.clone()));
            }
            let idx = self.store.snapshot();
            let planned = plan(&h, &eps, now, MAX_TOTAL, &|s, e| idx.get(&key(s, e)).is_some_and(|x| x.manual));
            let want: std::collections::HashSet<String> = planned.iter().map(|p| key(&p.slug, p.ep)).collect();
            for (i, p) in planned.iter().enumerate() {
                let k = key(&p.slug, p.ep);
                let stamp = now + i as i64;
                let (sid, title, poster) = info.get(&p.slug).cloned().unwrap_or_default();
                let existed = self.store.update(&k, |e| {
                    if matches!(e.state, DlState::Queued | DlState::Failed) {
                        e.state = DlState::Queued;
                        e.error.clear();
                        e.updated_ms = stamp;
                    }
                });
                if existed.is_none() {
                    self.store.insert(
                        &k,
                        DlEntry {
                            state: DlState::Queued,
                            manual: false,
                            updated_ms: stamp,
                            play_id: p.play_id,
                            url: p.url.clone(),
                            series_id: sid,
                            series_title: title,
                            poster,
                            ..Default::default()
                        },
                    );
                }
            }
            // automatic items that fell out of the plan and never started are dropped
            let stale: Vec<String> =
                idx.iter().filter(|(k, e)| !e.manual && e.state == DlState::Queued && !want.contains(*k)).map(|(k, _)| k.clone()).collect();
            for k in stale {
                self.store.remove(&k);
            }
            // watched automatic episodes older than the 2 most recent watched ones go
            let held = auto_held(&self.store.snapshot());
            for (s, e) in evictable(&h, &held) {
                self.store.remove(&key(&s, e));
            }
        } else {
            // switched off: automatic items that have not started are dropped, finished ones stay until the cap needs room
            let idx = self.store.snapshot();
            for (k, e) in idx.iter() {
                if !e.manual && e.state == DlState::Queued {
                    self.store.remove(k);
                }
            }
        }
        self.enforce_cap();
        self.changed();
        self.wake.notify_one();
    }

    // ---------------------------------------------------------- move directory

    /// Moves every file + the index to `new_dir` (progress: event `dlmove` {done, total, finished, error}).
    pub async fn move_dir(self: &Arc<Self>, new_dir: String) -> Result<(), String> {
        let new = PathBuf::from(new_dir.trim());
        let old = self.store.root();
        if new.as_os_str().is_empty() || new == old {
            return Err("เลือกโฟลเดอร์อื่น".into());
        }
        if new.starts_with(&old) || old.starts_with(&new) {
            return Err("โฟลเดอร์ใหม่ต้องไม่ซ้อนกับโฟลเดอร์เดิม".into());
        }
        std::fs::create_dir_all(&new).map_err(|e| format!("สร้างโฟลเดอร์ไม่ได้ ({e})"))?;
        let old_files = old.join("files");
        let need = dir_size(&old_files);
        if need > free_disk(&new) {
            return Err("พื้นที่ในไดรฟ์ใหม่ไม่พอ".into());
        }
        // stop the worker: the running episode goes back to the queue
        self.moving.store(true, Ordering::SeqCst);
        if let Some((_, c)) = self.run.lock().unwrap().as_ref() {
            c.cancel();
        }
        for _ in 0..100 {
            if self.run.lock().unwrap().is_none() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        self.store.save();

        let new_files = new.join("files");
        let emit = self.emit.clone();
        let (o, n) = (old_files.clone(), new_files.clone());
        let copied = tokio::task::spawn_blocking(move || -> Result<(), String> {
            std::fs::create_dir_all(&n).map_err(|e| e.to_string())?;
            let names: Vec<_> = std::fs::read_dir(&o)
                .map(|d| d.filter_map(|e| e.ok()).filter(|e| e.path().extension().map(|x| x != "tmp").unwrap_or(true)).collect())
                .unwrap_or_default();
            let total = names.len();
            for (i, f) in names.iter().enumerate() {
                std::fs::copy(f.path(), n.join(f.file_name())).map_err(|e| e.to_string())?;
                if i % 25 == 0 || i + 1 == total {
                    emit("dlmove", json!({ "done": i + 1, "total": total, "finished": false }));
                }
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
        if let Err(e) = copied {
            let _ = std::fs::remove_dir_all(&new_files);
            self.moving.store(false, Ordering::SeqCst);
            (self.emit)("dlmove", json!({ "done": 0, "total": 0, "finished": true, "error": e.clone() }));
            self.wake.notify_one();
            return Err(format!("ย้ายไฟล์ไม่สำเร็จ ({e})"));
        }
        // the index goes last, then the pointer switches and the old copies are removed
        let text = index_to_string(&self.store.snapshot());
        if let Err(e) = atomic_write(&new.join("index.json"), &text) {
            let _ = std::fs::remove_dir_all(&new_files);
            self.moving.store(false, Ordering::SeqCst);
            return Err(format!("เขียนรายการไม่สำเร็จ ({e})"));
        }
        {
            let mut s = self.settings.lock().unwrap();
            s.dir = new.to_string_lossy().to_string();
            s.save(&self.settings_file);
        }
        self.store.set_root(new);
        let _ = std::fs::remove_dir_all(&old_files);
        let _ = std::fs::remove_file(old.join("index.json"));
        self.moving.store(false, Ordering::SeqCst);
        (self.emit)("dlmove", json!({ "done": 0, "total": 0, "finished": true }));
        self.changed();
        self.wake.notify_one();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    fn tmpdir(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("a7-dlw-{n}-{}-{}", now_ms(), std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// 6 TS packets (sync byte every 188), optionally behind a fake PNG header.
    fn ts(png: usize) -> Vec<u8> {
        let mut v = vec![0x89u8; png];
        for _ in 0..8 {
            let mut p = vec![0u8; 188];
            p[0] = 0x47;
            v.extend(p);
        }
        v
    }

    const MASTER: &str = "https://cat.animenani.com/o/oid/a";
    const MEDIA: &str = "https://cat.animenani.com/o/oid/v/hi";

    fn fake_site(hits: Arc<AtomicUsize>) -> impl Fn(Url) -> std::pin::Pin<Box<dyn Future<Output = Result<Vec<u8>, FetchErr>> + Send>> + Sync {
        move |u: Url| {
            hits.fetch_add(1, Ordering::SeqCst);
            let path = u.path().to_string();
            Box::pin(async move {
                match path.as_str() {
                    "/o/oid/a" => Ok(b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nv/lo\n#EXT-X-STREAM-INF:BANDWIDTH=900\nv/hi\n".to_vec()),
                    "/o/oid/v/hi" => Ok(b"#EXTM3U\n#EXTINF:5,\n../s/1.webp\n#EXTINF:5,\n../s/2.webp\n#EXTINF:5,\n../s/3.webp\n#EXT-X-ENDLIST\n".to_vec()),
                    "/o/oid/s/1.webp" | "/o/oid/s/2.webp" | "/o/oid/s/3.webp" => Ok(ts(300)),
                    "/o/oid/s/404.webp" => Err(FetchErr::Gone),
                    _ => Err(FetchErr::Gone),
                }
            })
        }
    }

    #[tokio::test]
    async fn downloads_master_best_variant_and_strips_png() {
        let dir = tmpdir("run");
        let store = DlStore::open(dir.clone());
        store.insert("a#1", DlEntry::default());
        let hits = Arc::new(AtomicUsize::new(0));
        let seen: Mutex<Vec<Progress>> = Mutex::new(vec![]);
        let cancel = Cancel::new();
        let bytes = run_download(&store, "a#1", MASTER, fake_site(hits.clone()), &cancel, &|p| seen.lock().unwrap().push(p)).await.unwrap();

        // master + the best media playlist + 3 segments (the low variant was never fetched)
        assert_eq!(hits.load(Ordering::SeqCst), 5);
        let e = store.get("a#1").unwrap();
        assert_eq!(e.files.len(), 5);
        assert!(store.read_file_sync(&store_key(MASTER)).unwrap().starts_with(b"#EXTM3U"));
        assert!(store.read_file_sync(&store_key(MEDIA)).unwrap().starts_with(b"#EXTM3U"));
        let seg = store.read_file_sync(&store_key("https://cat.animenani.com/o/oid/s/1.webp")).unwrap();
        assert_eq!(seg.len(), 188 * 8, "PNG header stripped exactly once");
        assert_eq!(seg[0], 0x47);
        let on_disk: u64 = e.files.iter().map(|f| store.file_len(f).unwrap()).sum();
        assert_eq!(bytes, on_disk);
        let last = *seen.lock().unwrap().last().unwrap();
        assert_eq!((last.done, last.total, last.bytes), (3, 3, bytes));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn resume_reuses_files_and_failure_or_cancel_is_reported() {
        let dir = tmpdir("resume");
        let store = DlStore::open(dir.clone());
        store.insert("a#1", DlEntry::default());
        let hits = Arc::new(AtomicUsize::new(0));
        run_download(&store, "a#1", MASTER, fake_site(hits.clone()), &Cancel::new(), &|_| {}).await.unwrap();
        let first = hits.load(Ordering::SeqCst);
        // second run: the 3 segments exist already -> only the 2 playlists are fetched again
        run_download(&store, "a#1", MASTER, fake_site(hits.clone()), &Cancel::new(), &|_| {}).await.unwrap();
        assert_eq!(hits.load(Ordering::SeqCst) - first, 2);

        // a vanished segment fails the episode as "gone"
        let media_404 = |u: Url| async move {
            let p = u.path().to_string();
            match p.as_str() {
                "/o/oid/v/x" => Ok(b"#EXTM3U\n#EXTINF:5,\n../s/404.webp\n".to_vec()),
                _ => Err(FetchErr::Gone),
            }
        };
        store.insert("b#1", DlEntry::default());
        let r = run_download(&store, "b#1", "https://cat.animenani.com/o/oid/v/x", media_404, &Cancel::new(), &|_| {}).await;
        assert_eq!(r, Err(FetchErr::Gone));
        assert_eq!(FetchErr::Gone.reason(), GONE);
        assert_eq!(FetchErr::Net("x".into()).reason(), NET_LOST);

        // cancelled before it starts
        let c = Cancel::new();
        c.cancel();
        store.insert("c#1", DlEntry::default());
        assert_eq!(run_download(&store, "c#1", MASTER, fake_site(Arc::new(AtomicUsize::new(0))), &c, &|_| {}).await, Err(FetchErr::Cancelled));

        // the entry deleted while downloading: files are not left behind, the run stops as cancelled
        let store2 = DlStore::open(tmpdir("gone"));
        let r = run_download(&store2, "nobody#1", MASTER, fake_site(Arc::new(AtomicUsize::new(0))), &Cancel::new(), &|_| {}).await;
        assert_eq!(r, Err(FetchErr::Cancelled));
        assert!(store2.file_len(&store_key(MASTER)).is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn hdr_download_learns_segment_host_strips_webp_and_keys_by_path() {
        let _g = crate::hdr::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        crate::hdr::forget_hosts();
        let dir = tmpdir("hdr");
        let store = DlStore::open(dir.clone());
        store.insert("hdr-x#2", DlEntry::default());
        let master = "https://main.24playerhd.com/newplaylist/abc/abc.m3u8";
        let malformed = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=480x360\r\n/m3u8/abc/abc168.m3u8\r\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080\r\n/m3u8/abc/abc438.m3u8#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=480x360\r\n/m3u8/abc/abc168.m3u8\r\n";
        let seg = |host: &str, i: usize| format!("https://{host}/file/hls3/h_1080/h-{i}.webp?s=m1");
        let site = move |u: Url| {
            let seg_host = "www.rotating-host.example";
            Box::pin(async move {
                let body = match u.path() {
                    "/newplaylist/abc/abc.m3u8" => malformed.as_bytes().to_vec(),
                    "/m3u8/abc/abc438.m3u8" => {
                        format!("#EXTM3U\n#EXTINF:5,\n{}\n#EXTINF:5,\n{}\n#EXT-X-ENDLIST\n", seg(seg_host, 0), seg(seg_host, 1)).into_bytes()
                    }
                    p if p.starts_with("/file/hls3/h_1080/") => {
                        // fake 42-byte RIFF/WEBP header + TS
                        let mut v = b"RIFF".to_vec();
                        v.extend([0x22u8, 0, 0, 0]);
                        v.extend(b"WEBPVP8 ");
                        v.resize(42, 0);
                        v.extend(ts(0));
                        v
                    }
                    _ => return Err(FetchErr::Gone),
                };
                // the real fetch_upstream cleans the 123-HD master the same way
                Ok(crate::hdr::clean_upstream(&u, body))
            }) as std::pin::Pin<Box<dyn Future<Output = Result<Vec<u8>, FetchErr>> + Send>>
        };
        // the host is unknown before the media playlist is read
        assert!(!is_allowed_host("www.rotating-host.example"));
        run_download(&store, "hdr-x#2", master, site, &Cancel::new(), &|_| {}).await.unwrap();
        assert!(is_allowed_host("www.rotating-host.example"));
        let e = store.get("hdr-x#2").unwrap();
        // master + 1080p playlist + 2 segments; the 360p variant was never fetched
        assert_eq!(e.files.len(), 4, "{:?}", e.files);
        // stored master is the cleaned one: two variants, one #EXTM3U
        let m = String::from_utf8(store.read_file_sync(&store_key(master)).unwrap()).unwrap();
        assert!(m.starts_with("#EXTM3U\n") && m.matches("#EXTM3U").count() == 1 && m.matches("STREAM-INF").count() == 2, "{m}");
        // segments: stripped, keyed by path only (no host, no query)
        assert_eq!(store_key("https://other-host.example/file/hls3/h_1080/h-0.webp?s=zz"), "hdr:/file/hls3/h_1080/h-0.webp");
        let s0 = store.read_file_sync(&store_key("https://www.rotating-host.example/file/hls3/h_1080/h-0.webp?s=m1")).unwrap();
        assert_eq!(s0, ts(0));
        // a later episode run on ANOTHER host finds them by path
        assert_eq!(store.file_len(&store_key("https://www.moon.example/file/hls3/h_1080/h-1.webp")), Some(188 * 8));
        let _ = std::fs::remove_dir_all(dir);
        crate::hdr::forget_hosts();
    }

    #[tokio::test]
    async fn rejects_foreign_hosts() {
        let store = DlStore::open(tmpdir("host"));
        store.insert("a#1", DlEntry::default());
        let r = run_download(&store, "a#1", "https://evil.example/x.m3u8", fake_site(Arc::new(AtomicUsize::new(0))), &Cancel::new(), &|_| {}).await;
        assert!(matches!(r, Err(FetchErr::Msg(_))));
    }

    #[tokio::test]
    async fn proxy_serves_stored_playlist_and_segment_without_network() {
        let dir = tmpdir("proxy");
        let store = DlStore::open(dir.clone());
        // 4hd: stored by host + path, requested later with a DIFFERENT token
        let stored_master = "https://cstr3-gera.plasmacdn.com/hls2/03/00006/x_,n,h,.urlset/master.m3u8?t=OLD&s=1&e=2";
        store.write_file(&store_key(stored_master), b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nindex-v1.m3u8?t=OLD\n").unwrap();
        let seg_url = "https://cstr3-gera.plasmacdn.com/hls2/03/00006/x_h/seg-1.ts?t=OLD";
        store.write_file(&store_key(seg_url), &ts(0)).unwrap();
        // anime-seven segment stored already stripped: must come back as is
        let a7_seg = "https://cat.animenani.com/o/oid/s/9.webp";
        store.write_file(&store_key(a7_seg), &ts(0)).unwrap();

        // a Net that can never reach anything: any network attempt would fail the test
        let net = Net::new();
        let r = crate::videoproto::handle_with(
            &net,
            Some(&store),
            "GET",
            "/cstr3-gera.plasmacdn.com/hls2/03/00006/x_,n,h,.urlset/master.m3u8",
            Some("t=NEW&s=9&e=9"),
            None,
        )
        .await;
        assert_eq!(r.status, 200);
        let body = String::from_utf8(r.body).unwrap();
        assert!(body.contains("http://a7v.localhost/cstr3-gera.plasmacdn.com/hls2/03/00006/x_,n,h,.urlset/index-v1.m3u8?t=OLD"), "{body}");

        let r = crate::videoproto::handle_with(&net, Some(&store), "GET", "/cstr3-gera.plasmacdn.com/hls2/03/00006/x_h/seg-1.ts", Some("t=ANOTHER"), None).await;
        assert_eq!(r.status, 200);
        assert!(r.headers.iter().any(|(k, v)| *k == "content-type" && v == "video/mp2t"));
        assert_eq!(r.body, ts(0));

        let r = crate::videoproto::handle_with(&net, Some(&store), "GET", "/cat.animenani.com/o/oid/s/9.webp", None, None).await;
        assert_eq!((r.status, r.body.len()), (200, 188 * 8), "never strip twice");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn anime_seven_ids_from_series_urls() {
        assert_eq!(anime_seven_id("https://www.anime-seven.com/3113/"), Some(3113));
        assert_eq!(anime_seven_id("https://anime-seven.com/12"), Some(12));
        assert_eq!(anime_seven_id("https://4hd.me/tvshows/x/"), None);
    }

    fn manager(dir: PathBuf) -> (Arc<DlManager>, Arc<Mutex<Vec<String>>>) {
        let net = Net::new();
        let yt = Arc::new(crate::ytcatalog::YtCatalog::new(None));
        let hd = Arc::new(crate::fourhd::HdCatalog::new(None));
        let hdr = Arc::new(crate::hdr::HdrCatalog::new(None));
        let fa = Arc::new(crate::fairy::FairyCatalog::new(None));
        let client = Client::new(net.clone(), yt, hd, hdr, fa);
        let hist = Arc::new(HistoryStore::new(dir.join("history.json")));
        let events: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(vec![]));
        let ev = events.clone();
        let emit: Emit = Arc::new(move |name, _| ev.lock().unwrap().push(name.to_string()));
        (DlManager::new(dir.join("downloads"), dir.join("dl-settings.json"), net, client, hist, emit), events)
    }

    fn item(slug: &str, ep: i64) -> EnqueueItem {
        EnqueueItem { slug: slug.into(), ep, play_id: 1, url: String::new(), series_id: 7, series_title: "T".into(), poster: String::new() }
    }

    #[test]
    fn manager_enqueue_budget_and_transitions() {
        let dir = tmpdir("mgr");
        let (m, events) = manager(dir.clone());
        // 25 GB cap: 70 x 350 MB does not fit, 3 do
        m.set_settings(&json!({ "capGb": 25, "autoPrefetch": false }));
        let big: Vec<EnqueueItem> = (1..=80).map(|i| item("s", i)).collect();
        assert_eq!(m.enqueue(big), EnqueueResult { queued: 0, refused: true });
        assert!(m.statuses().is_empty());
        assert_eq!(m.enqueue(vec![item("s", 2), item("s", 1), item("s", 3)]), EnqueueResult { queued: 3, refused: false });
        assert!(events.lock().unwrap().iter().any(|n| n == "dl"));
        // oldest first = lowest episode number
        assert_eq!(m.next_queued().as_deref(), Some("s#1"));
        // re-enqueueing a queued manual one is a no-op
        assert_eq!(m.enqueue(vec![item("s", 1)]).queued, 0);

        m.pause("s#1");
        assert_eq!(m.statuses()["s#1"].state, DlState::Paused);
        assert_eq!(m.next_queued().as_deref(), Some("s#2"));
        m.resume("s#1");
        assert_eq!(m.statuses()["s#1"].state, DlState::Queued);
        m.cancel("s#3");
        assert!(!m.statuses().contains_key("s#3"));

        // manual first, then automatic
        m.store.insert("s#9", DlEntry { state: DlState::Queued, manual: false, updated_ms: 1, ..Default::default() });
        assert_ne!(m.next_queued().as_deref(), Some("s#9"));
        m.store.update("s#9", |e| e.state = DlState::Done);
        m.store.update("s#1", |e| e.state = DlState::Failed);
        m.retry("s#1");
        assert_eq!(m.statuses()["s#1"].state, DlState::Queued);

        // keep / make_auto
        m.keep("s#9");
        assert!(m.statuses()["s#9"].manual);
        m.make_auto("s#9");
        assert!(!m.statuses()["s#9"].manual);
        assert_eq!(m.offline_src("s#9"), None, "Done but no manifest yet");
        m.store.update("s#9", |e| e.manifest_url = "https://cat.animenani.com/o/q/a".into());
        assert_eq!(m.offline_src("s#9").as_deref(), Some("http://a7v.localhost/cat.animenani.com/o/q/a"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn cap_evicts_oldest_automatic_only() {
        let dir = tmpdir("cap");
        let (m, _) = manager(dir.clone());
        m.set_settings(&json!({ "capGb": 25 }));
        let done = |manual: bool, at: i64| DlEntry { state: DlState::Done, bytes: 10 * GB, manual, updated_ms: at, ..Default::default() };
        m.store.insert("m#1", done(true, 1));
        m.store.insert("a#1", done(false, 2));
        m.store.insert("a#2", done(false, 3));
        m.enforce_cap(); // 30 GB > 25 GB
        let left: Vec<String> = m.statuses().keys().cloned().collect();
        assert_eq!(left, vec!["a#2".to_string(), "m#1".to_string()], "oldest automatic goes first");
        // manual alone over the cap stays
        m.store.insert("m#2", done(true, 4));
        m.store.insert("m#3", done(true, 5));
        m.enforce_cap();
        assert!(m.statuses().contains_key("m#1") && m.statuses().contains_key("m#3") && !m.statuses().contains_key("a#2"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn remove_series_and_files() {
        let dir = tmpdir("rm");
        let (m, _) = manager(dir.clone());
        m.store.write_file("k1", b"x").unwrap();
        m.store.insert("s#1", DlEntry { state: DlState::Done, files: vec!["k1".into()], ..Default::default() });
        m.store.insert("s#2", DlEntry { state: DlState::Queued, ..Default::default() });
        m.store.insert("t#1", DlEntry { state: DlState::Done, ..Default::default() });
        assert_eq!(m.remove_series("s"), 1);
        assert!(m.store.file_len("k1").is_none());
        let keys: Vec<String> = m.statuses().keys().cloned().collect();
        assert_eq!(keys, vec!["s#2".to_string(), "t#1".to_string()]);
        assert!(m.remove("t#1") && !m.remove("t#1"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
