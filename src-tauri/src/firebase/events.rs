//! The raw event log over Firebase RTDB REST: one child per event id under /users/{uid}/events. Port of FirebaseEvents.kt.
//! Errors never reach playback: a failed push stays dirty and the next trigger retries.
use super::rest::Rest;
use super::{real_clock, real_sleeper, rtdb_call, slug, Clock, FbErr, Sleeper};
use crate::events::{ev_id, ev_t, is_event, month_of, EventStore};
use crate::firebase::auth::FirebaseAuth;
use crate::gist::IMMEDIATE_DELAY;
use serde_json::{Map, Value};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::async_runtime::JoinHandle;

pub const THROTTLE: Duration = Duration::from_secs(60);
/// App-start pull is skipped when the last successful pull is younger than this.
const FRESH_MS: i64 = 10 * 60_000;

#[derive(Default)]
struct Known {
    /// Event ids the server holds as far as we know (last GET + our own PATCHes), for `uid`. None = never read.
    /// Keeps pushes from re-downloading the whole log (Spark quota).
    ids: Option<HashSet<String>>,
    uid: Option<String>,
    last_pull_at: i64,
}

pub struct FirebaseEvents {
    store: Arc<EventStore>,
    auth: Arc<FirebaseAuth>,
    rest: Arc<dyn Rest>,
    throttle: Duration,
    immediate: Duration,
    sleep: Sleeper,
    clock: Clock,
    lock: tokio::sync::Mutex<()>,
    timer: Mutex<(u64, Option<JoinHandle<()>>)>,
    known: Mutex<Known>,
    last_error: Mutex<Option<String>>,
}

impl FirebaseEvents {
    pub fn new(store: Arc<EventStore>, auth: Arc<FirebaseAuth>, rest: Arc<dyn Rest>) -> Arc<Self> {
        Self::with(store, auth, rest, THROTTLE, IMMEDIATE_DELAY, real_sleeper(), real_clock())
    }

    pub fn with(store: Arc<EventStore>, auth: Arc<FirebaseAuth>, rest: Arc<dyn Rest>, throttle: Duration, immediate: Duration, sleep: Sleeper, clock: Clock) -> Arc<Self> {
        Arc::new(FirebaseEvents {
            store,
            auth,
            rest,
            throttle,
            immediate,
            sleep,
            clock,
            lock: tokio::sync::Mutex::new(()),
            timer: Mutex::new((0, None)),
            known: Mutex::new(Known::default()),
            last_error: Mutex::new(None),
        })
    }

    pub fn last_error(&self) -> Option<String> {
        self.last_error.lock().unwrap().clone()
    }

    /// Signed in with the old data of another account must never be trusted: forget what the server holds.
    pub fn reset(&self) {
        if let Some(h) = self.timer.lock().unwrap().1.take() {
            h.abort();
        }
        *self.known.lock().unwrap() = Known::default();
    }

    /// False = not signed in or the pull failed (`last_error` says why).
    pub async fn pull(&self) -> bool {
        let _g = self.lock.lock().await;
        self.guarded(self.pull_locked()).await.is_some()
    }

    /// App-start pull: skipped when the last successful pull is under 10 minutes old.
    pub async fn pull_if_stale(&self) -> bool {
        let fresh = {
            let k = self.known.lock().unwrap();
            k.last_pull_at != 0 && k.uid == self.auth.uid() && (self.clock)() - k.last_pull_at < FRESH_MS
        };
        fresh || self.pull().await
    }

    pub async fn push(&self) -> bool {
        let _g = self.lock.lock().await;
        self.guarded(self.push_locked()).await.is_some()
    }

    /// The stats page opens: pull, then push what is dirty.
    pub async fn sync(&self) -> Result<(), String> {
        if self.auth.uid().is_none() {
            return Ok(());
        }
        if !self.pull().await || !self.push().await {
            return Err(self.last_error().unwrap_or_else(|| "Firebase".into()));
        }
        Ok(())
    }

    /// Migration: send every local event the server lacks.
    pub async fn push_all(&self) -> Result<(), FbErr> {
        if self.auth.uid().is_none() {
            return Ok(());
        }
        let _g = self.lock.lock().await;
        let remote = self.pull_locked().await?;
        let add: Vec<Value> = self.store.all().into_iter().filter(|e| !remote.contains_key(ev_id(e))).collect();
        self.send(&add, &[]).await?;
        if let Some(ids) = self.known.lock().unwrap().ids.as_mut() {
            ids.extend(add.iter().map(|e| ev_id(e).to_string()));
        }
        Ok(())
    }

    /// `now` = config / genre_set / clear (almost at once); otherwise one push per throttle window.
    pub fn schedule_push(self: &Arc<Self>, now: bool) {
        if self.auth.uid().is_none() {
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
            (me.sleep)(delay).await;
            {
                let mut t = me.timer.lock().unwrap();
                if t.0 == gen {
                    t.1 = None;
                }
            }
            me.push().await;
        }));
    }

    async fn guarded<T>(&self, f: impl Future<Output = Result<T, FbErr>>) -> Option<T> {
        if self.auth.uid().is_none() {
            return None;
        }
        match f.await {
            Ok(v) => {
                *self.last_error.lock().unwrap() = None;
                Some(v)
            }
            Err(e) => {
                *self.last_error.lock().unwrap() = Some(e.msg);
                None
            }
        }
    }

    /// GETs the server's events, merges them in, and returns what the server holds (id -> t).
    async fn pull_locked(&self) -> Result<HashMap<String, i64>, FbErr> {
        let (code, body) = self.rtdb("GET", None).await?;
        if code != 200 {
            return Err(FbErr::new(format!("Firebase {code}")));
        }
        let remote: Vec<Value> = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| v.as_object().map(|o| o.values().filter(|e| is_event(e)).cloned().collect()))
            .unwrap_or_default();
        let held: HashMap<String, i64> = remote.iter().map(|e| (ev_id(e).to_string(), ev_t(e))).collect();
        self.store.merge(remote);
        *self.known.lock().unwrap() = Known { ids: Some(held.keys().cloned().collect()), uid: self.auth.uid(), last_pull_at: (self.clock)() };
        Ok(held)
    }

    async fn push_locked(&self) -> Result<(), FbErr> {
        let dirty = self.store.dirty_months();
        let clear_t = self.store.clear_pending();
        if dirty.is_empty() && clear_t.is_none() {
            return Ok(());
        }
        let uid = self.auth.uid();
        let known_ids = {
            let k = self.known.lock().unwrap();
            if k.uid == uid && clear_t.is_none() { k.ids.clone() } else { None }
        };
        // a clear needs the server's list to know what to delete; otherwise the ids we already know are enough
        let remote = if known_ids.is_none() { Some(self.pull_locked().await?) } else { None };
        let have = known_ids.unwrap_or_else(|| self.known.lock().unwrap().ids.clone().unwrap_or_default());
        let mut months: BTreeSet<String> = dirty.into_iter().collect();
        months.extend(clear_t.map(month_of));
        let (mut mine, mut counts) = (vec![], vec![]);
        for m in &months {
            let evs = self.store.month_events(m);
            counts.push((m.clone(), evs.len()));
            mine.extend(evs);
        }
        let stale: Vec<String> = match (&remote, clear_t) {
            (Some(r), Some(ct)) => r.iter().filter(|(_, t)| **t < ct).map(|(id, _)| id.clone()).collect(),
            _ => vec![],
        };
        let add: Vec<Value> = mine.into_iter().filter(|e| !have.contains(ev_id(e))).collect();
        self.send(&add, &stale).await?;
        if let Some(ids) = self.known.lock().unwrap().ids.as_mut() {
            ids.extend(add.iter().map(|e| ev_id(e).to_string()));
            for id in &stale {
                ids.remove(id);
            }
        }
        self.store.pushed_firebase(&counts, clear_t);
        Ok(())
    }

    async fn send(&self, add: &[Value], delete: &[String]) -> Result<(), FbErr> {
        if add.is_empty() && delete.is_empty() {
            return Ok(());
        }
        let mut body = Map::new();
        for id in delete {
            body.insert(slug::encode(id), Value::Null);
        }
        for e in add {
            body.insert(slug::encode(ev_id(e)), e.clone());
        }
        let (code, _) = self.rtdb("PATCH", Some(Value::Object(body).to_string())).await?;
        if !(200..300).contains(&code) {
            return Err(FbErr::new(format!("Firebase {code}")));
        }
        Ok(())
    }

    async fn rtdb(&self, method: &str, body: Option<String>) -> Result<(u16, String), FbErr> {
        rtdb_call(&*self.rest, &self.auth, method, "events", body).await
    }
}

#[cfg(test)]
mod tests {
    use super::super::rest::fake::{FakeRest, Req};
    use super::*;
    use crate::store::{MemSecrets, Secrets};
    use serde_json::json;
    use std::sync::atomic::{AtomicI64, AtomicU32, Ordering};

    static N: AtomicU32 = AtomicU32::new(0);

    fn ev(id: &str, t: i64) -> String {
        format!(r#"{{"id":"{id}","t":{t},"dev":"a","type":"play"}}"#)
    }

    struct Rig {
        fe: Arc<FirebaseEvents>,
        store: Arc<EventStore>,
        secrets: Arc<MemSecrets>,
        now: Arc<AtomicI64>,
    }

    fn rig(rest: &Arc<FakeRest>) -> Rig {
        let dir = std::env::temp_dir().join(format!("a7-fbev-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let store = Arc::new(EventStore::new(&dir));
        let secrets = Arc::new(MemSecrets::default());
        secrets.set_fb_uid(Some("u1"));
        secrets.set_fb_refresh_token(Some("r"));
        let auth = FirebaseAuth::with(rest.clone(), secrets.clone(), false, None, Arc::new(|| 0), Arc::new(|_| Box::pin(async {})));
        let now = Arc::new(AtomicI64::new(1_000));
        let n = now.clone();
        let fe = FirebaseEvents::with(
            store.clone(),
            auth,
            rest.clone(),
            Duration::from_millis(10),
            Duration::from_millis(1),
            Arc::new(|d| Box::pin(tokio::time::sleep(d))),
            Arc::new(move || n.load(Ordering::SeqCst)),
        );
        Rig { fe, store, secrets, now }
    }

    fn keys(r: &Req) -> Vec<String> {
        let mut k: Vec<String> = serde_json::from_str::<Value>(r.body.as_ref().unwrap()).unwrap().as_object().unwrap().keys().cloned().collect();
        k.sort();
        k
    }

    fn id_of(e: &Value) -> String {
        e["id"].as_str().unwrap().to_string()
    }

    #[tokio::test]
    async fn pull_merges_remote_events() {
        let body = format!(r#"{{"e1":{},"e2":{},"junk":5}}"#, ev("e1", 100), ev("e2", 200));
        let rest = FakeRest::new(move |_| (200, body.clone()));
        let r = rig(&rest);
        assert!(r.fe.pull().await);
        assert_eq!(rest.reqs()[0].url, format!("{}/users/u1/events.json?auth=T1", super::super::config::DATABASE_URL));
        let mut ids: Vec<String> = r.store.all().iter().map(id_of).collect();
        ids.sort();
        assert_eq!(ids, ["e1", "e2"]);
    }

    #[tokio::test]
    async fn push_patches_dirty_events_then_nothing_when_clean() {
        let o = ev("old", 100);
        let rest = FakeRest::new(move |q| if q.method == "GET" { (200, format!(r#"{{"old":{o}}}"#)) } else { (200, "{}".into()) });
        let r = rig(&rest);
        let mine = id_of(&r.store.append(&json!({"type": "play"})).unwrap());
        assert!(r.fe.push().await);
        assert_eq!(rest.patches().len(), 1);
        assert_eq!(keys(&rest.patches()[0]), [mine]);
        assert!(!r.store.is_dirty());
        assert!(r.fe.push().await); // nothing dirty: no second PATCH
        assert_eq!(rest.patches().len(), 1);
    }

    #[tokio::test]
    async fn second_push_makes_no_get_and_sends_only_new_ids() {
        let o = ev("old", 100);
        let rest = FakeRest::new(move |q| if q.method == "GET" { (200, format!(r#"{{"old":{o}}}"#)) } else { (200, "{}".into()) });
        let r = rig(&rest);
        r.store.append(&json!({"type": "play"})).unwrap();
        assert!(r.fe.push().await);
        let b = id_of(&r.store.append(&json!({"type": "watch"})).unwrap());
        assert!(r.fe.push().await);
        assert_eq!(rest.count("GET"), 1);
        assert_eq!(keys(&rest.patches()[1]), [b]);
    }

    #[tokio::test]
    async fn failed_patch_is_not_remembered() {
        let mut fail = true;
        let rest = FakeRest::new(move |q| {
            if q.method == "GET" {
                (200, "null".into())
            } else if std::mem::replace(&mut fail, false) {
                (500, "x".into())
            } else {
                (200, "{}".into())
            }
        });
        let r = rig(&rest);
        let a = id_of(&r.store.append(&json!({"type": "play"})).unwrap());
        assert!(!r.fe.push().await);
        assert_eq!(r.fe.last_error().as_deref(), Some("Firebase 500"));
        assert!(r.store.is_dirty());
        assert!(r.fe.push().await);
        assert_eq!(keys(&rest.patches()[1]), [a]);
    }

    #[tokio::test]
    async fn pull_if_stale_skips_within_ten_minutes_but_pull_is_unconditional() {
        let rest = FakeRest::new(|_| (200, "null".into()));
        let r = rig(&rest);
        r.fe.pull_if_stale().await;
        r.now.fetch_add(9 * 60_000, Ordering::SeqCst);
        r.fe.pull_if_stale().await;
        assert_eq!(rest.reqs().len(), 1);
        r.now.fetch_add(2 * 60_000, Ordering::SeqCst);
        r.fe.pull_if_stale().await;
        assert_eq!(rest.reqs().len(), 2);
        r.fe.pull().await;
        assert_eq!(rest.reqs().len(), 3);
    }

    #[tokio::test]
    async fn another_account_means_a_fresh_read() {
        let rest = FakeRest::new(|q| if q.method == "GET" { (200, "null".into()) } else { (200, "{}".into()) });
        let r = rig(&rest);
        r.store.append(&json!({"type": "play"})).unwrap();
        r.fe.push().await;
        assert_eq!(rest.count("GET"), 1);
        r.secrets.set_fb_uid(Some("u2")); // a different account signed in
        r.store.append(&json!({"type": "watch"})).unwrap();
        r.fe.push().await;
        assert_eq!(rest.count("GET"), 2);
        assert!(rest.reqs().last().unwrap().url.contains("/users/u2/events.json"));
        r.now.fetch_add(60_000, Ordering::SeqCst);
        assert!(r.fe.pull_if_stale().await);
    }

    #[tokio::test]
    async fn clear_deletes_older_remote_events_only() {
        let future = crate::store::now_ms() + 3_600_000;
        let body = format!(r#"{{"e1":{},"e2":{}}}"#, ev("e1", 100), ev("e2", future));
        let rest = FakeRest::new(move |q| if q.method == "GET" { (200, body.clone()) } else { (200, "{}".into()) });
        let r = rig(&rest);
        r.store.clear();
        assert!(r.store.clear_pending().is_some());
        assert!(r.fe.push().await);
        let sent = rest.patches().remove(0).body.unwrap();
        assert!(sent.contains(r#""e1":null"#), "{sent}");
        assert!(!sent.contains(r#""e2":null"#), "{sent}");
        assert!(r.store.clear_pending().is_none());
    }

    #[tokio::test]
    async fn push_all_sends_only_ids_missing_on_the_server() {
        let a = ev("a", 100);
        let rest = FakeRest::new(move |q| if q.method == "GET" { (200, format!(r#"{{"a":{a}}}"#)) } else { (200, "{}".into()) });
        let r = rig(&rest);
        r.store.merge(vec![serde_json::from_str(&ev("a", 100)).unwrap(), serde_json::from_str(&ev("b", 200)).unwrap()]);
        r.fe.push_all().await.unwrap();
        assert_eq!(keys(&rest.patches()[0]), ["b"]);
    }

    #[tokio::test]
    async fn event_ids_with_special_characters_are_encoded() {
        let rest = FakeRest::new(|q| if q.method == "GET" { (200, "null".into()) } else { (200, "{}".into()) });
        let r = rig(&rest);
        r.store.merge(vec![serde_json::from_str(&ev("d-ab.1-2-3", 100)).unwrap()]);
        r.fe.push_all().await.unwrap();
        assert_eq!(keys(&rest.patches()[0]), ["d-ab%2E1-2-3"]);
    }

    #[tokio::test]
    async fn not_signed_in_is_a_quiet_no() {
        let rest = FakeRest::new(|_| (200, "null".into()));
        let r = rig(&rest);
        r.secrets.set_fb_uid(None);
        assert!(!r.fe.pull().await && !r.fe.push().await);
        assert!(rest.reqs().is_empty());
        r.fe.schedule_push(true);
        assert!(r.fe.sync().await.is_ok());
    }

    #[tokio::test]
    async fn schedule_push_sends_after_the_window() {
        let rest = FakeRest::new(|q| if q.method == "GET" { (200, "null".into()) } else { (200, "{}".into()) });
        let r = rig(&rest);
        r.store.append(&json!({"type": "play"})).unwrap();
        r.fe.schedule_push(false);
        for _ in 0..100 {
            if !rest.patches().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(rest.patches().len(), 1);
    }
}
