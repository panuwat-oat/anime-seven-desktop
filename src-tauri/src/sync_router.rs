//! Gist until the user signs in to Firebase, then Firebase. The only owner of the history store's push:
//! everything that used to call `GistSync::schedule_push` goes through here. Port of SyncRouter.kt.
use crate::firebase::auth::FirebaseAuth;
use crate::firebase::history::FirebaseSync;
use crate::gist::{self, GistSync, StateListener, SyncState};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::watch;

/// While the window is minimized the stream is closed; this is how often to look again.
const MINIMIZED_CHECK: Duration = Duration::from_secs(2);

pub struct SyncRouter {
    gist: Arc<GistSync>,
    fb: Arc<FirebaseSync>,
    auth: Arc<FirebaseAuth>,
    using_fb: Arc<AtomicBool>,
    /// Bumped on every sign-in / sign-out call, so the background loop restarts even when `signed_in` stays true
    /// (revoked token, then a new sign-in).
    gen: watch::Sender<u64>,
    listener: Mutex<Option<StateListener>>,
}

impl SyncRouter {
    pub fn new(gist: Arc<GistSync>, fb: Arc<FirebaseSync>, auth: Arc<FirebaseAuth>) -> Arc<Self> {
        let using = auth.signed_in();
        Arc::new(SyncRouter { gist, fb, auth, using_fb: Arc::new(AtomicBool::new(using)), gen: watch::channel(0).0, listener: Mutex::new(None) })
    }

    pub fn using_firebase(&self) -> bool {
        self.using_fb.load(Ordering::SeqCst)
    }
    pub fn firebase(&self) -> &Arc<FirebaseSync> {
        &self.fb
    }
    pub fn gist(&self) -> &Arc<GistSync> {
        &self.gist
    }

    pub fn state(&self) -> SyncState {
        if self.using_firebase() { self.fb.state() } else { self.gist.state() }
    }

    /// The UI "sync" event: only the active backend speaks.
    pub fn set_listener(&self, cb: StateListener) {
        let (u, c) = (self.using_fb.clone(), cb.clone());
        self.gist.set_listener(Arc::new(move |s| {
            if !u.load(Ordering::SeqCst) {
                c(s)
            }
        }));
        let u = self.using_fb.clone();
        let c = cb.clone();
        self.fb.set_listener(Arc::new(move |s| {
            if u.load(Ordering::SeqCst) {
                c(s)
            }
        }));
        *self.listener.lock().unwrap() = Some(cb);
    }

    /// Call after sign-in / sign-out / a finished migration: switches the backend (the background loop restarts on it,
    /// the state follows it).
    pub fn on_signed_in_changed(&self) {
        self.gist.resync_state();
        self.fb.signed_in_changed();
        self.using_fb.store(self.auth.signed_in(), Ordering::SeqCst);
        self.gen.send_modify(|g| *g += 1);
        if let Some(l) = self.listener.lock().unwrap().clone() {
            l(&self.state());
        }
    }

    /// Background / on-focus pull.
    pub async fn pull(self: &Arc<Self>) -> Result<(), String> {
        if self.using_firebase() { self.fb.pull().await.map_err(|e| e.msg) } else { self.gist.poll().await }
    }

    /// Push what is pending (window closing).
    pub async fn push(self: &Arc<Self>) -> Result<(), String> {
        if self.using_firebase() { self.fb.push().await.map_err(|e| e.msg) } else { self.gist.push().await }
    }

    /// The user asked for it.
    pub async fn sync_now(self: &Arc<Self>) -> Result<(), String> {
        if self.using_firebase() { self.fb.sync_now().await.map_err(|e| e.msg) } else { self.gist.sync_now().await }
    }

    pub fn schedule_push(&self, now: bool) {
        // the Arcs are cloned inside the backends' own timers; here only the choice is made
        if self.using_firebase() { self.fb.schedule_push(now) } else { self.gist.schedule_push(now) }
    }

    pub fn is_dirty(&self) -> bool {
        if self.using_firebase() { self.fb.is_dirty() } else { self.gist.is_dirty() }
    }

    pub fn generation(&self) -> u64 {
        *self.gen.borrow()
    }

    /// Resolves once the generation differs from `g`.
    pub async fn wait_changed(&self, g: u64) {
        let mut rx = self.gen.subscribe();
        while *rx.borrow_and_update() == g {
            if rx.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
        }
    }

    /// Keeps this device current: gist = a conditional GET every 20 s; Firebase = pull + live stream while the window is
    /// not minimized. Restarts on the right backend whenever the router switches. Runs for the life of the app.
    pub async fn run_background(self: Arc<Self>, minimized: impl Fn() -> bool + Send + Sync + 'static) {
        if !self.using_firebase() {
            let _ = self.gist.poll().await;
        }
        loop {
            let g = self.generation();
            if self.using_firebase() {
                if minimized() {
                    tokio::select! {
                        _ = tokio::time::sleep(MINIMIZED_CHECK) => {}
                        _ = self.wait_changed(g) => {}
                    }
                    continue;
                }
                tokio::select! {
                    _ = self.fb.live_loop() => self.wait_changed(g).await, // signed out or revoked: idle until something changes
                    _ = async { while !minimized() { tokio::time::sleep(MINIMIZED_CHECK).await } } => {}
                    _ = self.wait_changed(g) => {}
                }
            } else {
                tokio::select! {
                    _ = tokio::time::sleep(self.gist.backoff(gist::POLL_EVERY)) => {
                        if !minimized() {
                            let _ = self.gist.poll().await;
                        }
                    }
                    _ = self.wait_changed(g) => {
                        let _ = self.gist.poll().await;
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::firebase::rest::fake::FakeRest;
    use crate::store::{HistoryStore, MemSecrets, Secrets};
    use serde_json::{json, Map};

    struct Rig {
        router: Arc<SyncRouter>,
        secrets: Arc<MemSecrets>,
        rest: Arc<FakeRest>,
        store: Arc<HistoryStore>,
    }

    fn rig(signed_in: bool) -> Rig {
        let dir = std::env::temp_dir().join(format!("a7-router-{}-{}", std::process::id(), crate::store::now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = Arc::new(HistoryStore::new(dir.join("h.json")));
        let secrets = Arc::new(MemSecrets::default());
        if signed_in {
            secrets.set_fb_uid(Some("u1"));
            secrets.set_fb_refresh_token(Some("r"));
        }
        let rest = FakeRest::new(|r| if r.method == "GET" { (200, "null".into()) } else { (200, "{}".into()) });
        let auth = FirebaseAuth::with(rest.clone(), secrets.clone(), false, None, Arc::new(|| 0), Arc::new(|_| Box::pin(async {})));
        let fb = FirebaseSync::with(store.clone(), auth.clone(), rest.clone(), Duration::from_millis(10), Duration::from_millis(1), Arc::new(|_| Box::pin(async {})));
        let gist = GistSync::with(store.clone(), secrets.clone(), Arc::new(NoGist), Duration::from_secs(60), Duration::from_millis(1), false);
        Rig { router: SyncRouter::new(gist, fb, auth), secrets, rest, store }
    }

    /// A gist transport that must never be reached while Firebase is the backend.
    struct NoGist;
    impl gist::Transport for NoGist {
        fn gh<'a>(&'a self, _m: &'a str, _p: &'a str, _t: &'a str, _b: Option<serde_json::Value>) -> gist::BoxFut<'a, Result<serde_json::Value, String>> {
            Box::pin(async { Err("gist must not be used".to_string()) })
        }
        fn raw<'a>(&'a self, _u: &'a str) -> gist::BoxFut<'a, Result<String, String>> {
            Box::pin(async { Err("gist must not be used".to_string()) })
        }
    }

    #[tokio::test]
    async fn picks_the_backend_from_the_sign_in_and_switches() {
        let r = rig(false);
        assert!(!r.router.using_firebase());
        assert_eq!(r.router.state(), SyncState::Off);
        let g = r.router.generation();
        r.secrets.set_fb_uid(Some("u1"));
        r.secrets.set_fb_refresh_token(Some("r"));
        r.router.on_signed_in_changed();
        assert!(r.router.using_firebase());
        assert_ne!(r.router.generation(), g);
        assert!(matches!(r.router.state(), SyncState::Idle { .. }));
        r.secrets.clear_firebase();
        r.router.on_signed_in_changed();
        assert!(!r.router.using_firebase());
        assert_eq!(r.router.state(), SyncState::Off); // no GitHub token: Off
    }

    #[tokio::test]
    async fn store_changes_go_to_firebase_when_signed_in_and_never_to_the_gist() {
        let r = rig(true);
        let mut p = Map::new();
        p.insert("ep".into(), json!(2));
        let router = r.router.clone();
        r.store.set_listener(Arc::new(move |_, push| {
            if let Some(now) = push {
                router.schedule_push(now);
            }
        }));
        r.store.update("a", &p, true);
        for _ in 0..100 {
            if !r.rest.patches().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(r.rest.patches().len(), 1);
        assert!(r.rest.patches()[0].url.contains("/users/u1/history.json"));
    }

    #[tokio::test]
    async fn only_the_active_backend_emits_sync_events() {
        let r = rig(false);
        let seen = Arc::new(Mutex::new(vec![]));
        let s = seen.clone();
        r.router.set_listener(Arc::new(move |st| s.lock().unwrap().push(st.clone())));
        r.secrets.set_fb_uid(Some("u1"));
        r.secrets.set_fb_refresh_token(Some("r"));
        r.router.on_signed_in_changed();
        let before = seen.lock().unwrap().len();
        assert!(before >= 1);
        r.router.gist().disconnect(); // gist state changes are ignored now
        assert_eq!(seen.lock().unwrap().len(), before);
    }

    #[tokio::test]
    async fn wait_changed_resolves_on_a_bump_and_not_before() {
        let r = rig(false);
        let g = r.router.generation();
        assert!(tokio::time::timeout(Duration::from_millis(30), r.router.wait_changed(g)).await.is_err());
        let router = r.router.clone();
        let t = tokio::spawn(async move { router.wait_changed(g).await });
        tokio::time::sleep(Duration::from_millis(10)).await;
        r.router.on_signed_in_changed();
        tokio::time::timeout(Duration::from_secs(1), t).await.unwrap().unwrap();
    }
}
