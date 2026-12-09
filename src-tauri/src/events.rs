//! "สถิติของฉัน": the raw interest log (docs/stats/SPEC.md).
//!
//! * `EventStore`: JSONL files `<app data>/events/YYYY-MM.jsonl` (UTC month of `t`), union merge by `id`, clear semantics.
//! * `EventsSync`: a separate secret gist (never the history gist) with files `anime-seven-events-YYYY-MM.jsonl`,
//!   its own mutex, reusing the history token. Never touches the history sync code path.
//! * `Genres`: AniList genre lookup with an on-disk cache (`genres-cache.json`), HTTP injected for tests.
//!
//! Events are kept as `serde_json::Value` so unknown fields / types written by other clients survive a round trip.
use crate::gist::{sync_disabled_by_env, BoxFut, Transport};
use crate::store::{atomic_write, now_ms, Secrets};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::async_runtime::JoinHandle;

pub const README_FILE: &str = "anime-seven-events-README.md";
pub const REMOTE_PREFIX: &str = "anime-seven-events-";
pub const DESCRIPTION: &str = "anime-seven-helper events";
/// Dirty events go out after this long (config / genre_set / clear go out almost at once).
pub const PUSH_DELAY: Duration = Duration::from_secs(300);
pub const IMMEDIATE_DELAY: Duration = Duration::from_millis(800);

pub const README: &str = "# anime-seven events
Raw viewing log from the Anime Seven apps (Android + desktop), one JSON event per line,
files split by UTC month: anime-seven-events-YYYY-MM.jsonl.
Fields: id, t (epoch ms), dev (a-* Android, d-* desktop), type, plus per type:
play{slug,ep,title,pos} watch{slug,ep,sec,rate} pause{slug,ep,pos} seek{slug,ep,from,to}
skip_op/skip_ed{slug,ep,from,to,auto} speed{slug,ep,rate} ep_end{slug,ep,pct}
open_series{slug,title} search{q,results} finish_series{slug,on} genre_set{slug,genres}
config{collect} clear{} (ignore events before the latest clear).
Watch time = sum of watch.sec (wall-clock seconds).
";

// ---------------------------------------------------------------- file names / months

/// Days since 1970-01-01 -> (year, month) in the proleptic Gregorian calendar.
fn civil_ym(days: i64) -> (i64, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    (y, m)
}

/// "YYYY-MM" of the UTC month containing `t` (epoch ms).
pub fn month_of(t: i64) -> String {
    let (y, m) = civil_ym(t.div_euclid(86_400_000));
    format!("{y:04}-{m:02}")
}

pub fn is_month(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 7 && b[4] == b'-' && b.iter().enumerate().all(|(i, c)| i == 4 || c.is_ascii_digit())
}

pub fn local_name(month: &str) -> String {
    format!("{month}.jsonl")
}
pub fn remote_name(month: &str) -> String {
    format!("{REMOTE_PREFIX}{month}.jsonl")
}
/// "anime-seven-events-2026-12.jsonl" -> "2026-12"
pub fn month_from_remote(name: &str) -> Option<String> {
    let m = name.strip_prefix(REMOTE_PREFIX)?.strip_suffix(".jsonl")?;
    is_month(m).then(|| m.to_string())
}

pub fn ev_t(e: &Value) -> i64 {
    e.get("t").and_then(|t| t.as_i64().or_else(|| t.as_f64().map(|f| f as i64))).unwrap_or(0)
}
pub fn ev_id(e: &Value) -> &str {
    e.get("id").and_then(|i| i.as_str()).unwrap_or("")
}
fn ev_type(e: &Value) -> &str {
    e.get("type").and_then(|i| i.as_str()).unwrap_or("")
}
fn sort_events(v: &mut [Value]) {
    v.sort_by(|a, b| ev_t(a).cmp(&ev_t(b)).then_with(|| ev_id(a).cmp(ev_id(b))));
}

/// Sorted by (t, id), one JSON object per line, trailing newline; empty string for no events.
pub fn month_text(events: &[Value]) -> String {
    let mut v = events.to_vec();
    sort_events(&mut v);
    let mut out = String::new();
    for e in &v {
        out.push_str(&serde_json::to_string(e).unwrap_or_default());
        out.push('\n');
    }
    out
}

/// Lines that are not a JSON object with a string `id` are skipped (never fatal).
pub fn parse_lines(text: &str) -> Vec<Value> {
    text.lines().filter_map(|l| serde_json::from_str::<Value>(l.trim()).ok()).filter(is_event).collect()
}

/// A JSON object with a string `id` and a numeric `t`.
pub fn is_event(v: &Value) -> bool {
    v.is_object() && v.get("id").map(|i| i.is_string()).unwrap_or(false) && v.get("t").map(|t| t.is_number()).unwrap_or(false)
}

fn new_dev_id() -> String {
    let mut x = (now_ms() as u64) ^ ((std::process::id() as u64) << 32) ^ 0x9E37_79B9_7F4A_7C15;
    // xorshift64*
    for _ in 0..4 {
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        x = x.wrapping_mul(0x2545_F491_4F6C_DD1D);
    }
    const A: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    let mut s = String::from("d-");
    for i in 0..4 {
        s.push(A[((x >> (i * 8)) % 36) as usize] as char);
    }
    s
}

// ---------------------------------------------------------------- store

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(default)]
struct State {
    /// Install id ("d-" + 4 random chars); local only.
    dev: String,
    /// Months with events not yet pushed.
    dirty: BTreeSet<String>,
    /// Size (bytes) of each remote month file at the last sync.
    sizes: BTreeMap<String, i64>,
    /// `t` of a clear issued by this device whose remote clean-up (old month files) is not done yet.
    clear_pending: Option<i64>,
}

struct Inner {
    months: BTreeMap<String, Vec<Value>>,
    ids: HashSet<String>,
    state: State,
    /// Latest `config.collect` (default on).
    collect: bool,
    /// `t` of the latest `clear` (0 = none): everything older is dropped.
    clear_t: i64,
}

impl Inner {
    /// Union by id. True when the event was new.
    fn add(&mut self, e: Value) -> Option<String> {
        let id = ev_id(&e).to_string();
        if id.is_empty() || !self.ids.insert(id) {
            return None;
        }
        let month = month_of(ev_t(&e));
        self.months.entry(month.clone()).or_default().push(e);
        Some(month)
    }

    fn recompute(&mut self) {
        let mut clear_t = 0;
        let mut cfg: Option<(i64, String, bool)> = None;
        for e in self.months.values().flatten() {
            match ev_type(e) {
                "clear" => clear_t = clear_t.max(ev_t(e)),
                "config" => {
                    let k = (ev_t(e), ev_id(e).to_string());
                    if cfg.as_ref().map(|c| (c.0, c.1.clone()) < k).unwrap_or(true) {
                        cfg = Some((k.0, k.1, e.get("collect").and_then(|c| c.as_bool()).unwrap_or(true)));
                    }
                }
                _ => {}
            }
        }
        self.clear_t = self.clear_t.max(clear_t);
        self.collect = cfg.map(|c| c.2).unwrap_or(true);
    }

    /// Drop everything older than the latest clear. Returns the months that changed.
    fn apply_clear(&mut self) -> BTreeSet<String> {
        let mut changed = BTreeSet::new();
        if self.clear_t == 0 {
            return changed;
        }
        let ct = self.clear_t;
        let mut gone = vec![];
        for (m, v) in self.months.iter_mut() {
            let before = v.len();
            v.retain(|e| {
                let keep = ev_t(e) >= ct;
                if !keep {
                    gone.push(ev_id(e).to_string());
                }
                keep
            });
            if v.len() != before {
                changed.insert(m.clone());
            }
        }
        for id in gone {
            self.ids.remove(&id);
        }
        self.months.retain(|_, v| !v.is_empty());
        for m in &changed {
            self.state.dirty.remove(m);
            if !self.months.contains_key(m) {
                self.state.sizes.remove(m);
            }
        }
        changed
    }
}

pub struct EventStore {
    dir: PathBuf,
    state_file: PathBuf,
    inner: Mutex<Inner>,
    seq: AtomicU64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventsInfo {
    pub dev: String,
    pub collect: bool,
    pub count: usize,
    /// `t` of the first event (None = empty).
    pub since: Option<i64>,
    pub dirty: bool,
}

impl EventStore {
    /// `root` = the app data dir: events go to `root/events/`, device state to `root/events-state.json`.
    pub fn new(root: &Path) -> EventStore {
        let dir = root.join("events");
        let state_file = root.join("events-state.json");
        let mut state: State = std::fs::read_to_string(&state_file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let fresh = state.dev.is_empty();
        if fresh {
            state.dev = new_dev_id();
        }
        let mut inner = Inner { months: BTreeMap::new(), ids: HashSet::new(), state, collect: true, clear_t: 0 };
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for ent in rd.flatten() {
                let name = ent.file_name().to_string_lossy().to_string();
                if !name.ends_with(".jsonl") {
                    continue;
                }
                if let Ok(text) = std::fs::read_to_string(ent.path()) {
                    for e in parse_lines(&text) {
                        inner.add(e);
                    }
                }
            }
        }
        for v in inner.months.values_mut() {
            sort_events(v);
        }
        inner.recompute();
        let changed = inner.apply_clear();
        let s = EventStore { dir, state_file, inner: Mutex::new(Inner { months: BTreeMap::new(), ids: HashSet::new(), state: State::default(), collect: true, clear_t: 0 }), seq: AtomicU64::new(0) };
        for m in &changed {
            s.write_month(&inner, m);
        }
        if fresh || !changed.is_empty() {
            s.save_state(&inner);
        }
        *s.inner.lock().unwrap() = inner;
        s
    }

    fn write_month(&self, inner: &Inner, month: &str) {
        let path = self.dir.join(local_name(month));
        match inner.months.get(month) {
            Some(v) if !v.is_empty() => {
                let _ = atomic_write(&path, &month_text(v));
            }
            _ => {
                let _ = std::fs::remove_file(&path);
            }
        }
    }

    fn save_state(&self, inner: &Inner) {
        if let Ok(t) = serde_json::to_string(&inner.state) {
            let _ = atomic_write(&self.state_file, &t);
        }
    }

    fn append_line(&self, month: &str, e: &Value) {
        use std::io::Write;
        let _ = std::fs::create_dir_all(&self.dir);
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(self.dir.join(local_name(month))) {
            let _ = writeln!(f, "{}", serde_json::to_string(e).unwrap_or_default());
        }
    }

    fn make_event(&self, inner: &Inner, ty: &str, t: i64, fields: Option<&Map<String, Value>>) -> Value {
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let mut o = Map::new();
        o.insert("id".into(), json!(format!("{}-{}-{}", inner.state.dev, t, seq)));
        o.insert("t".into(), json!(t));
        o.insert("dev".into(), json!(inner.state.dev));
        o.insert("type".into(), json!(ty));
        if let Some(f) = fields {
            for (k, v) in f {
                if !matches!(k.as_str(), "id" | "t" | "dev" | "type") {
                    o.insert(k.clone(), v.clone());
                }
            }
        }
        Value::Object(o)
    }

    /// Record one event (fields without id/t/dev; `t` may be given). None = dropped (collection is off).
    /// `clear` is refused here: use `clear()`.
    pub fn append(&self, ev: &Value) -> Option<Value> {
        let obj = ev.as_object()?;
        let ty = obj.get("type")?.as_str()?.to_string();
        if ty.is_empty() || ty == "clear" {
            return None;
        }
        let mut g = self.inner.lock().unwrap();
        if !g.collect && !matches!(ty.as_str(), "config" | "genre_set") {
            return None;
        }
        let t = obj.get("t").and_then(|t| t.as_i64()).unwrap_or_else(now_ms);
        let e = self.make_event(&g, &ty, t, Some(obj));
        if t < g.clear_t {
            return None;
        }
        let month = g.add(e.clone())?;
        self.append_line(&month, &e);
        g.state.dirty.insert(month);
        if ty == "config" {
            g.recompute();
        }
        self.save_state(&g);
        Some(e)
    }

    /// "ลบสถิติทั้งหมด": drop everything older, keep (re-issue) the collect switch, remember to clean the gist.
    pub fn clear(&self) -> Value {
        let mut g = self.inner.lock().unwrap();
        let was_collecting = g.collect;
        let t = now_ms().max(g.clear_t + 1);
        let e = self.make_event(&g, "clear", t, None);
        let mut touched = BTreeSet::new();
        touched.extend(g.add(e.clone()));
        g.clear_t = t;
        let changed = g.apply_clear();
        if !was_collecting {
            // the old `config` is older than the clear and is gone: say again that collection is off
            let c = self.make_event(&g, "config", t + 1, Some(json!({"collect": false}).as_object().unwrap()));
            touched.extend(g.add(c));
        }
        g.recompute();
        g.state.clear_pending = Some(t);
        for m in &touched {
            g.state.dirty.insert(m.clone());
        }
        for m in changed.iter().chain(touched.iter()) {
            self.write_month(&g, m);
        }
        self.save_state(&g);
        e
    }

    /// Union remote events of one month into the local store; applies a `clear` seen there. True when anything changed.
    pub fn merge(&self, remote: Vec<Value>) -> bool {
        let mut g = self.inner.lock().unwrap();
        let before_clear = g.clear_t;
        let mut touched = BTreeSet::new();
        for e in remote {
            if !e.is_object() || ev_id(&e).is_empty() {
                continue;
            }
            touched.extend(g.add(e));
        }
        g.recompute();
        let cleared = g.apply_clear();
        let changed = !touched.is_empty() || !cleared.is_empty() || g.clear_t != before_clear;
        for m in touched.iter() {
            if let Some(v) = g.months.get_mut(m) {
                sort_events(v);
            }
        }
        for m in touched.iter().chain(cleared.iter()) {
            self.write_month(&g, m);
        }
        if changed {
            self.save_state(&g);
        }
        changed
    }

    pub fn all(&self) -> Vec<Value> {
        let g = self.inner.lock().unwrap();
        let mut v: Vec<Value> = g.months.values().flatten().cloned().collect();
        sort_events(&mut v);
        v
    }

    pub fn info(&self) -> EventsInfo {
        let g = self.inner.lock().unwrap();
        let count: usize = g.months.values().map(|v| v.len()).sum();
        let since = g.months.values().flatten().map(ev_t).min();
        EventsInfo { dev: g.state.dev.clone(), collect: g.collect, count, since, dirty: !g.state.dirty.is_empty() || g.state.clear_pending.is_some() }
    }

    pub fn collecting(&self) -> bool {
        self.inner.lock().unwrap().collect
    }
    pub fn is_dirty(&self) -> bool {
        let g = self.inner.lock().unwrap();
        !g.state.dirty.is_empty() || g.state.clear_pending.is_some()
    }

    // ---- sync bookkeeping

    pub(crate) fn dirty_files(&self) -> Vec<(String, String)> {
        let g = self.inner.lock().unwrap();
        g.state.dirty.iter().filter_map(|m| g.months.get(m).filter(|v| !v.is_empty()).map(|v| (m.clone(), month_text(v)))).collect()
    }
    pub(crate) fn month_content(&self, month: &str) -> Option<String> {
        let g = self.inner.lock().unwrap();
        g.months.get(month).filter(|v| !v.is_empty()).map(|v| month_text(v))
    }
    fn remote_size(&self, month: &str) -> Option<i64> {
        self.inner.lock().unwrap().state.sizes.get(month).copied()
    }
    fn set_remote_size(&self, month: &str, size: i64) {
        let mut g = self.inner.lock().unwrap();
        g.state.sizes.insert(month.to_string(), size);
        self.save_state(&g);
    }
    pub(crate) fn clear_pending(&self) -> Option<i64> {
        self.inner.lock().unwrap().state.clear_pending
    }
    /// Months with events not yet pushed.
    pub(crate) fn dirty_months(&self) -> Vec<String> {
        self.inner.lock().unwrap().state.dirty.iter().cloned().collect()
    }
    pub(crate) fn month_events(&self, month: &str) -> Vec<Value> {
        self.inner.lock().unwrap().months.get(month).cloned().unwrap_or_default()
    }
    /// Firebase push done: a month is clean only if it still holds the `n` events that were sent (an event logged
    /// meanwhile keeps it dirty); `clear_done` = the clear at that `t` has been applied remotely.
    pub(crate) fn pushed_firebase(&self, sent: &[(String, usize)], clear_done: Option<i64>) {
        let mut g = self.inner.lock().unwrap();
        for (m, n) in sent {
            if g.months.get(m).map(|v| v.len()).unwrap_or(0) == *n {
                g.state.dirty.remove(m);
            }
        }
        if clear_done.is_some() && g.state.clear_pending == clear_done {
            g.state.clear_pending = None;
        }
        let empty: Vec<String> = g.state.dirty.iter().filter(|m| !g.months.contains_key(*m)).cloned().collect();
        for m in empty {
            g.state.dirty.remove(&m);
        }
        self.save_state(&g);
    }
    /// Pushed: those months are clean now, recorded with the size the gist reports for them.
    pub(crate) fn pushed(&self, sent: &[(String, i64)], deleted: &[String], clear_done: bool) {
        let mut g = self.inner.lock().unwrap();
        for (m, size) in sent {
            g.state.dirty.remove(m);
            g.state.sizes.insert(m.clone(), *size);
        }
        for m in deleted {
            g.state.sizes.remove(m);
        }
        if clear_done {
            g.state.clear_pending = None;
        }
        // months that ended up empty have nothing to push
        let empty: Vec<String> = g.state.dirty.iter().filter(|m| !g.months.contains_key(*m)).cloned().collect();
        for m in empty {
            g.state.dirty.remove(&m);
        }
        self.save_state(&g);
    }
}

// ---------------------------------------------------------------- sync (separate gist)

pub struct EventsSync {
    store: Arc<EventStore>,
    secrets: Arc<dyn Secrets>,
    net: Arc<dyn Transport>,
    disabled: bool,
    delay: Duration,
    immediate: Duration,
    lock: tokio::sync::Mutex<()>,
    timer: Mutex<(u64, Option<JoinHandle<()>>)>,
}

impl EventsSync {
    pub fn new(store: Arc<EventStore>, secrets: Arc<dyn Secrets>, net: Arc<dyn Transport>) -> Arc<Self> {
        Self::with(store, secrets, net, PUSH_DELAY, IMMEDIATE_DELAY, sync_disabled_by_env())
    }

    pub fn with(store: Arc<EventStore>, secrets: Arc<dyn Secrets>, net: Arc<dyn Transport>, delay: Duration, immediate: Duration, disabled: bool) -> Arc<Self> {
        Arc::new(EventsSync { store, secrets, net, disabled, delay, immediate, lock: tokio::sync::Mutex::new(()), timer: Mutex::new((0, None)) })
    }

    /// Events leave the machine only while the history sync has a token.
    pub fn enabled(&self) -> bool {
        !self.disabled && self.secrets.token().is_some()
    }

    pub fn gist_id(&self) -> Option<String> {
        self.secrets.events_gist_id()
    }

    /// Arm a push: `now` = right away (config / genre_set / clear), otherwise after 5 min; a pending timer is kept.
    pub fn schedule(self: &Arc<Self>, now: bool) {
        if !self.enabled() {
            return;
        }
        let mut t = self.timer.lock().unwrap();
        if now {
            if let Some(h) = t.1.take() {
                h.abort();
            }
        } else if t.1.is_some() {
            return;
        }
        t.0 += 1;
        let gen = t.0;
        let me = self.clone();
        let delay = if now { self.immediate } else { self.delay };
        t.1 = Some(tauri::async_runtime::spawn(async move {
            tokio::time::sleep(delay).await;
            {
                let mut t = me.timer.lock().unwrap();
                if t.0 == gen {
                    t.1 = None;
                }
            }
            if let Err(e) = me.sync().await {
                eprintln!("[events] sync failed: {e}");
            }
        }));
    }

    /// Pull, then push what is dirty. Errors are returned (never panics); the next trigger retries.
    pub async fn sync(&self) -> Result<(), String> {
        if !self.enabled() {
            return Ok(());
        }
        let _g = self.lock.lock().await;
        let id = self.ensure_gist().await?;
        let remote_months = self.pull_locked(&id).await?;
        self.push_locked(&id, remote_months).await
    }

    /// Pull only (app start / resume).
    pub async fn pull(&self) -> Result<(), String> {
        if !self.enabled() {
            return Ok(());
        }
        let _g = self.lock.lock().await;
        let Some(id) = self.secrets.events_gist_id() else {
            return Ok(());
        };
        self.pull_locked(&id).await.map(|_| ())
    }

    async fn gh(&self, method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
        let token = self.secrets.token().ok_or("No GitHub token")?;
        self.net.gh(method, path, &token, body).await
    }

    /// The events gist: remembered id, else the secret gist holding the README file, else a new one.
    async fn ensure_gist(&self) -> Result<String, String> {
        if let Some(id) = self.secrets.events_gist_id() {
            return Ok(id);
        }
        let list = self.gh("GET", "/gists?per_page=100", None).await?;
        let found = list.as_array().and_then(|a| a.iter().find(|g| g.get("files").and_then(|f| f.get(README_FILE)).is_some()).cloned());
        let gist = match found {
            Some(g) => g,
            None => {
                let mut files = Map::new();
                files.insert(README_FILE.into(), json!({"content": README}));
                let cur = month_of(now_ms());
                if let Some(c) = self.store.month_content(&cur) {
                    files.insert(remote_name(&cur), json!({"content": c}));
                }
                self.gh("POST", "/gists", Some(json!({"description": DESCRIPTION, "public": false, "files": files}))).await?
            }
        };
        let id = gist.get("id").and_then(|i| i.as_str()).filter(|s| !s.is_empty()).ok_or("GitHub response has no gist id")?.to_string();
        self.secrets.set_events_gist_id(Some(&id));
        Ok(id)
    }

    /// Merge every remote month file whose size changed since the last sync. Returns all remote months.
    async fn pull_locked(&self, id: &str) -> Result<Vec<String>, String> {
        let gist = self.gh("GET", &format!("/gists/{id}"), None).await?;
        let mut months = vec![];
        let Some(files) = gist.get("files").and_then(|f| f.as_object()) else {
            return Ok(months);
        };
        for (name, f) in files {
            let Some(month) = month_from_remote(name) else { continue };
            months.push(month.clone());
            let size = f.get("size").and_then(|s| s.as_i64());
            if size.is_some() && size == self.store.remote_size(&month) {
                continue;
            }
            let mut content = f.get("content").and_then(|c| c.as_str()).map(|s| s.to_string());
            if f.get("truncated").and_then(|t| t.as_bool()) == Some(true) || content.is_none() {
                if let Some(raw) = f.get("raw_url").and_then(|u| u.as_str()) {
                    content = Some(self.net.raw(raw).await?);
                }
            }
            let Some(content) = content else { continue };
            self.store.merge(parse_lines(&content));
            self.store.set_remote_size(&month, size.unwrap_or(content.len() as i64));
        }
        Ok(months)
    }

    async fn push_locked(&self, id: &str, remote_months: Vec<String>) -> Result<(), String> {
        let mut files = Map::new();
        let mut sent = vec![];
        for (m, content) in self.store.dirty_files() {
            sent.push((m.clone(), content.len() as i64));
            files.insert(remote_name(&m), json!({"content": content}));
        }
        let mut deleted = vec![];
        let pending = self.store.clear_pending();
        if let Some(ct) = pending {
            // this device cleared: rewrite the clear's month and delete every older month file on the gist
            let cm = month_of(ct);
            if let Some(content) = self.store.month_content(&cm) {
                if !files.contains_key(&remote_name(&cm)) {
                    sent.push((cm.clone(), content.len() as i64));
                    files.insert(remote_name(&cm), json!({"content": content}));
                }
            }
            for m in remote_months.iter().filter(|m| **m < cm) {
                files.insert(remote_name(m), Value::Null);
                deleted.push(m.clone());
            }
        }
        if files.is_empty() {
            return Ok(());
        }
        self.gh("PATCH", &format!("/gists/{id}"), Some(json!({"files": files}))).await?;
        self.store.pushed(&sent, &deleted, pending.is_some());
        Ok(())
    }
}

// ---------------------------------------------------------------- AniList genres

pub const ANILIST_URL: &str = "https://graphql.anilist.co";
pub const ANILIST_QUERY: &str = "query($q:String){Media(search:$q,type:ANIME){id genres title{romaji english}}}";
/// A "not found" answer is remembered this long.
pub const MISS_TTL_MS: i64 = 7 * 24 * 3600 * 1000;

/// `Ok(None)` = AniList does not know the title (a miss); `Err` = failure that must not be cached.
pub trait AniNet: Send + Sync {
    fn media<'a>(&'a self, q: &'a str) -> BoxFut<'a, Result<Option<Value>, String>>;
}

pub struct HttpAni {
    http: reqwest::Client,
}
impl HttpAni {
    pub fn new(http: reqwest::Client) -> Self {
        HttpAni { http }
    }
}
impl AniNet for HttpAni {
    fn media<'a>(&'a self, q: &'a str) -> BoxFut<'a, Result<Option<Value>, String>> {
        Box::pin(async move {
            let body = json!({"query": ANILIST_QUERY, "variables": {"q": q}});
            let resp = self
                .http
                .post(ANILIST_URL)
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .header("User-Agent", "anime-seven-desktop")
                .body(body.to_string())
                .send()
                .await
                .map_err(|_| "เน็ตต่อ AniList ไม่ได้".to_string())?;
            let status = resp.status();
            if status.as_u16() == 404 {
                return Ok(None);
            }
            if !status.is_success() {
                return Err(format!("AniList {}", status.as_u16()));
            }
            let text = resp.text().await.map_err(|_| "เน็ตต่อ AniList ไม่ได้".to_string())?;
            let v: Value = serde_json::from_str(&text).map_err(|e| format!("AniList response: {e}"))?;
            Ok(v.get("data").and_then(|d| d.get("Media")).filter(|m| m.is_object()).cloned())
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GenreEntry {
    pub genres: Vec<String>,
    #[serde(default)]
    pub id: Option<i64>,
    pub t: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GenreReq {
    pub slug: String,
    pub q: String,
}

pub struct Genres {
    file: PathBuf,
    cache: Mutex<BTreeMap<String, GenreEntry>>,
    net: Arc<dyn AniNet>,
    busy: tokio::sync::Mutex<()>,
    /// Pause between two real requests (AniList allows ~90 per minute).
    gap: Duration,
}

impl Genres {
    pub fn new(file: PathBuf, net: Arc<dyn AniNet>, gap: Duration) -> Self {
        let cache = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        Genres { file, cache: Mutex::new(cache), net, busy: tokio::sync::Mutex::new(()), gap }
    }

    pub fn cache(&self) -> BTreeMap<String, GenreEntry> {
        self.cache.lock().unwrap().clone()
    }

    fn fresh(e: &GenreEntry, now: i64) -> bool {
        !e.genres.is_empty() || now - e.t < MISS_TTL_MS
    }

    /// Look up each uncached (or expired miss) title; returns the entries of the requested slugs that are known.
    /// A failed request stops the batch and is not cached.
    pub async fn fetch(&self, reqs: Vec<GenreReq>) -> BTreeMap<String, GenreEntry> {
        let _g = self.busy.lock().await;
        let mut first = true;
        for r in &reqs {
            let now = now_ms();
            if r.q.trim().is_empty() || self.cache.lock().unwrap().get(&r.slug).map(|e| Self::fresh(e, now)).unwrap_or(false) {
                continue;
            }
            if !first && !self.gap.is_zero() {
                tokio::time::sleep(self.gap).await;
            }
            first = false;
            match self.net.media(r.q.trim()).await {
                Ok(m) => {
                    let (genres, id) = match m {
                        Some(m) => (
                            m.get("genres").and_then(|g| g.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default(),
                            m.get("id").and_then(|i| i.as_i64()),
                        ),
                        None => (vec![], None),
                    };
                    let mut c = self.cache.lock().unwrap();
                    c.insert(r.slug.clone(), GenreEntry { genres, id, t: now_ms() });
                    if let Ok(t) = serde_json::to_string(&*c) {
                        let _ = atomic_write(&self.file, &t);
                    }
                }
                Err(e) => {
                    eprintln!("[genres] {e}");
                    break;
                }
            }
        }
        let c = self.cache.lock().unwrap();
        reqs.iter().filter_map(|r| c.get(&r.slug).map(|e| (r.slug.clone(), e.clone()))).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::MemSecrets;

    fn tmp(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("a7-ev-{n}-{}-{}", now_ms(), std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn ev(id: &str, t: i64, ty: &str) -> Value {
        json!({"id": id, "t": t, "dev": "x-1111", "type": ty})
    }

    #[test]
    fn utc_month_and_file_names() {
        assert_eq!(month_of(0), "1970-01");
        assert_eq!(month_of(1_796_392_800_000), "2026-12"); // 2026-12-04
        assert_eq!(month_of(1_796_083_199_999), "2026-11"); // last ms of 2026-11-30 UTC
        assert_eq!(month_of(1_796_083_200_000), "2026-12");
        assert_eq!(month_of(951_782_400_000), "2000-02"); // leap year
        assert_eq!(month_of(-1), "1969-12");
        assert_eq!(local_name("2026-12"), "2026-12.jsonl");
        assert_eq!(remote_name("2026-12"), "anime-seven-events-2026-12.jsonl");
        assert_eq!(month_from_remote("anime-seven-events-2026-12.jsonl"), Some("2026-12".into()));
        assert_eq!(month_from_remote("anime-seven-events-README.md"), None);
        assert_eq!(month_from_remote("anime-seven-events-26-12.jsonl"), None);
        assert_eq!(month_from_remote("anime-seven-history.json"), None);
    }

    #[test]
    fn month_text_is_sorted_with_trailing_newline() {
        let t = month_text(&[ev("b", 5, "play"), ev("a", 5, "play"), ev("c", 1, "play")]);
        let ids: Vec<String> = parse_lines(&t).iter().map(|e| ev_id(e).to_string()).collect();
        assert_eq!(ids, vec!["c", "a", "b"]);
        assert!(t.ends_with('\n'));
        assert_eq!(month_text(&[]), "");
    }

    #[test]
    fn append_writes_jsonl_and_reloads_and_keeps_unknown_fields() {
        let d = tmp("append");
        let s = EventStore::new(&d);
        let e = s.append(&json!({"type": "watch", "slug": "a", "ep": 1, "sec": 60, "rate": 1.5, "future": {"x": [1]}, "t": 1_796_392_800_000i64})).unwrap();
        assert!(ev_id(&e).starts_with("d-") && ev_id(&e).contains("-1796392800000-"));
        assert_eq!(e["dev"].as_str().unwrap().len(), 6);
        assert!(d.join("events").join("2026-12.jsonl").exists());
        let s2 = EventStore::new(&d);
        let all = s2.all();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0]["future"], json!({"x": [1]}));
        assert_eq!(s2.info().dev, s.info().dev, "the install id is stable");
        assert!(s2.is_dirty());
        // ids are unique even within one millisecond
        let a = s2.append(&json!({"type": "play", "t": 5_000_000_000_000i64})).unwrap();
        let b = s2.append(&json!({"type": "play", "t": 5_000_000_000_000i64})).unwrap();
        assert_ne!(ev_id(&a), ev_id(&b));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn merge_is_a_union_by_id_sorted() {
        let d = tmp("merge");
        let s = EventStore::new(&d);
        assert!(s.merge(vec![ev("b", 20, "play"), ev("a", 10, "play"), ev("a", 10, "play")]));
        assert!(!s.merge(vec![ev("a", 10, "play")]), "same id again changes nothing");
        assert!(s.merge(vec![ev("c", 15, "play"), ev("b", 20, "play")]));
        let ids: Vec<String> = s.all().iter().map(|e| ev_id(e).to_string()).collect();
        assert_eq!(ids, vec!["a", "c", "b"]);
        // merged-in events are not "ours to push"
        assert!(!s.is_dirty());
        // reload gives the same
        let ids2: Vec<String> = EventStore::new(&d).all().iter().map(|e| ev_id(e).to_string()).collect();
        assert_eq!(ids2, ids);
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn clear_drops_older_everywhere_and_keeps_the_clear() {
        let d = tmp("clear");
        let s = EventStore::new(&d);
        let t0 = 1_790_000_000_000i64; // 2026-09
        s.append(&json!({"type": "watch", "slug": "a", "ep": 1, "sec": 10, "rate": 1, "t": t0}));
        s.append(&json!({"type": "play", "slug": "a", "ep": 1, "t": 1_796_392_800_000i64}));
        assert_eq!(s.all().len(), 2);
        let c = s.clear();
        let all = s.all();
        assert_eq!(all.len(), 1);
        assert_eq!(ev_type(&all[0]), "clear");
        assert!(!d.join("events").join("2026-09.jsonl").exists(), "an emptied month file is removed");
        // a remote device brings events older than the clear: dropped on merge
        assert!(s.merge(vec![ev("old", ev_t(&c) - 5, "watch"), ev("new", ev_t(&c) + 5, "watch")]));
        let ids: Vec<String> = s.all().iter().map(|e| ev_id(e).to_string()).collect();
        assert!(!ids.contains(&"old".to_string()) && ids.contains(&"new".to_string()));
        // another device receives the clear: its older events go
        let d2 = tmp("clear2");
        let s2 = EventStore::new(&d2);
        s2.merge(vec![ev("x", 100, "watch"), ev("y", ev_t(&c) + 1, "watch")]);
        s2.merge(vec![c.clone()]);
        let ids2: Vec<String> = s2.all().iter().map(|e| ev_id(e).to_string()).collect();
        assert_eq!(ids2.len(), 2);
        assert!(ids2.contains(&"y".to_string()));
        let _ = std::fs::remove_dir_all(d);
        let _ = std::fs::remove_dir_all(d2);
    }

    #[test]
    fn collect_off_logs_only_config_and_genre_set_and_survives_clear() {
        let d = tmp("collect");
        let s = EventStore::new(&d);
        assert!(s.collecting());
        assert!(s.append(&json!({"type": "config", "collect": false})).is_some());
        assert!(!s.collecting());
        assert!(s.append(&json!({"type": "watch", "slug": "a", "ep": 1, "sec": 5, "rate": 1})).is_none());
        assert!(s.append(&json!({"type": "genre_set", "slug": "a", "genres": ["ตลก"]})).is_some());
        assert!(s.append(&json!({"type": "clear"})).is_none(), "clear only through clear()");
        s.clear();
        assert!(!s.collecting(), "collect=false is re-issued after the clear");
        assert!(EventStore::new(&d).info().collect == false);
        assert!(s.append(&json!({"type": "config", "collect": true})).is_some());
        assert!(s.collecting());
        assert!(s.append(&json!({"type": "watch", "slug": "a", "ep": 1, "sec": 5, "rate": 1})).is_some());
        let _ = std::fs::remove_dir_all(d);
    }

    // ---- gist sync against an in-memory GitHub

    #[derive(Default)]
    struct FakeGh {
        /// the one gist: id + files (name -> content)
        gist: Mutex<Option<(String, BTreeMap<String, String>)>>,
        calls: Mutex<Vec<String>>,
        raw_reads: Mutex<usize>,
    }
    impl FakeGh {
        fn count(&self, p: &str) -> usize {
            self.calls.lock().unwrap().iter().filter(|c| c.starts_with(p)).count()
        }
        fn files_json(files: &BTreeMap<String, String>) -> Value {
            let mut o = Map::new();
            for (k, v) in files {
                o.insert(k.clone(), json!({"content": v, "size": v.len(), "truncated": false}));
            }
            Value::Object(o)
        }
    }
    impl Transport for FakeGh {
        fn gh<'a>(&'a self, method: &'a str, path: &'a str, _t: &'a str, body: Option<Value>) -> BoxFut<'a, Result<Value, String>> {
            Box::pin(async move {
                self.calls.lock().unwrap().push(format!("{method} {path}"));
                let mut g = self.gist.lock().unwrap();
                match (method, path) {
                    ("GET", "/gists?per_page=100") => Ok(match &*g {
                        Some((id, f)) => json!([{"id": id, "files": Self::files_json(f)}]),
                        None => json!([]),
                    }),
                    ("POST", "/gists") => {
                        let b = body.unwrap();
                        assert_eq!(b["public"], json!(false));
                        let mut f = BTreeMap::new();
                        for (k, v) in b["files"].as_object().unwrap() {
                            f.insert(k.clone(), v["content"].as_str().unwrap().to_string());
                        }
                        *g = Some(("gid1".into(), f));
                        Ok(json!({"id": "gid1"}))
                    }
                    ("GET", p) if p.starts_with("/gists/") => match &*g {
                        Some((id, f)) => Ok(json!({"id": id, "files": Self::files_json(f)})),
                        None => Err("GitHub 404".into()),
                    },
                    ("PATCH", p) if p.starts_with("/gists/") => {
                        let f = &mut g.as_mut().unwrap().1;
                        for (k, v) in body.unwrap()["files"].as_object().unwrap() {
                            if v.is_null() {
                                f.remove(k);
                            } else {
                                f.insert(k.clone(), v["content"].as_str().unwrap().to_string());
                            }
                        }
                        Ok(json!({}))
                    }
                    _ => Err(format!("unexpected {method} {path}")),
                }
            })
        }
        fn raw<'a>(&'a self, _u: &'a str) -> BoxFut<'a, Result<String, String>> {
            Box::pin(async {
                *self.raw_reads.lock().unwrap() += 1;
                Err("no raw".into())
            })
        }
    }

    fn rig(n: &str, gh: Arc<FakeGh>) -> (Arc<EventStore>, Arc<EventsSync>, Arc<MemSecrets>, PathBuf) {
        let d = tmp(n);
        let store = Arc::new(EventStore::new(&d));
        let sec = Arc::new(MemSecrets::default());
        sec.set_token(Some("tok"));
        let sync = EventsSync::with(store.clone(), sec.clone(), gh, Duration::from_secs(300), Duration::from_millis(10), false);
        (store, sync, sec, d)
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn first_sync_creates_a_secret_gist_with_readme_and_month_file() {
        let gh = Arc::new(FakeGh::default());
        let (s, sync, sec, d) = rig("create", gh.clone());
        s.append(&json!({"type": "watch", "slug": "a", "ep": 1, "sec": 60, "rate": 1}));
        sync.sync().await.unwrap();
        assert_eq!(sec.events_gist_id().as_deref(), Some("gid1"));
        let files = gh.gist.lock().unwrap().clone().unwrap().1;
        assert_eq!(files.get(README_FILE).map(|s| s.as_str()), Some(README));
        let month = month_of(now_ms());
        let remote = files.get(&remote_name(&month)).expect("month file on the gist");
        assert_eq!(parse_lines(remote).len(), 1);
        assert!(remote.ends_with('\n'));
        assert!(!s.is_dirty());
        // nothing dirty: a second sync only reads
        let patches = gh.count("PATCH");
        sync.sync().await.unwrap();
        assert_eq!(gh.count("PATCH"), patches);
        let _ = std::fs::remove_dir_all(d);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn finds_the_existing_gist_by_readme_and_unions_two_devices() {
        let gh = Arc::new(FakeGh::default());
        let (a, sa, _, da) = rig("dev-a", gh.clone());
        let (b, sb, secb, db) = rig("dev-b", gh.clone());
        let t = now_ms();
        a.append(&json!({"type": "play", "slug": "a", "ep": 1, "t": t}));
        sa.sync().await.unwrap();
        b.append(&json!({"type": "play", "slug": "b", "ep": 2, "t": t + 1}));
        sb.sync().await.unwrap(); // finds A's gist by README, pulls A's event, pushes the union
        assert_eq!(secb.events_gist_id().as_deref(), Some("gid1"));
        assert_eq!(gh.count("POST"), 1, "only one gist is ever created");
        assert_eq!(b.all().len(), 2);
        sa.sync().await.unwrap();
        assert_eq!(a.all().len(), 2);
        // unchanged size is not read again (no re-merge work): both stores equal
        let ia: Vec<String> = a.all().iter().map(|e| ev_id(e).to_string()).collect();
        let ib: Vec<String> = b.all().iter().map(|e| ev_id(e).to_string()).collect();
        assert_eq!(ia, ib);
        let _ = std::fs::remove_dir_all(da);
        let _ = std::fs::remove_dir_all(db);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn clear_deletes_older_remote_months_and_other_devices_follow() {
        let gh = Arc::new(FakeGh::default());
        let (a, sa, _, da) = rig("clr-a", gh.clone());
        let (b, sb, _, db) = rig("clr-b", gh.clone());
        let old = 1_790_000_000_000i64; // 2026-09
        a.append(&json!({"type": "watch", "slug": "a", "ep": 1, "sec": 30, "rate": 1, "t": old}));
        a.append(&json!({"type": "watch", "slug": "a", "ep": 2, "sec": 30, "rate": 1}));
        sa.sync().await.unwrap();
        sb.sync().await.unwrap();
        assert_eq!(b.all().len(), 2);
        tokio::time::sleep(Duration::from_millis(5)).await;
        a.clear();
        sa.sync().await.unwrap();
        let files = gh.gist.lock().unwrap().clone().unwrap().1;
        assert!(!files.contains_key(&remote_name("2026-09")), "older month file deleted on the gist");
        assert!(files.contains_key(&remote_name(&month_of(now_ms()))));
        sb.sync().await.unwrap();
        let types: Vec<String> = b.all().iter().map(|e| ev_type(e).to_string()).collect();
        assert_eq!(types, vec!["clear"], "device B dropped its older events after seeing the clear");
        assert!(a.info().dirty == false);
        let _ = std::fs::remove_dir_all(da);
        let _ = std::fs::remove_dir_all(db);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn no_token_or_disabled_means_local_only() {
        let gh = Arc::new(FakeGh::default());
        let d = tmp("off");
        let store = Arc::new(EventStore::new(&d));
        let sec = Arc::new(MemSecrets::default());
        let sync = EventsSync::with(store.clone(), sec.clone(), gh.clone(), Duration::from_secs(1), Duration::from_millis(1), false);
        store.append(&json!({"type": "play", "slug": "a", "ep": 1}));
        sync.sync().await.unwrap();
        assert!(gh.calls.lock().unwrap().is_empty());
        sec.set_token(Some("t"));
        let off = EventsSync::with(store, sec, gh.clone(), Duration::from_secs(1), Duration::from_millis(1), true);
        off.sync().await.unwrap();
        assert!(gh.calls.lock().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(d);
    }

    // ---- genres

    struct FakeAni {
        calls: Mutex<Vec<String>>,
        fail: Mutex<bool>,
    }
    impl AniNet for FakeAni {
        fn media<'a>(&'a self, q: &'a str) -> BoxFut<'a, Result<Option<Value>, String>> {
            Box::pin(async move {
                self.calls.lock().unwrap().push(q.to_string());
                if *self.fail.lock().unwrap() {
                    return Err("AniList 500".into());
                }
                Ok(match q {
                    "Frieren" => Some(json!({"id": 154587, "genres": ["Adventure", "Drama", "Fantasy"]})),
                    _ => None,
                })
            })
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn genres_cache_hits_misses_and_errors() {
        let d = tmp("genres");
        let f = d.join("genres-cache.json");
        let ani = Arc::new(FakeAni { calls: Mutex::new(vec![]), fail: Mutex::new(false) });
        let g = Genres::new(f.clone(), ani.clone(), Duration::ZERO);
        let reqs = vec![GenreReq { slug: "frieren".into(), q: "Frieren".into() }, GenreReq { slug: "nope".into(), q: "Nothing".into() }, GenreReq { slug: "empty".into(), q: "  ".into() }];
        let r = g.fetch(reqs.clone()).await;
        assert_eq!(r["frieren"].genres, vec!["Adventure", "Drama", "Fantasy"]);
        assert_eq!(r["frieren"].id, Some(154587));
        assert!(r["nope"].genres.is_empty(), "a miss is cached as an empty list");
        assert!(!r.contains_key("empty"), "an empty title is never looked up");
        assert_eq!(ani.calls.lock().unwrap().len(), 2);
        // cached: no new requests, also after a reload from disk
        let g2 = Genres::new(f.clone(), ani.clone(), Duration::ZERO);
        g2.fetch(reqs.clone()).await;
        assert_eq!(ani.calls.lock().unwrap().len(), 2);
        // an expired miss is asked again; an error is not cached
        {
            let mut c = g2.cache.lock().unwrap();
            c.get_mut("nope").unwrap().t = now_ms() - MISS_TTL_MS - 1;
        }
        *ani.fail.lock().unwrap() = true;
        let r = g2.fetch(reqs.clone()).await;
        assert_eq!(ani.calls.lock().unwrap().len(), 3);
        assert!(r["nope"].t < now_ms() - MISS_TTL_MS, "failed request left the old entry alone");
        *ani.fail.lock().unwrap() = false;
        let r = g2.fetch(reqs).await;
        assert!(r["nope"].t > now_ms() - 5000);
        let _ = std::fs::remove_dir_all(d);
    }
}
