//! history.json + settings.json in the app data dir, and the token / gist id secret store.
use crate::history::{self as H, History, SkipTimes};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

pub fn atomic_write(file: &Path, text: &str) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut tmp = file.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    std::fs::write(&tmp, text)?;
    if std::fs::rename(&tmp, file).is_err() {
        let _ = std::fs::remove_file(file);
        std::fs::rename(&tmp, file)?;
    }
    Ok(())
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Called after any change (local or merged); `push` = Some(true) push now, Some(false) throttled, None = no push.
pub type HistListener = Arc<dyn Fn(&History, Option<bool>) + Send + Sync>;

/// Local watch history persisted to a JSON file (atomic write). Port of HistoryStore.kt.
pub struct HistoryStore {
    file: PathBuf,
    h: Mutex<History>,
    listener: RwLock<Option<HistListener>>,
}

impl HistoryStore {
    pub fn new(file: PathBuf) -> Self {
        let h = std::fs::read_to_string(&file).ok().and_then(|t| H::parse_history(&t).ok()).unwrap_or_default();
        HistoryStore { file, h: Mutex::new(h), listener: RwLock::new(None) }
    }
    pub fn set_listener(&self, l: HistListener) {
        *self.listener.write().unwrap() = Some(l);
    }
    pub fn snapshot(&self) -> History {
        self.h.lock().unwrap().clone()
    }
    /// True when the live record for `slug` is already marked done.
    pub fn is_done(&self, slug: &str) -> bool {
        self.h.lock().unwrap().get(slug).and_then(|v| v.as_object()).map(|r| !H::is_deleted(r) && r.get("done").and_then(|d| d.as_bool()).unwrap_or(false)).unwrap_or(false)
    }
    pub fn skip_for(&self, slug: &str) -> SkipTimes {
        H::skip_for(slug, self.h.lock().unwrap().get(slug).and_then(|v| v.as_object()))
    }

    pub fn update(&self, slug: &str, patch: &Map<String, Value>, push_now: bool) {
        self.mutate(Some(push_now), |h| H::update_record(h, slug, patch, now_ms()));
    }
    pub fn mark_watched(&self, slug: &str, ep: i64) {
        // a newly watched episode goes out right away (no-op, hence no event, when ep was already marked)
        self.mutate(Some(true), |h| H::mark_watched_in(h, slug, ep));
    }
    pub fn set_skip(&self, slug: &str, intro_end: Option<f64>, outro_skip: Option<f64>) {
        self.mutate(Some(true), |h| H::set_skip_in(h, slug, intro_end, outro_skip, now_ms()));
    }
    pub fn delete(&self, slug: &str) {
        self.mutate(Some(true), |h| H::delete_in(h, slug, now_ms()));
    }
    /// Used by sync: merge what the gist holds, under the store lock so a save made meanwhile is never lost.
    /// Does not trigger a push.
    pub fn merge_remote(&self, remote: &History) {
        self.mutate(None, |h| H::merge_hist(h, remote));
    }

    fn mutate(&self, push: Option<bool>, f: impl FnOnce(&History) -> History) {
        let next = {
            let mut cur = self.h.lock().unwrap();
            let next = f(&cur);
            if next == *cur {
                return;
            }
            let _ = atomic_write(&self.file, &H::history_to_string(&next));
            *cur = next.clone();
            next
        };
        if let Some(l) = self.listener.read().unwrap().clone() {
            l(&next, push);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub auto_next: bool,
    pub rate: f64,
    pub mini_on_minimize: bool,
    pub panel_open: bool,
    pub volume: f64,
    pub muted: bool,
    /// Watch page: video full width with the episode list underneath (`T`). Old settings files lack it -> false.
    pub theater: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { auto_next: true, rate: 1.0, mini_on_minimize: false, panel_open: true, volume: 1.0, muted: false, theater: false }
    }
}

/// Device-local settings (not synced).
pub struct SettingsStore {
    file: PathBuf,
    s: Mutex<Settings>,
}

impl SettingsStore {
    pub fn new(file: PathBuf) -> Self {
        let s = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        SettingsStore { file, s: Mutex::new(s) }
    }
    pub fn get(&self) -> Settings {
        self.s.lock().unwrap().clone()
    }
    /// Merge a partial JSON object into the settings.
    pub fn set(&self, partial: &Value) -> Settings {
        let mut cur = self.s.lock().unwrap();
        let mut v = serde_json::to_value(&*cur).unwrap();
        if let (Some(dst), Some(src)) = (v.as_object_mut(), partial.as_object()) {
            for (k, x) in src {
                if dst.contains_key(k) {
                    dst.insert(k.clone(), x.clone());
                }
            }
        }
        if let Ok(n) = serde_json::from_value::<Settings>(v) {
            *cur = n;
        }
        let _ = atomic_write(&self.file, &serde_json::to_string(&*cur).unwrap());
        cur.clone()
    }
}

/// GitHub token + gist ids and the Firebase sign-in. The real implementation is the OS credential store via `keyring`.
pub trait Secrets: Send + Sync {
    fn token(&self) -> Option<String>;
    fn set_token(&self, v: Option<&str>);
    fn gist_id(&self) -> Option<String>;
    fn set_gist_id(&self, v: Option<&str>);
    /// Id of the separate events gist (stats log). Cleared together with the token.
    fn events_gist_id(&self) -> Option<String>;
    fn set_events_gist_id(&self, v: Option<&str>);
    fn fb_refresh_token(&self) -> Option<String>;
    fn set_fb_refresh_token(&self, v: Option<&str>);
    fn fb_uid(&self) -> Option<String>;
    fn set_fb_uid(&self, v: Option<&str>);
    fn fb_email(&self) -> Option<String>;
    fn set_fb_email(&self, v: Option<&str>);
    fn clear(&self) {
        self.set_token(None);
        self.set_gist_id(None);
        self.set_events_gist_id(None);
    }
    /// Everything the Firebase sign-in stored (the GitHub side is left alone).
    fn clear_firebase(&self) {
        self.set_fb_refresh_token(None);
        self.set_fb_uid(None);
        self.set_fb_email(None);
    }
    /// The old gist sync after a finished migration: token + both gist ids.
    fn clear_gist(&self) {
        self.clear();
    }
}

pub struct KeyringSecrets {
    service: &'static str,
    /// Per entry name: None = not read yet, Some(None) = known empty.
    cache: Mutex<HashMap<&'static str, Option<String>>>,
}

impl KeyringSecrets {
    pub fn new() -> Self {
        // a debug run against the Firebase emulator must never see (or migrate away) the real GitHub token
        let service = if crate::firebase::config::emulator().is_some() { "anime-seven-desktop-emulator" } else { "anime-seven-desktop" };
        KeyringSecrets { service, cache: Mutex::new(HashMap::new()) }
    }
    fn entry(&self, name: &str) -> Option<keyring::Entry> {
        keyring::Entry::new(self.service, name).ok()
    }
    fn get(&self, name: &'static str) -> Option<String> {
        let mut c = self.cache.lock().unwrap();
        c.entry(name).or_insert_with(|| self.entry(name)?.get_password().ok().filter(|s| !s.is_empty())).clone()
    }
    fn put(&self, name: &'static str, v: Option<&str>) {
        if let Some(e) = self.entry(name) {
            match v {
                Some(s) => {
                    let _ = e.set_password(s);
                }
                None => {
                    let _ = e.delete_credential();
                }
            }
        }
        self.cache.lock().unwrap().insert(name, v.map(|s| s.to_string()));
    }
}

impl Secrets for KeyringSecrets {
    fn token(&self) -> Option<String> {
        self.get("github-token")
    }
    fn set_token(&self, v: Option<&str>) {
        self.put("github-token", v);
    }
    fn gist_id(&self) -> Option<String> {
        self.get("gist-id")
    }
    fn set_gist_id(&self, v: Option<&str>) {
        self.put("gist-id", v);
    }
    fn events_gist_id(&self) -> Option<String> {
        self.get("events-gist-id")
    }
    fn set_events_gist_id(&self, v: Option<&str>) {
        self.put("events-gist-id", v);
    }
    fn fb_refresh_token(&self) -> Option<String> {
        self.get("fb-refresh-token")
    }
    fn set_fb_refresh_token(&self, v: Option<&str>) {
        self.put("fb-refresh-token", v);
    }
    fn fb_uid(&self) -> Option<String> {
        self.get("fb-uid")
    }
    fn set_fb_uid(&self, v: Option<&str>) {
        self.put("fb-uid", v);
    }
    fn fb_email(&self) -> Option<String> {
        self.get("fb-email")
    }
    fn set_fb_email(&self, v: Option<&str>) {
        self.put("fb-email", v);
    }
}

#[derive(Default)]
pub struct MemSecrets(Mutex<HashMap<&'static str, String>>);
impl MemSecrets {
    fn get(&self, k: &'static str) -> Option<String> {
        self.0.lock().unwrap().get(k).cloned()
    }
    fn put(&self, k: &'static str, v: Option<&str>) {
        let mut m = self.0.lock().unwrap();
        match v {
            Some(s) => m.insert(k, s.to_string()),
            None => m.remove(k),
        };
    }
}
impl Secrets for MemSecrets {
    fn token(&self) -> Option<String> {
        self.get("github-token")
    }
    fn set_token(&self, v: Option<&str>) {
        self.put("github-token", v);
    }
    fn gist_id(&self) -> Option<String> {
        self.get("gist-id")
    }
    fn set_gist_id(&self, v: Option<&str>) {
        self.put("gist-id", v);
    }
    fn events_gist_id(&self) -> Option<String> {
        self.get("events-gist-id")
    }
    fn set_events_gist_id(&self, v: Option<&str>) {
        self.put("events-gist-id", v);
    }
    fn fb_refresh_token(&self) -> Option<String> {
        self.get("fb-refresh-token")
    }
    fn set_fb_refresh_token(&self, v: Option<&str>) {
        self.put("fb-refresh-token", v);
    }
    fn fb_uid(&self) -> Option<String> {
        self.get("fb-uid")
    }
    fn set_fb_uid(&self, v: Option<&str>) {
        self.put("fb-uid", v);
    }
    fn fb_email(&self) -> Option<String> {
        self.get("fb-email")
    }
    fn set_fb_email(&self, v: Option<&str>) {
        self.put("fb-email", v);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::{rec, updated_of};
    use serde_json::json;

    fn tmpdir(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("a7-test-{n}-{}", now_ms()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn store_persists_atomically_and_reloads() {
        let dir = tmpdir("hs");
        let f = dir.join("history.json");
        let s = HistoryStore::new(f.clone());
        let mut p = Map::new();
        p.insert("ep".into(), json!(2));
        s.update("a", &p, false);
        s.mark_watched("a", 1);
        s.set_skip("a", Some(10.0), Some(20.0));
        let s2 = HistoryStore::new(f.clone());
        assert_eq!(s.snapshot(), s2.snapshot());
        assert_eq!(s2.skip_for("a"), SkipTimes { intro_end: 10.0, outro_skip: 20.0 });
        s2.delete("a");
        assert!(H::is_deleted(rec(&HistoryStore::new(f.clone()).snapshot()["a"]).unwrap()));
        assert!(!dir.join("history.json.tmp").exists());
        assert!(updated_of(rec(&s2.snapshot()["a"]).unwrap()) > 0);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn listener_gets_push_flag() {
        let dir = tmpdir("hl");
        let s = HistoryStore::new(dir.join("h.json"));
        let seen = Arc::new(Mutex::new(vec![]));
        let sc = seen.clone();
        s.set_listener(Arc::new(move |_, p| sc.lock().unwrap().push(p)));
        let mut p = Map::new();
        p.insert("ep".into(), json!(1));
        s.update("a", &p, false);
        p.insert("ep".into(), json!(2)); // a real change: same-millisecond calls would otherwise be a no-op
        s.update("a", &p, true);
        s.mark_watched("a", 5);
        s.mark_watched("a", 5); // no change -> no event
        assert_eq!(*seen.lock().unwrap(), vec![Some(false), Some(true), Some(true)]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn settings_merge_partial() {
        let dir = tmpdir("st");
        let s = SettingsStore::new(dir.join("s.json"));
        assert!(s.get().auto_next);
        let n = s.set(&json!({"rate": 1.5, "autoNext": false, "bogus": 1}));
        assert_eq!((n.rate, n.auto_next), (1.5, false));
        assert_eq!(SettingsStore::new(dir.join("s.json")).get().rate, 1.5);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn old_settings_file_without_theater_loads_with_default() {
        let dir = tmpdir("st-old");
        let f = dir.join("s.json");
        std::fs::write(&f, r#"{"autoNext":false,"rate":1.25,"miniOnMinimize":false,"panelOpen":false,"volume":0.4,"muted":true}"#).unwrap();
        let s = SettingsStore::new(f.clone());
        let g = s.get();
        assert_eq!((g.auto_next, g.rate, g.panel_open, g.volume, g.muted, g.theater), (false, 1.25, false, 0.4, true, false));
        let n = s.set(&json!({"theater": true}));
        assert!(n.theater);
        assert!(SettingsStore::new(f).get().theater);
        let _ = std::fs::remove_dir_all(dir);
    }
}
