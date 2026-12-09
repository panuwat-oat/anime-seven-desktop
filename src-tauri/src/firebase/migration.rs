//! First Firebase sign-in: read Firebase, pull the old gist(s) once (merging into the local stores with the existing
//! rules), send what Firebase lacks, note where it came from, then drop the GitHub token. Any failure before the last
//! step keeps the token; running again is safe because every merge is idempotent. Port of Migration.kt.
use super::auth::FirebaseAuth;
use super::events::FirebaseEvents;
use super::history::FirebaseSync;
use super::rest::Rest;
use super::{rtdb_call, Clock};
use crate::events::{EventStore, EventsSync};
use crate::gist::{BoxFut, GistSync};
use crate::history as H;
use crate::store::{HistoryStore, Secrets};
use serde::Serialize;
use serde_json::json;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind")]
pub enum MigrateResult {
    Done { series: usize, events: usize },
    /// Something failed; the GitHub token is kept so the user can retry.
    Partial { reason: String },
}

fn partial(r: impl Into<String>) -> MigrateResult {
    MigrateResult::Partial { reason: r.into() }
}

/// The old sync, read-only: what migration needs from it (a trait so tests fake it).
pub trait GistSide: Send + Sync {
    fn pull_history<'a>(&'a self) -> BoxFut<'a, Result<(), String>>;
    fn pull_events<'a>(&'a self) -> BoxFut<'a, Result<(), String>>;
}

pub struct RealGist {
    pub gist: Arc<GistSync>,
    pub events: Arc<EventsSync>,
}

impl GistSide for RealGist {
    fn pull_history<'a>(&'a self) -> BoxFut<'a, Result<(), String>> {
        Box::pin(self.gist.pull_only())
    }
    fn pull_events<'a>(&'a self) -> BoxFut<'a, Result<(), String>> {
        Box::pin(self.events.pull())
    }
}

pub struct Migration {
    pub secrets: Arc<dyn Secrets>,
    pub gist: Arc<dyn GistSide>,
    pub fb_history: Arc<FirebaseSync>,
    pub fb_events: Arc<FirebaseEvents>,
    pub auth: Arc<FirebaseAuth>,
    pub rest: Arc<dyn Rest>,
    pub store: Arc<HistoryStore>,
    pub events: Arc<EventStore>,
    pub now: Clock,
}

impl Migration {
    pub async fn run(&self) -> MigrateResult {
        let Some(_uid) = self.auth.uid() else { return partial("ยังไม่ได้ล็อกอิน") };
        if let Err(e) = self.fb_history.pull().await {
            return partial(e.msg);
        }
        if !self.fb_events.pull().await {
            return partial(self.fb_events.last_error().unwrap_or_else(|| "ดึงสถิติจาก Firebase ไม่ได้".into()));
        }
        let had_token = self.secrets.token().is_some();
        let mut gist_failure: Option<String> = None;
        if had_token {
            gist_failure = match self.gist.pull_history().await {
                Err(e) => Some(e),
                Ok(()) => self.gist.pull_events().await.err().map(|_| "ดึงสถิติเก่าจาก gist ไม่ได้".to_string()),
            };
        }
        // local data goes up even when the gist could not be read; the token stays so the user can retry
        if let Err(e) = self.fb_history.push_all().await {
            return partial(e.msg);
        }
        if let Err(e) = self.fb_events.push_all().await {
            return partial(e.msg);
        }
        if let Some(f) = gist_failure {
            return partial(f);
        }
        if had_token {
            let body = json!({
                "gistId": self.secrets.gist_id(),
                "eventsGistId": self.secrets.events_gist_id(),
                "at": (self.now)(),
            })
            .to_string();
            match rtdb_call(&*self.rest, &self.auth, "PATCH", "meta/migratedFrom", Some(body)).await {
                Ok((c, _)) if (200..300).contains(&c) => {}
                Ok((c, _)) => return partial(format!("เขียนบันทึกการย้ายไม่สำเร็จ ({c})")),
                Err(e) => return partial(e.msg),
            }
            self.secrets.clear_gist();
        }
        let series = self.store.snapshot().values().filter(|v| H::rec(v).map(|r| !H::is_deleted(r)).unwrap_or(false)).count();
        MigrateResult::Done { series, events: self.events.info().count }
    }
}

type RunFn = Arc<dyn Fn() -> BoxFut<'static, MigrateResult> + Send + Sync>;

/// Only one migration at a time (a retry, a re-open, a run that survived a closed dialog); each run is idempotent.
pub struct MigrationRunner {
    lock: tokio::sync::Mutex<()>,
    /// Runs started and not finished (including those waiting for the lock): what `running()` reports.
    pending: AtomicU32,
    f: RunFn,
}

impl MigrationRunner {
    pub fn new(m: Arc<Migration>) -> Arc<Self> {
        Self::from_fn(Arc::new(move || {
            let m = m.clone();
            Box::pin(async move { m.run().await })
        }))
    }

    pub fn from_fn(f: RunFn) -> Arc<Self> {
        Arc::new(MigrationRunner { lock: tokio::sync::Mutex::new(()), pending: AtomicU32::new(0), f })
    }

    pub fn running(&self) -> bool {
        self.pending.load(Ordering::SeqCst) > 0
    }

    /// `changed` is called when `running()` flips on and off (the "fb" UI event).
    pub async fn run(&self, changed: impl Fn()) -> MigrateResult {
        self.pending.fetch_add(1, Ordering::SeqCst);
        changed();
        let r = {
            let _g = self.lock.lock().await;
            (self.f)().await
        };
        self.pending.fetch_sub(1, Ordering::SeqCst);
        changed();
        r
    }
}

#[cfg(test)]
mod tests {
    use super::super::rest::fake::{FakeRest, Req};
    use super::*;
    use crate::firebase::config;
    use crate::store::MemSecrets;
    use serde_json::Value;
    use std::collections::BTreeMap;
    use std::sync::atomic::AtomicU32 as Counter;
    use std::sync::Mutex;
    use std::time::Duration;

    static N: Counter = Counter::new(0);

    fn rec(updated: i64) -> String {
        format!(r#"{{"title":"x","updated":{updated}}}"#)
    }

    /// A tiny stateful RTDB: history slugs and events as raw JSON; PATCH merges children.
    #[derive(Default)]
    struct Db {
        history: BTreeMap<String, String>,
        events: BTreeMap<String, String>,
    }

    fn server(db: Arc<Mutex<Db>>) -> Arc<FakeRest> {
        FakeRest::new(move |r: &Req| {
            let mut db = db.lock().unwrap();
            let (is_h, is_e) = (r.url.contains("/history.json"), r.url.contains("/events.json"));
            if r.method == "GET" {
                let m = if is_h { &db.history } else if is_e { &db.events } else { return (200, "null".into()) };
                if m.is_empty() {
                    return (200, "null".into());
                }
                return (200, format!("{{{}}}", m.iter().map(|(k, v)| format!("\"{k}\":{v}")).collect::<Vec<_>>().join(",")));
            }
            if is_h || is_e {
                let add: Value = serde_json::from_str(r.body.as_ref().unwrap()).unwrap();
                for (k, v) in add.as_object().unwrap() {
                    let m = if is_h { &mut db.history } else { &mut db.events };
                    m.insert(k.clone(), v.to_string());
                }
            }
            (200, "{}".into())
        })
    }

    struct FakeGist {
        history: String,
        fail_history: bool,
        fail_events: bool,
        store: Arc<HistoryStore>,
        pulls: Counter,
    }
    impl GistSide for FakeGist {
        fn pull_history<'a>(&'a self) -> BoxFut<'a, Result<(), String>> {
            Box::pin(async move {
                self.pulls.fetch_add(1, Ordering::SeqCst);
                if self.fail_history {
                    return Err("no net".into());
                }
                self.store.merge_remote(&H::parse_history(&self.history).unwrap());
                Ok(())
            })
        }
        fn pull_events<'a>(&'a self) -> BoxFut<'a, Result<(), String>> {
            Box::pin(async move {
                self.pulls.fetch_add(1, Ordering::SeqCst);
                if self.fail_events { Err("x".into()) } else { Ok(()) }
            })
        }
    }

    struct Rig {
        m: Migration,
        db: Arc<Mutex<Db>>,
        rest: Arc<FakeRest>,
        secrets: Arc<MemSecrets>,
        store: Arc<HistoryStore>,
        gist: Arc<FakeGist>,
    }

    fn rig(db: Db, local: &str, token: Option<&str>, fail_history: bool, fail_events: bool) -> Rig {
        let dir = std::env::temp_dir().join(format!("a7-fbmig-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("h.json"), local).unwrap();
        let store = Arc::new(HistoryStore::new(dir.join("h.json")));
        let events = Arc::new(EventStore::new(&dir));
        let secrets = Arc::new(MemSecrets::default());
        secrets.set_fb_uid(Some("u1"));
        secrets.set_fb_refresh_token(Some("r"));
        secrets.set_token(token);
        secrets.set_gist_id(Some("g1"));
        secrets.set_events_gist_id(Some("g2"));
        let db = Arc::new(Mutex::new(db));
        let rest = server(db.clone());
        let auth = FirebaseAuth::with(rest.clone(), secrets.clone(), false, None, Arc::new(|| 0), Arc::new(|_| Box::pin(async {})));
        let sleep: super::super::Sleeper = Arc::new(|d| Box::pin(tokio::time::sleep(d)));
        let clock: Clock = Arc::new(|| 777);
        let fb_history = FirebaseSync::with(store.clone(), auth.clone(), rest.clone(), Duration::from_secs(60), Duration::from_secs(60), sleep.clone());
        let fb_events = FirebaseEvents::with(events.clone(), auth.clone(), rest.clone(), Duration::from_secs(60), Duration::from_secs(60), sleep, clock.clone());
        let gist = Arc::new(FakeGist { history: format!(r#"{{"s1":{}}}"#, rec(100)), fail_history, fail_events, store: store.clone(), pulls: Counter::new(0) });
        let m = Migration { secrets: secrets.clone(), gist: gist.clone(), fb_history, fb_events, auth, rest: rest.clone(), store: store.clone(), events, now: clock };
        Rig { m, db, rest, secrets, store, gist }
    }

    fn meta_writes(r: &Rig) -> Vec<Req> {
        r.rest.reqs().into_iter().filter(|q| q.url.contains("/meta/")).collect()
    }

    #[tokio::test]
    async fn done_merges_the_gist_into_firebase_notes_the_source_and_drops_the_token() {
        let r = rig(Db::default(), &format!(r#"{{"s2":{}}}"#, rec(50)), Some("ghp"), false, false);
        assert_eq!(r.m.run().await, MigrateResult::Done { series: 2, events: 0 });
        assert_eq!(r.db.lock().unwrap().history.keys().cloned().collect::<Vec<_>>(), ["s1", "s2"]);
        let w = meta_writes(&r);
        assert_eq!(w.len(), 1);
        assert_eq!(w[0].method, "PATCH");
        assert!(w[0].url.contains("/users/u1/meta/migratedFrom.json"), "{}", w[0].url);
        assert_eq!(w[0].body.as_deref(), Some(r#"{"gistId":"g1","eventsGistId":"g2","at":777}"#));
        assert_eq!((r.secrets.token(), r.secrets.gist_id(), r.secrets.events_gist_id()), (None, None, None));
        assert!(w[0].url.starts_with(config::DATABASE_URL));
    }

    #[tokio::test]
    async fn partial_when_the_gist_history_fails_and_the_token_stays() {
        let r = rig(Db::default(), &format!(r#"{{"s2":{}}}"#, rec(50)), Some("ghp"), true, false);
        assert!(matches!(r.m.run().await, MigrateResult::Partial { .. }));
        assert_eq!(r.secrets.token().as_deref(), Some("ghp"));
        assert_eq!(r.secrets.gist_id().as_deref(), Some("g1"));
        assert!(r.db.lock().unwrap().history.contains_key("s2")); // local data still went up
        assert!(meta_writes(&r).is_empty());
    }

    #[tokio::test]
    async fn partial_when_the_events_gist_fails_and_the_token_stays() {
        let r = rig(Db::default(), &format!(r#"{{"s2":{}}}"#, rec(50)), Some("ghp"), false, true);
        assert_eq!(r.m.run().await, MigrateResult::Partial { reason: "ดึงสถิติเก่าจาก gist ไม่ได้".into() });
        assert_eq!(r.secrets.token().as_deref(), Some("ghp"));
        assert!(r.db.lock().unwrap().history.contains_key("s2"));
        assert!(meta_writes(&r).is_empty());
    }

    #[tokio::test]
    async fn no_token_skips_the_gist_and_sends_local_data_only() {
        let r = rig(Db::default(), &format!(r#"{{"s2":{}}}"#, rec(50)), None, false, false);
        assert_eq!(r.m.run().await, MigrateResult::Done { series: 1, events: 0 });
        assert_eq!(r.gist.pulls.load(Ordering::SeqCst), 0);
        assert_eq!(r.db.lock().unwrap().history.keys().cloned().collect::<Vec<_>>(), ["s2"]);
        assert!(meta_writes(&r).is_empty());
    }

    #[tokio::test]
    async fn a_second_run_is_safe_and_sends_nothing_new() {
        let r = rig(Db::default(), &format!(r#"{{"s2":{}}}"#, rec(50)), Some("ghp"), false, false);
        r.m.run().await;
        let before = r.rest.patches().len();
        assert_eq!(r.m.run().await, MigrateResult::Done { series: 2, events: 0 });
        assert_eq!(r.rest.patches().len(), before);
        assert_eq!(meta_writes(&r).len(), 1);
    }

    #[tokio::test]
    async fn a_newer_firebase_record_is_never_overwritten_by_the_old_gist_copy() {
        let mut db = Db::default();
        db.history.insert("s1".into(), rec(300));
        let r = rig(db, "{}", Some("ghp"), false, false);
        r.m.run().await;
        assert_eq!(r.store.snapshot()["s1"]["updated"], 300);
        assert_eq!(r.db.lock().unwrap().history["s1"], rec(300));
    }

    #[tokio::test]
    async fn not_signed_in_is_a_partial() {
        let r = rig(Db::default(), "{}", None, false, false);
        r.secrets.set_fb_uid(None);
        assert_eq!(r.m.run().await, MigrateResult::Partial { reason: "ยังไม่ได้ล็อกอิน".into() });
    }

    #[test]
    fn result_json_shape_matches_the_contract() {
        assert_eq!(serde_json::to_string(&MigrateResult::Done { series: 3, events: 9 }).unwrap(), r#"{"kind":"Done","series":3,"events":9}"#);
        assert_eq!(serde_json::to_string(&partial("x")).unwrap(), r#"{"kind":"Partial","reason":"x"}"#);
    }

    #[tokio::test]
    async fn runs_never_overlap_and_running_reports_pending_work() {
        let active = Arc::new(Counter::new(0));
        let max = Arc::new(Counter::new(0));
        let gate = Arc::new(tokio::sync::Notify::new());
        let (a, mx, g) = (active.clone(), max.clone(), gate.clone());
        let runner = MigrationRunner::from_fn(Arc::new(move || {
            let (a, mx, g) = (a.clone(), mx.clone(), g.clone());
            Box::pin(async move {
                let n = a.fetch_add(1, Ordering::SeqCst) + 1;
                mx.fetch_max(n, Ordering::SeqCst);
                g.notified().await;
                a.fetch_sub(1, Ordering::SeqCst);
                MigrateResult::Done { series: 1, events: 1 }
            })
        }));
        let flips = Arc::new(Counter::new(0));
        let (r1, r2) = (runner.clone(), runner.clone());
        let (f1, f2) = (flips.clone(), flips.clone());
        let t1 = tokio::spawn(async move { r1.run(|| { f1.fetch_add(1, Ordering::SeqCst); }).await });
        let t2 = tokio::spawn(async move { r2.run(|| { f2.fetch_add(1, Ordering::SeqCst); }).await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(runner.running());
        gate.notify_one();
        tokio::time::sleep(Duration::from_millis(50)).await;
        gate.notify_one();
        t1.await.unwrap();
        t2.await.unwrap();
        assert_eq!(max.load(Ordering::SeqCst), 1);
        assert!(!runner.running());
        assert_eq!(flips.load(Ordering::SeqCst), 4);
    }
}
