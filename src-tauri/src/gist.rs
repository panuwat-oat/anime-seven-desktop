//! GitHub secret-gist sync, port of sync/GistSync.kt (syncPull / syncPush / saveSyncToken / schedulePush).
use crate::history::{self as H};
use crate::store::{now_ms, HistoryStore, Secrets};
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::async_runtime::JoinHandle;

pub const API: &str = "https://api.github.com";
pub const GIST_FILE: &str = "anime-seven-history.json";
pub const DESCRIPTION: &str = "anime-seven-helper history";
pub const THROTTLE: Duration = Duration::from_secs(30);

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
    http: reqwest::Client,
    api: String,
    throttle: Duration,
    lock: tokio::sync::Mutex<()>,
    timer: Mutex<Option<JoinHandle<()>>>,
    state: Mutex<SyncState>,
    listener: Mutex<Option<StateListener>>,
}

impl GistSync {
    pub fn new(store: Arc<HistoryStore>, secrets: Arc<dyn Secrets>, http: reqwest::Client) -> Arc<Self> {
        Self::with(store, secrets, http, API.to_string(), THROTTLE)
    }

    pub fn with(store: Arc<HistoryStore>, secrets: Arc<dyn Secrets>, http: reqwest::Client, api: String, throttle: Duration) -> Arc<Self> {
        let st = if secrets.token().is_some() && secrets.gist_id().is_some() { SyncState::Idle { last_sync_ms: 0 } } else { SyncState::Off };
        Arc::new(GistSync {
            store,
            secrets,
            http,
            api,
            throttle,
            lock: tokio::sync::Mutex::new(()),
            timer: Mutex::new(None),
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
        if let Some(t) = self.timer.lock().unwrap().take() {
            t.abort();
        }
        self.secrets.clear();
        self.set_state(SyncState::Off);
    }

    pub async fn pull(self: &Arc<Self>) -> Result<(), String> {
        if self.secrets.gist_id().is_none() {
            return Ok(());
        }
        let _g = self.lock.lock().await;
        self.tracked(self.pull_locked()).await
    }

    /// Pull first (do not clobber another device), then PATCH the merged history.
    pub async fn push(self: &Arc<Self>) -> Result<(), String> {
        if self.secrets.gist_id().is_none() {
            return Ok(());
        }
        let _g = self.lock.lock().await;
        self.tracked(self.push_locked()).await
    }

    /// Throttled push (30 s) while watching; now = immediately (episode end / delete / skip change).
    pub fn schedule_push(self: &Arc<Self>, now: bool) {
        if self.secrets.gist_id().is_none() {
            return;
        }
        let mut t = self.timer.lock().unwrap();
        if now {
            if let Some(h) = t.take() {
                h.abort();
            }
        } else if t.as_ref().map(|h| !h.inner().is_finished()).unwrap_or(false) {
            return;
        }
        let me = self.clone();
        let delay = if now { Duration::ZERO } else { self.throttle };
        *t = Some(tauri::async_runtime::spawn(async move {
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
            let _ = me.push().await; // failure is reflected in state; next change retries
        }));
    }

    // ---- internals (callers hold `lock`) ----

    async fn pull_locked(&self) -> Result<(), String> {
        let Some(id) = self.secrets.gist_id() else { return Ok(()) };
        let gist = self.gh("GET", &format!("/gists/{id}"), None).await?;
        let Some(f) = gist.get("files").and_then(|f| f.get(GIST_FILE)) else { return Ok(()) };
        let mut content = f.get("content").and_then(|c| c.as_str()).map(|s| s.to_string());
        if f.get("truncated").and_then(|t| t.as_bool()) == Some(true) {
            if let Some(raw) = f.get("raw_url").and_then(|u| u.as_str()) {
                content = Some(self.fetch_raw(raw).await?);
            }
        }
        let Some(content) = content.filter(|c| !c.is_empty()) else { return Ok(()) };
        let remote = H::parse_history(&content).map_err(|_| "Gist content is not valid JSON".to_string())?;
        self.store.replace_all(H::merge_hist(&self.store.snapshot(), &remote));
        Ok(())
    }

    async fn push_locked(&self) -> Result<(), String> {
        self.pull_locked().await?;
        let Some(id) = self.secrets.gist_id() else { return Ok(()) };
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
    }

    /// raw_url of a truncated file: fetched without the Authorization header.
    async fn fetch_raw(&self, url: &str) -> Result<String, String> {
        let resp = self.http.get(url).header("User-Agent", "anime-seven-desktop").send().await.map_err(|_| "เน็ตต่อ GitHub ไม่ได้".to_string())?;
        if !resp.status().is_success() {
            return Err(format!("GitHub raw {}", resp.status().as_u16()));
        }
        resp.text().await.map_err(|_| "เน็ตต่อ GitHub ไม่ได้".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::MemSecrets;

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
}
