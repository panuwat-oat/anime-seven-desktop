//! GitHub secret-gist sync, port of sync/GistSync.kt (syncPull / syncPush / saveSyncToken / schedulePush).
use crate::history::{self as H};
use crate::store::{now_ms, HistoryStore, Secrets};
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::future::Future;
use std::pin::Pin;
use std::time::Duration;
use tauri::async_runtime::JoinHandle;

pub const API: &str = "https://api.github.com";
pub const GIST_FILE: &str = "anime-seven-history.json";
pub const DESCRIPTION: &str = "anime-seven-helper history";
pub const THROTTLE: Duration = Duration::from_secs(30);
/// "Immediate" pushes (episode end, delete, skip change) wait this long so a burst of them collapses into one PATCH.
pub const IMMEDIATE_DELAY: Duration = Duration::from_millis(800);
/// Set A7_NO_SYNC=1 to make the app never touch GitHub (state stays Off, credentials are left alone).
pub const NO_SYNC_ENV: &str = "A7_NO_SYNC";

pub fn sync_disabled_by_env() -> bool {
    std::env::var(NO_SYNC_ENV).map(|v| !v.is_empty() && v != "0").unwrap_or(false)
}

pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// The GitHub HTTP surface; replaced by a mock in tests.
pub trait Transport: Send + Sync {
    fn gh<'a>(&'a self, method: &'a str, path: &'a str, token: &'a str, body: Option<Value>) -> BoxFut<'a, Result<Value, String>>;
    /// raw_url of a truncated file: fetched without the Authorization header.
    fn raw<'a>(&'a self, url: &'a str) -> BoxFut<'a, Result<String, String>>;
}

pub struct HttpTransport {
    http: reqwest::Client,
    api: String,
}

impl HttpTransport {
    pub fn new(http: reqwest::Client, api: String) -> Self {
        HttpTransport { http, api }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind")]
pub enum SyncState {
    Off,
    #[serde(rename_all = "camelCase")]
    Idle { last_sync_ms: i64 },
    Syncing,
    Error { message: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectResult {
    pub found: bool,
    pub series_count: usize,
}

type StateListener = Arc<dyn Fn(&SyncState) + Send + Sync>;

pub struct GistSync {
    store: Arc<HistoryStore>,
    secrets: Arc<dyn Secrets>,
    net: Arc<dyn Transport>,
    throttle: Duration,
    immediate: Duration,
    disabled: bool,
    lock: tokio::sync::Mutex<()>,
    /// (generation, task) of the armed push timer; cleared by the task itself right before it pushes.
    timer: Mutex<(u64, Option<JoinHandle<()>>)>,
    state: Mutex<SyncState>,
    listener: Mutex<Option<StateListener>>,
}

impl GistSync {
    pub fn new(store: Arc<HistoryStore>, secrets: Arc<dyn Secrets>, http: reqwest::Client) -> Arc<Self> {
        let net = Arc::new(HttpTransport::new(http, API.to_string()));
        Self::with(store, secrets, net, THROTTLE, IMMEDIATE_DELAY, sync_disabled_by_env())
    }

    pub fn with(
        store: Arc<HistoryStore>,
        secrets: Arc<dyn Secrets>,
        net: Arc<dyn Transport>,
        throttle: Duration,
        immediate: Duration,
        disabled: bool,
    ) -> Arc<Self> {
        // disabled: never even read the credential store
        let st = if !disabled && secrets.token().is_some() && secrets.gist_id().is_some() { SyncState::Idle { last_sync_ms: 0 } } else { SyncState::Off };
        Arc::new(GistSync {
            store,
            secrets,
            net,
            throttle,
            immediate,
            disabled,
            lock: tokio::sync::Mutex::new(()),
            timer: Mutex::new((0, None)),
            state: Mutex::new(st),
            listener: Mutex::new(None),
        })
    }

    pub fn set_listener(&self, l: StateListener) {
        *self.listener.lock().unwrap() = Some(l);
    }
    pub fn state(&self) -> SyncState {
        self.state.lock().unwrap().clone()
    }
    fn set_state(&self, s: SyncState) {
        *self.state.lock().unwrap() = s.clone();
        if let Some(l) = self.listener.lock().unwrap().clone() {
            l(&s);
        }
    }

    /// Save token, find (or create) the gist, then pull+push.
    pub async fn connect(self: &Arc<Self>, token: &str) -> Result<ConnectResult, String> {
        if self.disabled {
            return Err("ซิงก์ปิดอยู่ (A7_NO_SYNC)".into());
        }
        let t = token.trim();
        if t.is_empty() {
            self.disconnect();
            return Ok(ConnectResult { found: false, series_count: 0 });
        }
        let _g = self.lock.lock().await;
        self.tracked(async {
            self.secrets.set_token(Some(t));
            self.secrets.set_gist_id(None);
            let list = self.gh("GET", "/gists?per_page=100", None).await?;
            let existing = list
                .as_array()
                .and_then(|a| a.iter().find(|g| g.get("files").and_then(|f| f.get(GIST_FILE)).is_some()).cloned());
            let gist = match &existing {
                Some(g) => g.clone(),
                None => {
                    self.gh("POST", "/gists", Some(json!({"description": DESCRIPTION, "public": false, "files": self.file_body()}))).await?
                }
            };
            let id = gist.get("id").and_then(|i| i.as_str()).filter(|s| !s.is_empty()).ok_or("GitHub response has no gist id")?.to_string();
            self.secrets.set_gist_id(Some(&id));
            self.push_locked().await?;
            let live = self.store.snapshot().values().filter(|r| r.as_object().map(|o| !H::is_deleted(o)).unwrap_or(false)).count();
            Ok(ConnectResult { found: existing.is_some(), series_count: live })
        })
        .await
    }

    pub fn disconnect(&self) {
        if self.disabled {
            return; // never clear the real credentials from a no-sync run
        }
        if let Some(t) = self.timer.lock().unwrap().1.take() {
            t.abort();
        }
        self.secrets.clear();
        self.set_state(SyncState::Off);
    }

    pub async fn pull(self: &Arc<Self>) -> Result<(), String> {
        if self.disabled || self.secrets.gist_id().is_none() {
            return Ok(());
        }
        let _g = self.lock.lock().await;
        self.tracked(async { self.pull_locked().await.map(|_| ()) }).await
    }

    /// Pull first (do not clobber another device), then PATCH the merged history.
    pub async fn push(self: &Arc<Self>) -> Result<(), String> {
        if self.disabled || self.secrets.gist_id().is_none() {
            return Ok(());
        }
        let _g = self.lock.lock().await;
        self.tracked(self.push_locked()).await
    }

    /// Mark dirty and schedule a push. Throttled (`now` = false): one push per 30 s window, every change made
    /// meanwhile is coalesced into it. `now` = episode end / delete / skip change: replaces the pending timer
    /// with a short one (so a burst of immediate events is still one PATCH). The timer slot is emptied by the
    /// task itself before it pushes, so changes made during a push arm the next window instead of being lost,
    /// and a push in flight is never aborted.
    pub fn schedule_push(self: &Arc<Self>, now: bool) {
        if self.disabled || self.secrets.gist_id().is_none() {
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
        let delay = if now { self.immediate } else { self.throttle };
        t.1 = Some(tauri::async_runtime::spawn(async move {
            tokio::time::sleep(delay).await;
            {
                let mut t = me.timer.lock().unwrap();
                if t.0 == gen {
                    t.1 = None;
                }
            }
            let _ = me.push().await; // failure is reflected in state; next change retries
        }));
    }

    // ---- internals (callers hold `lock`) ----

    /// Fetch + merge into the store (which does not trigger a push). Returns what the gist held, if anything.
    async fn pull_locked(&self) -> Result<Option<H::History>, String> {
        let Some(id) = self.secrets.gist_id() else { return Ok(None) };
        let gist = self.gh("GET", &format!("/gists/{id}"), None).await?;
        let Some(f) = gist.get("files").and_then(|f| f.get(GIST_FILE)) else { return Ok(None) };
        let mut content = f.get("content").and_then(|c| c.as_str()).map(|s| s.to_string());
        if f.get("truncated").and_then(|t| t.as_bool()) == Some(true) {
            if let Some(raw) = f.get("raw_url").and_then(|u| u.as_str()) {
                content = Some(self.fetch_raw(raw).await?);
            }
        }
        let Some(content) = content.filter(|c| !c.is_empty()) else { return Ok(None) };
        let remote = H::parse_history(&content).map_err(|_| "Gist content is not valid JSON".to_string())?;
        self.store.replace_all(H::merge_hist(&self.store.snapshot(), &remote));
        Ok(Some(remote))
    }

    async fn push_locked(&self) -> Result<(), String> {
        let remote = self.pull_locked().await?;
        let Some(id) = self.secrets.gist_id() else { return Ok(()) };
        if remote.as_ref() == Some(&self.store.snapshot()) {
            return Ok(()); // the gist already holds exactly this: no revision
        }
        self.gh("PATCH", &format!("/gists/{id}"), Some(json!({"files": self.file_body()}))).await?;
        Ok(())
    }

    fn file_body(&self) -> Value {
        json!({ GIST_FILE: {"content": H::history_to_string(&self.store.snapshot())} })
    }

    async fn tracked<T>(&self, f: impl std::future::Future<Output = Result<T, String>>) -> Result<T, String> {
        self.set_state(SyncState::Syncing);
        match f.await {
            Ok(v) => {
                self.set_state(SyncState::Idle { last_sync_ms: now_ms() });
                Ok(v)
            }
            Err(e) => {
                self.set_state(SyncState::Error { message: e.clone() });
                Err(e)
            }
        }
    }

    async fn gh(&self, method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
        let token = self.secrets.token().ok_or("No GitHub token")?;
        self.net.gh(method, path, &token, body).await
    }

    async fn fetch_raw(&self, url: &str) -> Result<String, String> {
        self.net.raw(url).await
    }
}

impl Transport for HttpTransport {
    fn gh<'a>(&'a self, method: &'a str, path: &'a str, token: &'a str, body: Option<Value>) -> BoxFut<'a, Result<Value, String>> {
        Box::pin(async move {
            let m = reqwest::Method::from_bytes(method.as_bytes()).unwrap();
            let mut rb = self
                .http
                .request(m, format!("{}{}", self.api, path))
                .header("Authorization", format!("Bearer {token}"))
                .header("Accept", "application/vnd.github+json")
                .header("X-GitHub-Api-Version", "2022-11-28")
                .header("User-Agent", "anime-seven-desktop");
            if let Some(b) = body {
                rb = rb.header("Content-Type", "application/json; charset=utf-8").body(b.to_string());
            }
            let resp = rb.send().await.map_err(|_| "เน็ตต่อ GitHub ไม่ได้".to_string())?;
            let status = resp.status();
            let text = resp.text().await.map_err(|_| "เน็ตต่อ GitHub ไม่ได้".to_string())?;
            if !status.is_success() {
                let msg = serde_json::from_str::<Value>(&text).ok().and_then(|v| v.get("message").and_then(|m| m.as_str()).map(|s| s.to_string()));
                return Err(format!("GitHub {}{}", status.as_u16(), msg.map(|m| format!(": {m}")).unwrap_or_default()));
            }
            if text.is_empty() {
                return Ok(json!({}));
            }
            serde_json::from_str(&text).map_err(|e| format!("GitHub response: {e}"))
        })
    }

    fn raw<'a>(&'a self, url: &'a str) -> BoxFut<'a, Result<String, String>> {
        Box::pin(async move {
            let resp = self.http.get(url).header("User-Agent", "anime-seven-desktop").send().await.map_err(|_| "เน็ตต่อ GitHub ไม่ได้".to_string())?;
            if !resp.status().is_success() {
                return Err(format!("GitHub raw {}", resp.status().as_u16()));
            }
            resp.text().await.map_err(|_| "เน็ตต่อ GitHub ไม่ได้".to_string())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::MemSecrets;
    use std::path::PathBuf;

    #[test]
    fn state_json_shape_matches_contract() {
        assert_eq!(serde_json::to_string(&SyncState::Off).unwrap(), r#"{"kind":"Off"}"#);
        assert_eq!(serde_json::to_string(&SyncState::Idle { last_sync_ms: 5 }).unwrap(), r#"{"kind":"Idle","lastSyncMs":5}"#);
        assert_eq!(serde_json::to_string(&SyncState::Error { message: "x".into() }).unwrap(), r#"{"kind":"Error","message":"x"}"#);
    }

    #[test]
    fn starts_off_without_credentials() {
        let dir = std::env::temp_dir().join(format!("a7-gist-{}", now_ms()));
        let store = Arc::new(HistoryStore::new(dir.join("h.json")));
        let s = Arc::new(MemSecrets::default());
        let g = GistSync::new(store.clone(), s.clone(), reqwest::Client::new());
        assert_eq!(g.state(), SyncState::Off);
        s.set_token(Some("t"));
        s.set_gist_id(Some("g"));
        assert_eq!(GistSync::new(store, s, reqwest::Client::new()).state(), SyncState::Idle { last_sync_ms: 0 });
        let _ = std::fs::remove_dir_all(dir);
    }

    // ---- push throttling / coalescing, against a mock GitHub ----

    #[derive(Default)]
    struct MockGh {
        calls: Mutex<Vec<String>>,
        content: Mutex<Option<String>>,
    }
    impl MockGh {
        fn count(&self, m: &str) -> usize {
            self.calls.lock().unwrap().iter().filter(|c| c.starts_with(m)).count()
        }
    }
    impl Transport for MockGh {
        fn gh<'a>(&'a self, method: &'a str, path: &'a str, _t: &'a str, body: Option<Value>) -> BoxFut<'a, Result<Value, String>> {
            Box::pin(async move {
                self.calls.lock().unwrap().push(format!("{method} {path}"));
                if method == "PATCH" {
                    let c = body.unwrap()["files"][GIST_FILE]["content"].as_str().unwrap().to_string();
                    *self.content.lock().unwrap() = Some(c);
                    return Ok(json!({}));
                }
                match self.content.lock().unwrap().clone() {
                    Some(c) => Ok(json!({"files": {GIST_FILE: {"content": c}}})),
                    None => Ok(json!({"files": {}})),
                }
            })
        }
        fn raw<'a>(&'a self, _u: &'a str) -> BoxFut<'a, Result<String, String>> {
            Box::pin(async { Err("no raw".into()) })
        }
    }

    const THR: Duration = Duration::from_millis(300);
    const IMM: Duration = Duration::from_millis(40);

    /// Same wiring as lib.rs: store change -> schedule_push.
    fn rig(disabled: bool) -> (Arc<HistoryStore>, Arc<GistSync>, Arc<MockGh>, Arc<MemSecrets>, PathBuf) {
        let dir = std::env::temp_dir().join(format!("a7-gist-{}-{}", now_ms(), std::thread::current().name().unwrap_or("t").replace("::", "_")));
        let store = Arc::new(HistoryStore::new(dir.join("h.json")));
        let sec = Arc::new(MemSecrets::default());
        sec.set_token(Some("tok"));
        sec.set_gist_id(Some("gid"));
        let net = Arc::new(MockGh::default());
        let g = GistSync::with(store.clone(), sec.clone(), net.clone(), THR, IMM, disabled);
        let gc = g.clone();
        store.set_listener(Arc::new(move |_h, push| {
            if let Some(now) = push {
                gc.schedule_push(now);
            }
        }));
        (store, g, net, sec, dir)
    }

    fn patch(ep: i64, pos: i64) -> serde_json::Map<String, Value> {
        let mut p = serde_json::Map::new();
        p.insert("ep".into(), json!(ep));
        p.insert("pos".into(), json!(pos));
        p
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn progress_updates_coalesce_into_one_push_per_window() {
        let (store, _g, net, _s, dir) = rig(false);
        // 20 progress saves (what 100 s of playback would do) land inside one 300 ms throttle window
        for i in 0..20 {
            store.update("a", &patch(1, i * 5), false);
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(net.count("PATCH"), 0, "nothing is pushed before the window ends");
        tokio::time::sleep(THR + Duration::from_millis(250)).await;
        assert_eq!(net.count("PATCH"), 1, "all changes coalesced into one PATCH");
        let sent: Value = serde_json::from_str(net.content.lock().unwrap().as_ref().unwrap()).unwrap();
        assert_eq!(sent["a"]["pos"], json!(95), "the PATCH carries the latest state");
        // a change made after the push starts the next window
        store.update("a", &patch(1, 200), false);
        tokio::time::sleep(THR + Duration::from_millis(250)).await;
        assert_eq!(net.count("PATCH"), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn immediate_events_in_a_burst_make_one_push() {
        let (store, _g, net, _s, dir) = rig(false);
        store.update("a", &patch(1, 10), false);
        store.set_skip("a", Some(100.0), None);
        store.set_skip("a", None, Some(80.0));
        store.delete("a");
        tokio::time::sleep(IMM + Duration::from_millis(250)).await;
        assert_eq!(net.count("PATCH"), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn pull_and_merge_do_not_trigger_a_push() {
        let (store, g, net, _s, dir) = rig(false);
        // the gist holds another device's newer record; pulling merges it into the store
        let mut remote = H::History::new();
        remote.insert("b".into(), json!({"title": "B", "ep": 3, "pos": 7, "updated": now_ms() + 1000}));
        *net.content.lock().unwrap() = Some(H::history_to_string(&remote));
        g.pull().await.unwrap();
        assert!(store.snapshot().contains_key("b"), "merge applied");
        tokio::time::sleep(THR + IMM + Duration::from_millis(300)).await;
        assert_eq!(net.count("PATCH"), 0, "merge must not schedule a push (no pull -> merge -> push loop)");
        assert_eq!(net.count("GET"), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn push_skips_patch_when_gist_already_matches() {
        let (store, g, net, _s, dir) = rig(false);
        store.update("a", &patch(1, 10), false); // arms a timer; we push by hand first
        *net.content.lock().unwrap() = Some(H::history_to_string(&store.snapshot()));
        g.push().await.unwrap();
        assert_eq!(net.count("GET"), 1);
        assert_eq!(net.count("PATCH"), 0, "identical content: no gist revision");
        tokio::time::sleep(THR + Duration::from_millis(300)).await; // the armed timer also finds nothing to send
        assert_eq!(net.count("PATCH"), 0);
        // different content does PATCH
        store.update("a", &patch(1, 20), false);
        g.push().await.unwrap();
        assert_eq!(net.count("PATCH"), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a7_no_sync_never_calls_github_nor_touches_credentials() {
        let (store, g, net, sec, dir) = rig(true);
        assert_eq!(g.state(), SyncState::Off);
        store.update("a", &patch(1, 10), true);
        store.delete("a");
        assert!(g.pull().await.is_ok());
        assert!(g.push().await.is_ok());
        assert!(g.connect("anything").await.is_err());
        g.disconnect();
        tokio::time::sleep(THR + Duration::from_millis(200)).await;
        assert!(net.calls.lock().unwrap().is_empty(), "no GitHub traffic at all");
        assert_eq!(sec.token().as_deref(), Some("tok"), "credentials untouched");
        assert_eq!(sec.gist_id().as_deref(), Some("gid"));
        assert_eq!(g.state(), SyncState::Off);
        let _ = std::fs::remove_dir_all(dir);
    }
}
