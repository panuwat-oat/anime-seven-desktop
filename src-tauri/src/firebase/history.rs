//! History over Firebase RTDB REST: PATCH only the slugs that are ahead of the server, SSE for live changes from
//! other devices. Port of FirebaseSync.kt; same state/backoff patterns as `gist::GistSync`.
use super::rest::{Rest, JSON};
use super::{config, real_sleeper, slug, FbErr, Sleeper, NO_NETWORK};
use crate::firebase::auth::FirebaseAuth;
use crate::gist::{StateListener, SyncState, IMMEDIATE_DELAY};
use crate::history::{self as H, History};
use crate::store::{now_ms, HistoryStore};
use serde_json::{Map, Value};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::async_runtime::JoinHandle;

/// One push per window while editing; every change made meanwhile is coalesced into it.
pub const THROTTLE: Duration = Duration::from_secs(15);
const RECONNECT: Duration = Duration::from_secs(5);
const QUICK_RETRY: Duration = Duration::from_secs(5);
const BACKOFF_MAX: Duration = Duration::from_secs(60);
const SHOW_ERROR_AFTER: u32 = 2;
const MAX_REPUSH: usize = 2;

enum Round {
    /// Signed out: nothing to keep in sync.
    Stop,
    /// The token expired under the stream: refresh and open it again at once.
    Reopen,
    Ended,
}

pub struct FirebaseSync {
    store: Arc<HistoryStore>,
    auth: Arc<FirebaseAuth>,
    rest: Arc<dyn Rest>,
    throttle: Duration,
    immediate: Duration,
    sleep: Sleeper,
    lock: tokio::sync::Mutex<()>,
    timer: Mutex<(u64, Option<JoinHandle<()>>)>,
    /// What the server held as far as we know (last GET, our own PATCHes, live events). None = never read.
    known: Mutex<Option<History>>,
    /// A local change has not reached Firebase yet.
    dirty: AtomicBool,
    pull_fails: AtomicU32,
    push_fails: AtomicU32,
    /// Stream attempts that never delivered data; a successful pull must not reset it (else a dead stream re-GETs the history every 5 s).
    stream_fails: AtomicU32,
    last_sync: AtomicI64,
    state: Mutex<SyncState>,
    listener: Mutex<Option<StateListener>>,
}

fn ahead_one(slug: &str, rec: &Value, server: &History) -> bool {
    let mut one = History::new();
    one.insert(slug.to_string(), rec.clone());
    H::is_ahead(&one, server)
}

/// Server children -> records (keys decoded, non-objects skipped).
fn records(o: &Map<String, Value>) -> History {
    o.iter().filter(|(_, v)| v.is_object()).map(|(k, v)| (slug::decode(k), v.clone())).collect()
}

impl FirebaseSync {
    pub fn new(store: Arc<HistoryStore>, auth: Arc<FirebaseAuth>, rest: Arc<dyn Rest>) -> Arc<Self> {
        Self::with(store, auth, rest, THROTTLE, IMMEDIATE_DELAY, real_sleeper())
    }

    pub fn with(store: Arc<HistoryStore>, auth: Arc<FirebaseAuth>, rest: Arc<dyn Rest>, throttle: Duration, immediate: Duration, sleep: Sleeper) -> Arc<Self> {
        let st = if auth.signed_in() { SyncState::Idle { last_sync_ms: 0 } } else { SyncState::Off };
        Arc::new(FirebaseSync {
            store,
            auth,
            rest,
            throttle,
            immediate,
            sleep,
            lock: tokio::sync::Mutex::new(()),
            timer: Mutex::new((0, None)),
            known: Mutex::new(None),
            dirty: AtomicBool::new(false),
            pull_fails: AtomicU32::new(0),
            push_fails: AtomicU32::new(0),
            stream_fails: AtomicU32::new(0),
            last_sync: AtomicI64::new(0),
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

    /// A local change is still waiting to be sent.
    pub fn is_dirty(&self) -> bool {
        self.dirty.load(Ordering::SeqCst)
    }

    /// Sign-out: forget everything about the account (the next sign-in may be another one).
    pub fn reset(&self) {
        if let Some(h) = self.timer.lock().unwrap().1.take() {
            h.abort();
        }
        *self.known.lock().unwrap() = None;
        self.dirty.store(false, Ordering::SeqCst);
        for f in [&self.pull_fails, &self.push_fails, &self.stream_fails] {
            f.store(0, Ordering::SeqCst);
        }
        self.set_state(SyncState::Off);
    }

    /// Fresh sign-in: the header state follows the account again.
    pub fn signed_in_changed(&self) {
        *self.known.lock().unwrap() = None;
        for f in [&self.pull_fails, &self.push_fails, &self.stream_fails] {
            f.store(0, Ordering::SeqCst);
        }
        self.set_state(if self.auth.signed_in() { SyncState::Idle { last_sync_ms: self.last_sync.load(Ordering::SeqCst) } } else { SyncState::Off });
    }

    pub async fn pull(self: &Arc<Self>) -> Result<(), FbErr> {
        if self.auth.uid().is_none() {
            return Ok(());
        }
        let remote = {
            let _g = self.lock.lock().await;
            self.tracked(true, false, self.pull_locked()).await?
        };
        // Firebase answers again: send what failed to go out
        if self.push_fails.load(Ordering::SeqCst) > 0 {
            self.schedule_push(true);
            return Ok(());
        }
        if H::is_ahead(&self.store.snapshot(), &remote) {
            self.schedule_push(false);
        }
        Ok(())
    }

    pub async fn push(self: &Arc<Self>) -> Result<(), FbErr> {
        self.push_with(true).await
    }

    /// The user asked for it: pull + push, with "syncing" and any error shown at once.
    pub async fn sync_now(self: &Arc<Self>) -> Result<(), FbErr> {
        self.push_with(false).await
    }

    /// Migration: read the server first, then send every slug that is ahead of it.
    pub async fn push_all(self: &Arc<Self>) -> Result<(), FbErr> {
        if self.auth.uid().is_none() {
            return Ok(());
        }
        let _g = self.lock.lock().await;
        self.tracked(false, true, async {
            *self.known.lock().unwrap() = None;
            self.push_locked().await
        })
        .await
    }

    async fn push_with(self: &Arc<Self>, quiet: bool) -> Result<(), FbErr> {
        if self.auth.uid().is_none() {
            return Ok(());
        }
        let _g = self.lock.lock().await;
        self.dirty.store(false, Ordering::SeqCst); // a change made from here on sets it again
        let r = self.tracked(quiet, true, self.push_locked()).await;
        if r.is_err() {
            self.dirty.store(true, Ordering::SeqCst);
        }
        r
    }

    /// Mark dirty and schedule a push: throttled (`now` = false, longer while Firebase fails) or shortly (`now` = episode end /
    /// delete / skip change, replacing a pending timer so a burst is one PATCH). The timer slot is emptied by the task itself
    /// before it pushes, so a push in flight is never aborted and changes made during it arm the next window.
    pub fn schedule_push(self: &Arc<Self>, now: bool) {
        if self.auth.uid().is_none() {
            return;
        }
        self.dirty.store(true, Ordering::SeqCst);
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
        let delay = if now { self.immediate } else { self.backoff(self.throttle, self.failures()) };
        t.1 = Some(tauri::async_runtime::spawn(async move {
            (me.sleep)(delay).await;
            {
                let mut t = me.timer.lock().unwrap();
                if t.0 == gen {
                    t.1 = None;
                }
            }
            match me.push().await {
                Err(e) if e.revoked => {} // wait for a new sign-in, do not loop
                Err(_) => me.schedule_push(false),
                Ok(()) => {}
            }
        }));
    }

    /// Pulls, then keeps a stream open for other devices' changes until cancelled (run while the app is on screen).
    /// Returns by itself only when signed out or the sign-in was revoked.
    pub async fn live_loop(self: &Arc<Self>) {
        for f in [&self.pull_fails, &self.push_fails, &self.stream_fails] {
            f.store(0, Ordering::SeqCst);
        }
        if matches!(self.state(), SyncState::Error { .. }) {
            self.set_state(if self.auth.signed_in() { SyncState::Idle { last_sync_ms: self.last_sync.load(Ordering::SeqCst) } } else { SyncState::Off });
        }
        let mut force = false;
        loop {
            let (mut tried, mut opened) = (false, false);
            match self.stream_round(&mut force, &mut tried, &mut opened).await {
                Ok(Round::Stop) => return,
                Ok(Round::Reopen) => {
                    force = true;
                    continue;
                }
                Ok(Round::Ended) => {}
                Err(e) => {
                    if e.revoked {
                        return; // tracked() already showed Error("ต้องล็อกอินใหม่")
                    }
                    if e.code == Some(401) {
                        force = true;
                    }
                    // a failed pull was already counted by tracked(); a stream failure is counted below
                }
            }
            if tried {
                if opened {
                    self.stream_fails.store(0, Ordering::SeqCst);
                } else {
                    self.stream_fails.fetch_add(1, Ordering::SeqCst);
                }
            }
            (self.sleep)(self.backoff(RECONNECT, self.failures() + self.stream_fails.load(Ordering::SeqCst))).await;
        }
    }

    // ---- internals ----

    async fn stream_round(self: &Arc<Self>, force: &mut bool, tried: &mut bool, opened: &mut bool) -> Result<Round, FbErr> {
        if self.auth.uid().is_none() {
            return Ok(Round::Stop);
        }
        self.pull().await?;
        *tried = true;
        let token = self.auth.id_token(*force).await?;
        *force = false;
        let mut rx = self.rest.stream(&self.url("history", &token)?).await?;
        let mut end: Option<String> = None;
        while let Some(e) = rx.recv().await {
            match e.event.as_str() {
                "auth_revoked" | "cancel" => {
                    end = Some(e.event);
                    break;
                }
                ev => {
                    *opened = true;
                    if ev == "put" || ev == "patch" {
                        self.apply_live(ev, &e.data).await?;
                    }
                }
            }
        }
        Ok(if end.as_deref() == Some("auth_revoked") { Round::Reopen } else { Round::Ended })
    }

    async fn apply_live(self: &Arc<Self>, event: &str, data: &str) -> Result<(), FbErr> {
        let Some((path, data)) = super::sse::parse_rtdb(data) else { return Ok(()) };
        let segs: Vec<&str> = path.trim_matches('/').split('/').filter(|s| !s.is_empty()).collect();
        // A patch below the root carries only the changed fields, so it is no record: read the record whole instead.
        if segs.len() > 1 || (segs.len() == 1 && event == "patch") {
            return self.pull().await;
        }
        let got: History = if segs.is_empty() {
            let got = data.as_object().map(records).unwrap_or_default();
            let mut k = self.known.lock().unwrap();
            // put / replaces the server's history; patch / replaces the named children whole
            *k = Some(if event == "put" { got.clone() } else { k.take().unwrap_or_default().into_iter().chain(got.clone()).collect() });
            got
        } else {
            let Some(rec) = data.as_object().map(|o| Value::Object(o.clone())) else { return Ok(()) };
            let key = slug::decode(segs[0]);
            let mut k = self.known.lock().unwrap();
            k.get_or_insert_with(History::new).insert(key.clone(), rec.clone());
            let mut one = History::new();
            one.insert(key, rec);
            one
        };
        self.store.merge_remote(&got);
        let known = self.known.lock().unwrap().clone().unwrap_or_default();
        if H::is_ahead(&self.store.snapshot(), &known) {
            self.schedule_push(false);
        }
        Ok(())
    }

    async fn pull_locked(&self) -> Result<History, FbErr> {
        let (code, body) = self.rtdb("GET", "history", None).await?;
        if code != 200 {
            return Err(FbErr::new(format!("Firebase {code}")));
        }
        let remote: History = serde_json::from_str::<Value>(&body).ok().and_then(|v| v.as_object().map(records)).unwrap_or_default();
        self.store.merge_remote(&remote);
        *self.known.lock().unwrap() = Some(remote.clone());
        Ok(remote)
    }

    async fn push_locked(&self) -> Result<(), FbErr> {
        let known = self.known.lock().unwrap().clone();
        let mut server = match known {
            Some(k) => k,
            None => self.pull_locked().await?,
        };
        for round in 0..=MAX_REPUSH {
            let batch: History = self.store.snapshot().into_iter().filter(|(s, v)| ahead_one(s, v, &server)).collect();
            if batch.is_empty() {
                return Ok(());
            }
            let body: Map<String, Value> = batch.iter().map(|(s, v)| (slug::encode(s), v.clone())).collect();
            let (code, _) = self.rtdb("PATCH", "history", Some(Value::Object(body).to_string())).await?;
            if (200..300).contains(&code) {
                server.extend(batch);
                *self.known.lock().unwrap() = Some(server);
                return Ok(());
            }
            if code != 401 {
                return Err(FbErr::new(format!("Firebase {code}")));
            }
            if round == MAX_REPUSH {
                return Ok(()); // rules still say another device is ahead: the next pull sorts it out
            }
            // the rules reject the whole PATCH, so read every slug we tried, merge, and send what is still ahead
            let mut fresh = History::new();
            for s in batch.keys() {
                let (gc, gb) = self.rtdb("GET", &format!("history/{}", slug::encode(s)), None).await?;
                if gc != 200 {
                    return Err(FbErr::new(format!("Firebase {gc}")));
                }
                match serde_json::from_str::<Value>(&gb) {
                    Ok(v) if v.is_object() => {
                        fresh.insert(s.clone(), v.clone());
                        server.insert(s.clone(), v);
                    }
                    _ => {
                        server.remove(s);
                    }
                }
            }
            self.store.merge_remote(&fresh);
            *self.known.lock().unwrap() = Some(server.clone());
        }
        Ok(())
    }

    /// One RTDB call under `users/<uid>/`; an expired token (not a rules denial) is refreshed and the call repeated once.
    async fn rtdb(&self, method: &str, path: &str, body: Option<String>) -> Result<(u16, String), FbErr> {
        let (code, text) = self.rest.send(method, &self.url(path, &self.auth.id_token(false).await?)?, body.clone(), JSON).await?;
        if code == 401 && text.to_lowercase().contains("expired") {
            return Ok(self.rest.send(method, &self.url(path, &self.auth.id_token(true).await?)?, body, JSON).await?);
        }
        Ok((code, text))
    }

    fn url(&self, path: &str, token: &str) -> Result<String, FbErr> {
        let uid = self.auth.uid().ok_or_else(|| FbErr::new("ยังไม่ได้ล็อกอิน"))?;
        Ok(config::rtdb_url(&format!("users/{uid}/{path}"), token))
    }

    fn failures(&self) -> u32 {
        self.pull_fails.load(Ordering::SeqCst) + self.push_fails.load(Ordering::SeqCst)
    }

    /// `base`; a quick second try after the first failure, then doubled per failure up to 60 s.
    fn backoff(&self, base: Duration, n: u32) -> Duration {
        match n {
            0 => base,
            1 => base.min(QUICK_RETRY),
            n => (base * 2u32.pow((n - 1).min(5))).min(BACKOFF_MAX.max(base)),
        }
    }

    async fn tracked<T>(&self, quiet: bool, push: bool, f: impl std::future::Future<Output = Result<T, FbErr>>) -> Result<T, FbErr> {
        if !quiet {
            self.set_state(SyncState::Syncing);
        }
        match f.await {
            Ok(v) => {
                self.pull_fails.store(0, Ordering::SeqCst);
                if push {
                    self.push_fails.store(0, Ordering::SeqCst);
                }
                let on = self.auth.signed_in();
                if on && self.push_fails.load(Ordering::SeqCst) >= SHOW_ERROR_AFTER {
                    return Ok(v); // readable, still not writable: keep the error
                }
                self.last_sync.store(now_ms(), Ordering::SeqCst);
                self.set_state(if on { SyncState::Idle { last_sync_ms: self.last_sync.load(Ordering::SeqCst) } } else { SyncState::Off });
                Ok(v)
            }
            Err(e) => {
                if push { &self.push_fails } else { &self.pull_fails }.fetch_add(1, Ordering::SeqCst);
                let msg = if e.msg.is_empty() { NO_NETWORK.to_string() } else { e.msg.clone() };
                if e.revoked {
                    self.set_state(SyncState::Error { message: msg }); // always shown: only a new sign-in helps
                } else if !quiet || self.failures() >= SHOW_ERROR_AFTER {
                    self.set_state(SyncState::Error { message: msg });
                }
                Err(e)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::rest::fake::{End, FakeRest, Req};
    use super::*;
    use crate::store::{MemSecrets, Secrets};
    use serde_json::json;
    use std::sync::atomic::AtomicU32;

    static N: AtomicU32 = AtomicU32::new(0);

    fn rec(updated: i64) -> String {
        format!(r#"{{"title":"x","updated":{updated}}}"#)
    }

    fn store(json: &str) -> Arc<HistoryStore> {
        let dir = std::env::temp_dir().join(format!("a7-fbhist-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("h.json");
        std::fs::write(&f, json).unwrap();
        Arc::new(HistoryStore::new(f))
    }

    fn updated(s: &HistoryStore, slug: &str) -> i64 {
        s.snapshot()[slug]["updated"].as_i64().unwrap()
    }

    struct Rig {
        sync: Arc<FirebaseSync>,
        store: Arc<HistoryStore>,
        sleeps: Arc<Mutex<Vec<u64>>>,
        secrets: Arc<MemSecrets>,
    }

    fn rig(rest: &Arc<FakeRest>, history: &str) -> Rig {
        let secrets = Arc::new(MemSecrets::default());
        secrets.set_fb_uid(Some("u1"));
        secrets.set_fb_refresh_token(Some("r"));
        let auth = FirebaseAuth::with(rest.clone(), secrets.clone(), false, None, Arc::new(|| 0), Arc::new(|_| Box::pin(async {})));
        let store = store(history);
        let sleeps = Arc::new(Mutex::new(vec![]));
        let s = sleeps.clone();
        let sync = FirebaseSync::with(
            store.clone(),
            auth,
            rest.clone(),
            Duration::from_millis(10),
            Duration::from_millis(1),
            Arc::new(move |d| {
                s.lock().unwrap().push(d.as_millis() as u64);
                Box::pin(tokio::time::sleep(Duration::from_millis(5)))
            }),
        );
        Rig { sync, store, sleeps, secrets }
    }

    fn body_keys(r: &Req) -> Vec<String> {
        let mut k: Vec<String> = serde_json::from_str::<Value>(r.body.as_ref().unwrap()).unwrap().as_object().unwrap().keys().cloned().collect();
        k.sort();
        k
    }

    async fn until(mut ok: impl FnMut() -> bool) {
        for _ in 0..200 {
            if ok() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("timed out");
    }

    #[tokio::test]
    async fn push_patches_only_changed_slugs() {
        let h1 = rec(100);
        let rest = FakeRest::new(move |r| if r.method == "GET" { (200, format!(r#"{{"s1":{h1}}}"#)) } else { (200, "{}".into()) });
        let r = rig(&rest, &format!(r#"{{"s1":{},"s2":{}}}"#, rec(100), rec(200)));
        r.sync.push().await.unwrap();
        assert_eq!(rest.patches().len(), 1);
        let p = &rest.patches()[0];
        assert_eq!(p.url, format!("{}/users/u1/history.json?auth=T1", config::DATABASE_URL));
        assert_eq!(body_keys(p), ["s2"]);
        r.sync.push().await.unwrap(); // server now known to hold s2: nothing to send
        assert_eq!(rest.patches().len(), 1);
    }

    #[tokio::test]
    async fn push_rule_reject_gets_the_slug_merges_and_stops() {
        let h = rec(300);
        let rest = FakeRest::new(move |r| {
            if r.method == "PATCH" {
                (401, r#"{"error":"Permission denied"}"#.into())
            } else if r.url.contains("/history/s1.json") {
                (200, h.clone())
            } else {
                (200, "null".into())
            }
        });
        let r = rig(&rest, &format!(r#"{{"s1":{}}}"#, rec(200)));
        r.sync.push().await.unwrap();
        assert_eq!(rest.patches().len(), 1);
        assert_eq!(updated(&r.store, "s1"), 300);
    }

    #[tokio::test]
    async fn push_multi_slug_reject_reads_every_one_then_sends_the_rest() {
        let mut denied = false;
        let (a, b) = (rec(300), rec(100));
        let rest = FakeRest::new(move |r| {
            if r.method == "PATCH" && !denied {
                denied = true;
                (401, r#"{"error":"Permission denied"}"#.into())
            } else if r.method == "PATCH" {
                (200, "{}".into())
            } else if r.url.contains("/history/s1.json") {
                (200, a.clone())
            } else if r.url.contains("/history/s2.json") {
                (200, b.clone())
            } else {
                (200, "null".into())
            }
        });
        let r = rig(&rest, &format!(r#"{{"s1":{},"s2":{}}}"#, rec(200), rec(200)));
        r.sync.push().await.unwrap();
        let p = rest.patches();
        assert_eq!(p.len(), 2);
        assert_eq!(body_keys(&p[0]), ["s1", "s2"]);
        assert_eq!(body_keys(&p[1]), ["s2"]);
        assert_eq!(updated(&r.store, "s1"), 300);
    }

    #[tokio::test]
    async fn denied_every_round_stops_after_max_repush_without_error() {
        let old = rec(10);
        let rest = FakeRest::new(move |r| {
            if r.method == "PATCH" {
                (401, r#"{"error":"Permission denied"}"#.into())
            } else if r.url.contains("/history/s1.json") {
                (200, old.clone())
            } else {
                (200, "null".into())
            }
        });
        let r = rig(&rest, &format!(r#"{{"s1":{}}}"#, rec(200)));
        r.sync.sync_now().await.unwrap();
        assert_eq!(rest.patches().len(), MAX_REPUSH + 1);
        assert!(matches!(r.sync.state(), SyncState::Idle { .. }), "{:?}", r.sync.state());
    }

    #[tokio::test]
    async fn push_refreshes_an_expired_token_but_not_a_rules_denial() {
        let rest = FakeRest::new(|r| {
            if r.method == "GET" {
                (200, "null".into())
            } else if r.url.ends_with("auth=T1") {
                (401, r#"{"error":"Auth token is expired"}"#.into())
            } else {
                (200, "{}".into())
            }
        });
        let r = rig(&rest, &format!(r#"{{"s1":{}}}"#, rec(100)));
        r.sync.push().await.unwrap();
        let auths: Vec<String> = rest.patches().iter().map(|p| p.url.split('?').nth(1).unwrap().to_string()).collect();
        assert_eq!(auths, ["auth=T1", "auth=T2"]);
        assert_eq!(rest.reqs().iter().filter(|q| q.method == "GET" && q.url.contains("/history/")).count(), 0);
    }

    #[tokio::test]
    async fn push_tombstone_and_encoded_key() {
        let rest = FakeRest::new(|r| if r.method == "GET" { (200, "null".into()) } else { (200, "{}".into()) });
        let r = rig(&rest, &format!(r#"{{"a.b":{{"title":"x","updated":100,"deleted":true}}}}"#));
        r.sync.push().await.unwrap();
        let body: Value = serde_json::from_str(rest.patches()[0].body.as_ref().unwrap()).unwrap();
        assert_eq!(body.as_object().unwrap().keys().collect::<Vec<_>>(), ["a%2Eb"]);
        assert_eq!(body["a%2Eb"]["deleted"], json!(true));
    }

    #[tokio::test]
    async fn push_all_sends_only_slugs_ahead_of_the_server() {
        let h1 = rec(100);
        let rest = FakeRest::new(move |r| if r.method == "GET" { (200, format!(r#"{{"s1":{h1}}}"#)) } else { (200, "{}".into()) });
        let r = rig(&rest, &format!(r#"{{"s1":{},"s2":{}}}"#, rec(100), rec(5)));
        r.sync.push_all().await.unwrap();
        assert_eq!(body_keys(&rest.patches()[0]), ["s2"]);
    }

    #[tokio::test]
    async fn live_loop_merges_put_and_patch_with_key_decoding() {
        let rest = FakeRest::new(|_| (200, "null".into()));
        rest.push_stream(
            vec![
                ("put", r#"{"path":"/","data":null}"#),
                ("put", &format!(r#"{{"path":"/","data":{{"s1":{}}}}}"#, rec(10))),
                ("patch", &format!(r#"{{"path":"/","data":{{"s2":{}}}}}"#, rec(20))),
                ("put", &format!(r#"{{"path":"/a%2Eb","data":{}}}"#, rec(30))),
                ("keep-alive", "null"),
            ],
            End::Hang,
        );
        let r = rig(&rest, "{}");
        let (sync, store) = (r.sync.clone(), r.store.clone());
        let h = tokio::spawn(async move { sync.live_loop().await });
        until(|| store.snapshot().len() == 3).await;
        h.abort();
        let mut keys: Vec<String> = r.store.snapshot().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["a.b", "s1", "s2"]);
        assert_eq!(rest.stream_urls.lock().unwrap()[0], format!("{}/users/u1/history.json?auth=T1", config::DATABASE_URL));
    }

    #[tokio::test]
    async fn live_loop_reopens_at_once_after_auth_revoked() {
        let rest = FakeRest::new(|_| (200, "null".into()));
        rest.push_stream(vec![("auth_revoked", "null")], End::Close);
        rest.push_stream(vec![], End::Hang);
        let r = rig(&rest, "{}");
        let sync = r.sync.clone();
        let h = tokio::spawn(async move { sync.live_loop().await });
        until(|| rest.stream_urls.lock().unwrap().len() == 2).await;
        h.abort();
        let urls = rest.stream_urls.lock().unwrap().clone();
        assert!(urls[0].ends_with("auth=T1") && urls[1].ends_with("auth=T2"), "{urls:?}"); // refreshed, no waiting
        assert!(r.sleeps.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn live_loop_cancel_event_reconnects_after_backoff() {
        let rest = FakeRest::new(|_| (200, "null".into()));
        rest.push_stream(vec![("cancel", "null")], End::Close);
        rest.push_stream(vec![], End::Hang);
        let r = rig(&rest, "{}");
        let sync = r.sync.clone();
        let h = tokio::spawn(async move { sync.live_loop().await });
        until(|| rest.stream_urls.lock().unwrap().len() == 2).await;
        h.abort();
        assert_eq!(*r.sleeps.lock().unwrap(), vec![5_000]);
    }

    #[tokio::test]
    async fn repeated_stream_failures_back_off_even_when_pulls_succeed() {
        let rest = FakeRest::new(|_| (200, "null".into()));
        for _ in 0..5 {
            rest.push_stream(vec![], End::Fail(FbErr::new(NO_NETWORK)));
        }
        rest.push_stream(vec![], End::Hang);
        let r = rig(&rest, "{}");
        let sync = r.sync.clone();
        let h = tokio::spawn(async move { sync.live_loop().await });
        until(|| rest.stream_urls.lock().unwrap().len() == 6).await;
        h.abort();
        assert_eq!(*r.sleeps.lock().unwrap(), vec![5_000, 10_000, 20_000, 40_000, 60_000]);
    }

    #[tokio::test]
    async fn revoked_refresh_token_shows_the_error_and_stops_retrying() {
        let rest = FakeRest::new(|_| (200, "null".into()));
        let r = rig(&rest, &format!(r#"{{"s1":{}}}"#, rec(1)));
        // a securetoken endpoint that says the refresh token is dead
        let bad = {
            struct Dead;
            impl Rest for Dead {
                fn send<'a>(&'a self, _m: &'a str, _u: &'a str, _b: Option<String>, _c: &'a str) -> crate::gist::BoxFut<'a, Result<(u16, String), String>> {
                    Box::pin(async { Ok((400, r#"{"error":{"message":"TOKEN_EXPIRED"}}"#.to_string())) })
                }
                fn stream<'a>(&'a self, _u: &'a str) -> crate::gist::BoxFut<'a, Result<tokio::sync::mpsc::Receiver<super::super::sse::SseEvent>, FbErr>> {
                    unreachable!("no stream")
                }
            }
            Arc::new(Dead)
        };
        let auth = FirebaseAuth::with(bad.clone(), r.secrets.clone(), false, None, Arc::new(|| 0), Arc::new(|_| Box::pin(async {})));
        let sync = FirebaseSync::with(r.store.clone(), auth, bad, Duration::from_millis(10), Duration::from_millis(1), Arc::new(|_| Box::pin(async {})));
        tokio::time::timeout(Duration::from_secs(5), sync.live_loop()).await.expect("live_loop returns instead of looping");
        assert_eq!(sync.state(), SyncState::Error { message: "ต้องล็อกอินใหม่".into() });
        assert_eq!(r.secrets.fb_uid().as_deref(), Some("u1"));
    }

    #[tokio::test]
    async fn live_loop_patch_below_a_slug_pulls_instead_of_merging() {
        let mut gets = 0;
        let full = format!(r#"{{"s1":{{"title":"x","updated":999,"ep":3}}}}"#);
        let rest = FakeRest::new(move |r| {
            if r.method == "GET" {
                gets += 1;
                (200, if gets == 1 { "null".into() } else { full.clone() })
            } else {
                (200, "{}".into())
            }
        });
        rest.push_stream(vec![("patch", r#"{"path":"/s1","data":{"updated":999}}"#)], End::Hang);
        let r = rig(&rest, r#"{"s1":{"title":"x","updated":10,"ep":1}}"#);
        let sync = r.sync.clone();
        let h = tokio::spawn(async move { sync.live_loop().await });
        until(|| updated(&r.store, "s1") == 999).await;
        h.abort();
        let s = r.store.snapshot();
        assert_eq!((s["s1"]["title"].as_str(), s["s1"]["ep"].as_i64()), (Some("x"), Some(3)));
        assert!(rest.patches().iter().all(|p| !p.body.as_ref().unwrap().contains(r#""updated":999"#)));
    }

    #[tokio::test]
    async fn live_loop_put_root_replaces_known_so_local_goes_up_again() {
        let h = rec(100);
        let rest = FakeRest::new(move |r| if r.method == "GET" { (200, format!(r#"{{"s2":{h}}}"#)) } else { (200, "{}".into()) });
        rest.push_stream(vec![("put", r#"{"path":"/","data":null}"#)], End::Hang); // the server was wiped
        let r = rig(&rest, &format!(r#"{{"s2":{}}}"#, rec(100)));
        let sync = r.sync.clone();
        let h = tokio::spawn(async move { sync.live_loop().await });
        until(|| !rest.patches().is_empty()).await;
        h.abort();
        assert_eq!(body_keys(&rest.patches()[0]), ["s2"]);
    }

    #[tokio::test]
    async fn schedule_push_sends_after_the_window_and_marks_dirty() {
        let rest = FakeRest::new(|r| if r.method == "GET" { (200, "null".into()) } else { (200, "{}".into()) });
        let r = rig(&rest, &format!(r#"{{"s1":{}}}"#, rec(100)));
        r.sync.schedule_push(false);
        assert!(r.sync.is_dirty());
        until(|| !rest.patches().is_empty()).await;
        until(|| !r.sync.is_dirty()).await;
    }
}
