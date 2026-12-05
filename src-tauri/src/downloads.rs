//! Offline downloads, storage + pure rules (docs/offline-download.md; Android twin: download/*.kt).
//!
//! * [`DlStore`]: `<root>/files/<sha256(store_key)>` + `<root>/index.json`.
//! * [`store_key`]: what identifies a stored resource (plasmacdn: host + path, the token query changes every resolve).
//! * budget (estimate / fits / usage), planner (what to prefetch / evict) and HLS playlist helpers: no I/O.
//!
//! The worker that actually downloads lives in `dl_worker.rs`.
use crate::history::{is_deleted, rec, updated_of, watched_of, History};
use crate::store::atomic_write;
use crate::videoproto::is_plasma_host;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock};
use url::Url;

pub const MB: u64 = 1024 * 1024;
pub const GB: u64 = 1024 * MB;
/// Size estimate of one episode (~1080p, 20 min).
pub const EST_BYTES_PER_EP: u64 = 350 * MB;
/// 4hd / 123-HD episodes are ~45 min series episodes (1080p).
pub const EST_BYTES_PER_EP_4HD: u64 = 800 * MB;

pub const RECENT_DAYS: i64 = 14;
pub const NEXT_COUNT: usize = 3;
pub const MAX_TOTAL: usize = 8;
pub const KEEP_WATCHED: usize = 2;

pub const GONE: &str = "ไฟล์ต้นทางหายแล้ว";
pub const NET_LOST: &str = "เน็ตหลุด";
pub const FAILED: &str = "โหลดไม่สำเร็จ";

// ---------------------------------------------------------------- keys

/// `"<slug>#<ep>"`, the same slugs / numbers as history.
pub fn key(slug: &str, ep: i64) -> String {
    format!("{slug}#{ep}")
}

pub fn parse_key(k: &str) -> Option<(String, i64)> {
    let i = k.rfind('#')?;
    if i == 0 {
        return None;
    }
    let ep = k[i + 1..].parse().ok()?;
    Some((k[..i].to_string(), ep))
}

/// Identity of a stored resource. plasmacdn (4hd): `host + path`, because the token query changes on every resolve
/// while the path stays; 123-HD (24playerhd + its rotating segment hosts): `hdr:` + path only (no host, no query), because
/// the segment host changes between episodes / servers; every other host: the full (normalized) URL without fragment.
pub fn store_key(url: &str) -> String {
    let Ok(mut u) = Url::parse(url) else { return url.to_string() };
    if u.host_str().map(is_plasma_host).unwrap_or(false) {
        return format!("{}{}", u.host_str().unwrap_or(""), u.path());
    }
    if u.host_str().map(crate::hdr::is_hdr_host).unwrap_or(false) || crate::hdr::is_segment_path(u.path()) {
        return format!("hdr:{}", u.path());
    }
    u.set_fragment(None);
    u.to_string()
}

fn hash_key(k: &str) -> String {
    let d = Sha256::digest(k.as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect()
}

// ---------------------------------------------------------------- model

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum DlState {
    #[default]
    Queued,
    Downloading,
    Paused,
    Done,
    Failed,
}

/// One episode of the index. `files` = store keys of everything written for it (never sent to the UI).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DlEntry {
    pub state: DlState,
    pub bytes: u64,
    pub percent: f64,
    pub manual: bool,
    pub updated_ms: i64,
    pub play_id: i64,
    /// Episode page (4hd / FairyAnime resolve from it).
    pub url: String,
    pub series_id: i64,
    pub series_title: String,
    pub poster: String,
    /// Thai, user-facing reason when Failed.
    pub error: String,
    /// The original upstream master / manifest URL used for the download (offline play).
    pub manifest_url: String,
    pub files: Vec<String>,
}

/// What the UI sees: the entry without `files` plus the live speed.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DlStatus {
    pub state: DlState,
    pub bytes: u64,
    pub percent: f64,
    pub manual: bool,
    pub updated_ms: i64,
    pub play_id: i64,
    pub url: String,
    pub series_id: i64,
    pub series_title: String,
    pub poster: String,
    pub error: String,
    pub manifest_url: String,
    /// bytes / second of the running episode, 0 otherwise.
    pub speed: u64,
}

impl DlEntry {
    pub fn status(&self, speed: u64) -> DlStatus {
        DlStatus {
            state: self.state,
            bytes: self.bytes,
            percent: self.percent,
            manual: self.manual,
            updated_ms: self.updated_ms,
            play_id: self.play_id,
            url: self.url.clone(),
            series_id: self.series_id,
            series_title: self.series_title.clone(),
            poster: self.poster.clone(),
            error: self.error.clone(),
            manifest_url: self.manifest_url.clone(),
            speed,
        }
    }
}

pub type Index = BTreeMap<String, DlEntry>;

/// Parses index.json; anything unreadable gives an empty index. `downloading` becomes `queued` (the app was closed).
pub fn parse_index(text: &str) -> Index {
    let mut idx: Index = serde_json::from_str(text).unwrap_or_default();
    for e in idx.values_mut() {
        if e.state == DlState::Downloading {
            e.state = DlState::Queued;
        }
    }
    idx
}

pub fn index_to_string(i: &Index) -> String {
    serde_json::to_string(i).unwrap_or_else(|_| "{}".into())
}

// ---------------------------------------------------------------- settings

/// Device-local, not synced. `dir` empty = the default directory.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct DlSettings {
    pub auto_prefetch: bool,
    pub cap_gb: u64,
    pub dir: String,
}

impl Default for DlSettings {
    fn default() -> Self {
        DlSettings { auto_prefetch: true, cap_gb: 50, dir: String::new() }
    }
}

impl DlSettings {
    pub fn load(file: &Path) -> DlSettings {
        let mut s: DlSettings = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        if ![25, 50, 100].contains(&s.cap_gb) {
            s.cap_gb = 50;
        }
        s
    }
    pub fn save(&self, file: &Path) {
        let _ = atomic_write(file, &serde_json::to_string(self).unwrap_or_default());
    }
    pub fn cap_bytes(&self) -> u64 {
        self.cap_gb * GB
    }
}

// ---------------------------------------------------------------- store

/// Files + index of the downloads directory. The index is held in memory; [`DlStore::save`] writes it atomically.
pub struct DlStore {
    root: RwLock<PathBuf>,
    index: Mutex<Index>,
}

impl DlStore {
    pub fn open(root: PathBuf) -> DlStore {
        let idx = std::fs::read_to_string(root.join("index.json")).map(|t| parse_index(&t)).unwrap_or_default();
        DlStore { root: RwLock::new(root), index: Mutex::new(idx) }
    }

    pub fn root(&self) -> PathBuf {
        self.root.read().unwrap().clone()
    }
    pub fn files_dir(&self) -> PathBuf {
        self.root().join("files")
    }
    pub fn file_path(&self, store_key: &str) -> PathBuf {
        self.files_dir().join(hash_key(store_key))
    }

    /// Switches to another directory (the files were moved there already) and reloads its index.
    pub fn set_root(&self, root: PathBuf) {
        let idx = std::fs::read_to_string(root.join("index.json")).map(|t| parse_index(&t)).unwrap_or_default();
        *self.root.write().unwrap() = root;
        *self.index.lock().unwrap() = idx;
    }

    pub async fn read_file(&self, store_key: &str) -> Option<Vec<u8>> {
        let p = self.file_path(store_key);
        tokio::task::spawn_blocking(move || std::fs::read(p).ok()).await.ok().flatten()
    }
    pub fn read_file_sync(&self, store_key: &str) -> Option<Vec<u8>> {
        std::fs::read(self.file_path(store_key)).ok()
    }
    pub fn file_len(&self, store_key: &str) -> Option<u64> {
        std::fs::metadata(self.file_path(store_key)).ok().map(|m| m.len())
    }
    /// Atomic (tmp + rename) so a half-written segment never looks complete.
    pub fn write_file(&self, store_key: &str, bytes: &[u8]) -> std::io::Result<()> {
        let p = self.file_path(store_key);
        if let Some(d) = p.parent() {
            std::fs::create_dir_all(d)?;
        }
        let tmp = p.with_extension("tmp");
        std::fs::write(&tmp, bytes)?;
        if std::fs::rename(&tmp, &p).is_err() {
            let _ = std::fs::remove_file(&p);
            std::fs::rename(&tmp, &p)?;
        }
        Ok(())
    }
    pub fn remove_file(&self, store_key: &str) {
        let _ = std::fs::remove_file(self.file_path(store_key));
    }

    pub fn snapshot(&self) -> Index {
        self.index.lock().unwrap().clone()
    }
    pub fn get(&self, key: &str) -> Option<DlEntry> {
        self.index.lock().unwrap().get(key).cloned()
    }
    pub fn insert(&self, key: &str, e: DlEntry) {
        self.index.lock().unwrap().insert(key.to_string(), e);
    }
    /// Mutates an entry in memory (None when it does not exist). Call [`DlStore::save`] to persist.
    pub fn update<R>(&self, key: &str, f: impl FnOnce(&mut DlEntry) -> R) -> Option<R> {
        self.index.lock().unwrap().get_mut(key).map(f)
    }

    /// Records that `store_key` was written for `key`. False when the entry is gone (cancelled / deleted meanwhile):
    /// the caller must then delete the file it just wrote.
    pub fn add_file(&self, key: &str, store_key: &str) -> bool {
        match self.index.lock().unwrap().get_mut(key) {
            Some(e) => {
                if !e.files.iter().any(|f| f == store_key) {
                    e.files.push(store_key.to_string());
                }
                true
            }
            None => false,
        }
    }

    /// Removes the entry and every file of it that no other entry references.
    pub fn remove(&self, key: &str) -> Option<DlEntry> {
        let (e, doomed) = {
            let mut idx = self.index.lock().unwrap();
            let e = idx.remove(key)?;
            let used: HashSet<&String> = idx.values().flat_map(|o| o.files.iter()).collect();
            let doomed: Vec<String> = e.files.iter().filter(|f| !used.contains(f)).cloned().collect();
            (e, doomed)
        };
        for f in &doomed {
            self.remove_file(f);
        }
        Some(e)
    }

    pub fn save(&self) {
        let text = index_to_string(&self.index.lock().unwrap());
        let _ = atomic_write(&self.root().join("index.json"), &text);
    }
}

// ---------------------------------------------------------------- budget

/// Expected size of one episode of `slug`: the average of its finished downloads, else 800 MB for `4hd-*`, else 350 MB.
pub fn per_ep(slug: &str, idx: &Index) -> u64 {
    let done: Vec<u64> = idx
        .iter()
        .filter(|(k, e)| e.state == DlState::Done && e.bytes > 0 && parse_key(k).is_some_and(|(s, _)| s == slug))
        .map(|(_, e)| e.bytes)
        .collect();
    if !done.is_empty() {
        return done.iter().sum::<u64>() / done.len() as u64;
    }
    default_per_ep(slug)
}

pub fn default_per_ep(slug: &str) -> u64 {
    if slug.starts_with("4hd-") || slug.starts_with("hdr-") {
        EST_BYTES_PER_EP_4HD
    } else {
        EST_BYTES_PER_EP
    }
}

/// Bytes manual downloads hold: finished ones by real size, unfinished (queued / downloading / paused) at the estimate
/// (or what is written already, if more); failed ones hold nothing worth counting.
pub fn manual_bytes(idx: &Index) -> u64 {
    idx.iter()
        .filter(|(_, e)| e.manual)
        .map(|(k, e)| match e.state {
            DlState::Done => e.bytes,
            DlState::Queued | DlState::Downloading | DlState::Paused => {
                let est = parse_key(k).map(|(s, _)| per_ep(&s, idx)).unwrap_or(EST_BYTES_PER_EP);
                est.max(e.bytes)
            }
            DlState::Failed => 0,
        })
        .sum()
}

/// May `add` more bytes (the new estimate) be queued: manual bytes + add must stay within the cap and add must fit the free disk.
pub fn fits(manual: u64, add: u64, cap: u64, free_disk: u64) -> bool {
    manual.saturating_add(add) <= cap && add <= free_disk
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub total: u64,
    pub manual: u64,
    pub auto: u64,
    pub free_disk: u64,
    pub cap: u64,
}

/// Real bytes on disk (everything written so far), split into manual / automatic.
pub fn usage(idx: &Index, free_disk: u64, cap: u64) -> Usage {
    let manual: u64 = idx.values().filter(|e| e.manual).map(|e| e.bytes).sum();
    let auto: u64 = idx.values().filter(|e| !e.manual).map(|e| e.bytes).sum();
    Usage { total: manual + auto, manual, auto, free_disk, cap }
}

// ---------------------------------------------------------------- planner (port of PrefetchPlanner.kt)

#[derive(Clone, Debug, PartialEq)]
pub struct PlanEp {
    pub ep: i64,
    pub play_id: i64,
    pub url: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Planned {
    pub slug: String,
    pub ep: i64,
    pub play_id: i64,
    pub url: String,
}

fn num_of(r: &Map<String, Value>, k: &str) -> Option<i64> {
    r.get(k).and_then(|v| v.as_f64()).map(|x| x as i64)
}
fn rec_ep(r: &Map<String, Value>) -> i64 {
    num_of(r, "ep").unwrap_or(1)
}
fn rec_done(r: &Map<String, Value>) -> bool {
    r.get("done").and_then(|v| v.as_bool()).unwrap_or(false)
}

/// Series whose records are recent enough to be worth prefetching (not deleted, not YouTube), most recent first.
pub fn candidates(h: &History, now: i64) -> Vec<(String, Map<String, Value>)> {
    let cutoff = now - RECENT_DAYS * 24 * 60 * 60 * 1000;
    let mut v: Vec<(String, Map<String, Value>)> = h
        .iter()
        .filter_map(|(slug, val)| rec(val).map(|r| (slug.clone(), r.clone())))
        .filter(|(slug, r)| {
            !is_deleted(r)
                && updated_of(r) >= cutoff
                && !slug.starts_with("yt-")
                && !r.get("seriesUrl").and_then(|u| u.as_str()).is_some_and(|u| u.contains("youtube.com"))
        })
        .collect();
    v.sort_by(|a, b| updated_of(&b.1).cmp(&updated_of(&a.1)));
    v
}

/// Episodes to hold: for each recent series (newest first) the current episode if not finished, then the next
/// [`NEXT_COUNT`]; watched ones and `exclude`d ones (manual) are skipped; at most `max_total`.
pub fn plan(h: &History, episodes: &HashMap<String, Vec<PlanEp>>, now: i64, max_total: usize, exclude: &dyn Fn(&str, i64) -> bool) -> Vec<Planned> {
    let mut out: Vec<Planned> = vec![];
    for (slug, r) in candidates(h, now) {
        let Some(eps) = episodes.get(&slug) else { continue };
        let mut eps: Vec<&PlanEp> = eps.iter().collect();
        eps.sort_by_key(|e| e.ep);
        let watched: HashSet<i64> = watched_of(&r).into_iter().collect();
        let current = rec_ep(&r);
        let mut wanted: Vec<&PlanEp> = vec![];
        if !rec_done(&r) {
            if let Some(e) = eps.iter().find(|e| e.ep == current) {
                wanted.push(e);
            }
        }
        wanted.extend(eps.iter().filter(|e| e.ep > current).take(NEXT_COUNT));
        for e in wanted {
            if watched.contains(&e.ep) || exclude(&slug, e.ep) {
                continue;
            }
            if out.len() >= max_total {
                return out;
            }
            out.push(Planned { slug: slug.clone(), ep: e.ep, play_id: e.play_id, url: e.url.clone() });
        }
    }
    out
}

/// Of the episodes we hold, those that may go: watched and older than the [`KEEP_WATCHED`] highest watched ones
/// of their series. A series gone from history (or deleted) is left alone.
pub fn evictable(h: &History, held: &[(String, i64)]) -> Vec<(String, i64)> {
    held.iter()
        .filter(|(slug, ep)| {
            let Some(r) = h.get(slug).and_then(rec) else { return false };
            if is_deleted(r) {
                return false;
            }
            let mut watched = watched_of(r);
            if !watched.contains(ep) {
                return false;
            }
            watched.sort_unstable_by(|a, b| b.cmp(a));
            !watched.iter().take(KEEP_WATCHED).any(|w| w == ep)
        })
        .cloned()
        .collect()
}

/// Finished downloads the prefetcher may manage: everything except what the user chose by hand.
pub fn auto_held(idx: &Index) -> Vec<(String, i64)> {
    idx.iter().filter(|(_, e)| e.state == DlState::Done && !e.manual).filter_map(|(k, _)| parse_key(k)).collect()
}

/// Changes when the set of (slug, ep, done, watched count) of the candidate series changes: the replan trigger.
pub fn signature(h: &History, now: i64) -> String {
    let mut parts: Vec<String> = candidates(h, now)
        .iter()
        .map(|(s, r)| format!("{s}:{}:{}:{}", rec_ep(r), rec_done(r), watched_of(r).len()))
        .collect();
    parts.sort();
    parts.join("|")
}

// ---------------------------------------------------------------- HLS playlists

pub fn is_master(text: &str) -> bool {
    text.contains("#EXT-X-STREAM-INF")
}

fn join(base: &str, r: &str) -> Option<String> {
    Url::parse(base).ok()?.join(r).ok().map(|u| u.to_string())
}

fn attr<'a>(line: &'a str, name: &str) -> Option<&'a str> {
    let pat = format!("{name}=\"");
    let i = line.find(&pat)? + pat.len();
    let j = line[i..].find('"')?;
    Some(&line[i..i + j])
}

/// Highest-BANDWIDTH variant of a master playlist, resolved against `base`.
pub fn best_variant(text: &str, base: &str) -> Option<String> {
    let lines: Vec<&str> = text.lines().map(|l| l.trim()).collect();
    let mut best: Option<(u64, String)> = None;
    for (i, l) in lines.iter().enumerate() {
        if !l.starts_with("#EXT-X-STREAM-INF") {
            continue;
        }
        let bw = l
            .split("BANDWIDTH=")
            .nth(1)
            .map(|s| s.chars().take_while(|c| c.is_ascii_digit()).collect::<String>())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        let Some(uri) = lines[i + 1..].iter().find(|x| !x.is_empty() && !x.starts_with('#')) else { continue };
        let Some(u) = join(base, uri) else { continue };
        if best.as_ref().map(|(b, _)| bw > *b).unwrap_or(true) {
            best = Some((bw, u));
        }
    }
    best.map(|(_, u)| u)
}

/// Every `#EXT-X-MEDIA:TYPE=AUDIO` rendition that has its own playlist (4hd: Thai + English), resolved against `base`.
pub fn audio_playlists(text: &str, base: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for l in text.lines().map(|l| l.trim()) {
        if l.starts_with("#EXT-X-MEDIA") && l.contains("TYPE=AUDIO") {
            if let Some(u) = attr(l, "URI").and_then(|u| join(base, u)) {
                if !out.contains(&u) {
                    out.push(u);
                }
            }
        }
    }
    out
}

/// Segment URLs (plus fMP4 init segments and key files) of a media playlist, in order, de-duplicated.
pub fn segment_urls(text: &str, base: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let mut seen: HashSet<String> = HashSet::new();
    for raw in text.lines() {
        let l = raw.trim();
        if l.is_empty() {
            continue;
        }
        let u = if l.starts_with("#EXT-X-MAP") || l.starts_with("#EXT-X-KEY") {
            attr(l, "URI").and_then(|u| join(base, u))
        } else if !l.starts_with('#') {
            join(base, l)
        } else {
            None
        };
        if let Some(u) = u {
            if seen.insert(u.clone()) {
                out.push(u);
            }
        }
    }
    out
}

// ---------------------------------------------------------------- disk space

/// Free bytes on the drive that holds `path` (the nearest existing ancestor); u64::MAX when unknown.
pub fn free_disk(path: &Path) -> u64 {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        // declared by hand so windows-sys needs no extra feature
        #[link(name = "kernel32")]
        extern "system" {
            fn GetDiskFreeSpaceExW(dir: *const u16, avail: *mut u64, total: *mut u64, free: *mut u64) -> i32;
        }
        let mut p = path.to_path_buf();
        while !p.exists() {
            if !p.pop() {
                return u64::MAX;
            }
        }
        let wide: Vec<u16> = p.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let mut avail: u64 = 0;
        let (mut total, mut free) = (0u64, 0u64);
        let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, &mut total, &mut free) };
        if ok != 0 {
            avail
        } else {
            u64::MAX
        }
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        u64::MAX
    }
}

pub fn dir_size(dir: &Path) -> u64 {
    std::fs::read_dir(dir).map(|d| d.filter_map(|e| e.ok()).filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::now_ms;
    use serde_json::json;

    const DAY: i64 = 24 * 60 * 60 * 1000;
    const NOW: i64 = 1_000_000_000_000;

    fn tmpdir(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("a7-dl-{n}-{}-{}", now_ms(), std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn hrec(ep: i64, done: bool, updated: i64, watched: &[i64]) -> Value {
        json!({ "updated": updated, "ep": ep, "done": done, "seriesUrl": "https://www.anime-seven.com/1/", "watched": watched })
    }
    fn eps(n: i64) -> Vec<PlanEp> {
        (1..=n).map(|i| PlanEp { ep: i, play_id: 1000 + i, url: format!("u{i}") }).collect()
    }
    fn hist(items: &[(&str, Value)]) -> History {
        items.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
    }
    fn no_exclude(_: &str, _: i64) -> bool {
        false
    }
    fn entry(state: DlState, bytes: u64, manual: bool) -> DlEntry {
        DlEntry { state, bytes, manual, ..Default::default() }
    }

    #[test]
    fn store_key_plasma_drops_query_others_keep_url() {
        let a = store_key("https://cstr3-gera.plasmacdn.com/hls2/03/00006/x_,n,h,.urlset/master.m3u8?t=AAA&s=1&e=10800");
        let b = store_key("https://cstr3-gera.plasmacdn.com/hls2/03/00006/x_,n,h,.urlset/master.m3u8?t=BBB&s=2&e=10800");
        assert_eq!(a, b);
        assert_eq!(a, "cstr3-gera.plasmacdn.com/hls2/03/00006/x_,n,h,.urlset/master.m3u8");
        assert_eq!(store_key("https://cat.animenani.com/o/x/a?y=1#frag"), "https://cat.animenani.com/o/x/a?y=1");
        assert_ne!(store_key("https://cat.animenani.com/o/x/a?y=1"), store_key("https://cat.animenani.com/o/x/a?y=2"));
        assert_eq!(store_key("not a url"), "not a url");
    }

    #[test]
    fn keys_round_trip() {
        assert_eq!(parse_key(&key("swallowed-star", 12)), Some(("swallowed-star".into(), 12)));
        assert_eq!(parse_key("a#b#7"), Some(("a#b".into(), 7)));
        assert_eq!(parse_key("#3"), None);
        assert_eq!(parse_key("x"), None);
    }

    #[test]
    fn index_round_trip_old_and_absent() {
        let mut idx = Index::new();
        idx.insert(
            "a#1".into(),
            DlEntry { state: DlState::Done, bytes: 5, manual: true, series_title: "ซีรีส์".into(), files: vec!["k1".into()], ..Default::default() },
        );
        idx.insert("a#2".into(), entry(DlState::Downloading, 1, false));
        let text = index_to_string(&idx);
        assert!(text.contains("\"updatedMs\"") && text.contains("\"manifestUrl\"") && text.contains("\"done\""));
        let back = parse_index(&text);
        assert_eq!(back["a#1"], idx["a#1"]);
        assert_eq!(back["a#2"].state, DlState::Queued, "downloading -> queued on load");
        // old file without the newer fields, unknown fields, junk
        let old = parse_index(r#"{"a#1":{"state":"done","bytes":9,"extra":1}}"#);
        assert_eq!((old["a#1"].state, old["a#1"].bytes, old["a#1"].manual), (DlState::Done, 9, false));
        assert!(parse_index("not json").is_empty());
        // on disk: absent file -> empty, written atomically
        let dir = tmpdir("idx");
        assert!(DlStore::open(dir.clone()).snapshot().is_empty());
        let s = DlStore::open(dir.clone());
        s.insert("a#1", idx["a#1"].clone());
        s.save();
        assert!(!dir.join("index.json.tmp").exists());
        assert_eq!(DlStore::open(dir.clone()).get("a#1").unwrap().series_title, "ซีรีส์");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn status_hides_files_and_carries_speed() {
        let e = DlEntry { files: vec!["secret".into()], ..Default::default() };
        let v = serde_json::to_value(e.status(1234)).unwrap();
        assert!(v.get("files").is_none());
        assert_eq!(v["speed"], 1234);
        assert_eq!(v["state"], "queued");
    }

    #[test]
    fn files_refcount_on_remove() {
        let dir = tmpdir("ref");
        let s = DlStore::open(dir.clone());
        for k in ["shared", "only-a", "only-b"] {
            s.write_file(k, b"x").unwrap();
        }
        s.insert("a#1", DlEntry { files: vec!["shared".into(), "only-a".into()], ..Default::default() });
        s.insert("b#1", DlEntry { files: vec!["shared".into(), "only-b".into()], ..Default::default() });
        s.remove("a#1");
        assert!(s.file_len("only-a").is_none(), "unreferenced file is deleted");
        assert!(s.file_len("shared").is_some(), "still used by b#1");
        assert!(s.file_len("only-b").is_some());
        s.remove("b#1");
        assert!(s.file_len("shared").is_none() && s.file_len("only-b").is_none());
        assert!(s.remove("b#1").is_none());
        // a write after the entry is gone is reported so the writer can delete it
        assert!(!s.add_file("b#1", "late"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn estimate_average_of_done_else_defaults() {
        let mut idx = Index::new();
        assert_eq!(per_ep("a", &idx), 350 * MB);
        assert_eq!(per_ep("4hd-x", &idx), 800 * MB);
        idx.insert("a#1".into(), entry(DlState::Done, 100 * MB, true));
        idx.insert("a#2".into(), entry(DlState::Done, 300 * MB, false));
        idx.insert("a#3".into(), entry(DlState::Queued, 0, true));
        idx.insert("b#1".into(), entry(DlState::Done, 999 * MB, true));
        assert_eq!(per_ep("a", &idx), 200 * MB);
        assert_eq!(per_ep("c", &idx), 350 * MB);
    }

    #[test]
    fn manual_bytes_and_fits() {
        let mut idx = Index::new();
        idx.insert("a#1".into(), entry(DlState::Done, 500 * MB, true));
        idx.insert("a#2".into(), entry(DlState::Queued, 0, true)); // estimate: average of the slug's done ones (500, 700) = 600 MB
        idx.insert("a#3".into(), entry(DlState::Failed, 50 * MB, true)); // nothing
        idx.insert("a#4".into(), entry(DlState::Done, 700 * MB, false)); // auto: not counted
        assert_eq!(manual_bytes(&idx), 1100 * MB);
        let m = manual_bytes(&idx);
        assert!(fits(m, 2 * GB, 4 * GB, 10 * GB));
        assert!(!fits(m, 2 * GB, 2 * GB, 10 * GB), "over the cap");
        assert!(!fits(m, 2 * GB, 50 * GB, GB), "over the free disk");
        let u = usage(&idx, 7, 9);
        assert_eq!((u.manual, u.auto, u.total, u.free_disk, u.cap), (500 * MB + 50 * MB, 700 * MB, 1250 * MB, 7, 9));
    }

    #[test]
    fn planner_current_and_next_three() {
        let h = hist(&[("a", hrec(5, false, NOW - DAY, &[]))]);
        let e: HashMap<_, _> = [("a".to_string(), eps(20))].into();
        let p = plan(&h, &e, NOW, MAX_TOTAL, &no_exclude);
        assert_eq!(p.iter().map(|x| x.ep).collect::<Vec<_>>(), vec![5, 6, 7, 8]);
        assert_eq!((p[0].play_id, p[0].url.as_str()), (1005, "u5"));
        let h = hist(&[("a", hrec(5, true, NOW - DAY, &[5]))]);
        assert_eq!(plan(&h, &e, NOW, MAX_TOTAL, &no_exclude).iter().map(|x| x.ep).collect::<Vec<_>>(), vec![6, 7, 8]);
        let h = hist(&[("a", hrec(5, true, NOW, &[5, 7]))]);
        assert_eq!(plan(&h, &e, NOW, MAX_TOTAL, &no_exclude).iter().map(|x| x.ep).collect::<Vec<_>>(), vec![6, 8]);
        let h = hist(&[("a", hrec(19, true, NOW, &[]))]);
        assert_eq!(plan(&h, &e, NOW, MAX_TOTAL, &no_exclude).iter().map(|x| x.ep).collect::<Vec<_>>(), vec![20]);
    }

    #[test]
    fn planner_ignores_old_deleted_unknown_and_excluded() {
        let mut del = hrec(1, false, NOW, &[]);
        del["deleted"] = json!(true);
        let h = hist(&[("old", hrec(1, false, NOW - 15 * DAY, &[])), ("del", del), ("noeps", hrec(1, false, NOW, &[]))]);
        let e: HashMap<_, _> = [("old".to_string(), eps(5)), ("del".to_string(), eps(5))].into();
        assert!(plan(&h, &e, NOW, MAX_TOTAL, &no_exclude).is_empty());
        let h = hist(&[("a", hrec(1, false, NOW, &[]))]);
        let e: HashMap<_, _> = [("a".to_string(), eps(9))].into();
        let ex = |s: &str, ep: i64| s == "a" && ep == 2;
        assert_eq!(plan(&h, &e, NOW, MAX_TOTAL, &ex).iter().map(|x| x.ep).collect::<Vec<_>>(), vec![1, 3, 4]);
    }

    #[test]
    fn planner_most_recent_first_and_capped() {
        let h = hist(&[("old", hrec(1, true, NOW - 3 * DAY, &[])), ("new", hrec(1, true, NOW - DAY, &[]))]);
        let mut e: HashMap<_, _> = [("old".to_string(), eps(10)), ("new".to_string(), eps(10))].into();
        let p = plan(&h, &e, NOW, MAX_TOTAL, &no_exclude);
        assert_eq!(p.iter().map(|x| x.slug.as_str()).collect::<Vec<_>>(), vec!["new", "new", "new", "old", "old", "old"]);
        let mut h2 = h.clone();
        h2.insert("third".into(), hrec(1, false, NOW - 2 * DAY, &[]));
        e.insert("third".into(), eps(10));
        let p2 = plan(&h2, &e, NOW, MAX_TOTAL, &no_exclude);
        assert_eq!(p2.len(), MAX_TOTAL);
        assert_eq!(
            p2.iter().map(|x| x.slug.as_str()).collect::<Vec<_>>(),
            vec!["new", "new", "new", "third", "third", "third", "third", "old"]
        );
    }

    #[test]
    fn youtube_is_never_a_candidate_but_4hd_and_fairy_are() {
        let with_url = |u: &str| json!({ "updated": NOW - DAY, "ep": 1, "seriesUrl": u });
        let h = hist(&[
            ("a", with_url("https://www.anime-seven.com/1/")),
            ("4hd-x", with_url("https://4hd.me/tvshows/the-mentalist/")),
            ("fa-x", with_url("https://fairyanime.net/watch/abc.html")),
            ("y", with_url("https://www.youtube.com/watch?v=abc")),
            ("yt-dr-stone", with_url("https://example.com/x")),
        ]);
        let mut got: Vec<String> = candidates(&h, NOW).into_iter().map(|c| c.0).collect();
        got.sort();
        assert_eq!(got, vec!["4hd-x", "a", "fa-x"]);
    }

    #[test]
    fn evictable_keeps_two_most_recent_watched() {
        let h = hist(&[("a", hrec(8, true, NOW, &[3, 4, 5, 6, 7, 8]))]);
        let held: Vec<(String, i64)> = vec![("a".into(), 3), ("a".into(), 6), ("a".into(), 7), ("a".into(), 8), ("a".into(), 9), ("b".into(), 1)];
        assert_eq!(evictable(&h, &held), vec![("a".to_string(), 3), ("a".to_string(), 6)]);
    }

    #[test]
    fn auto_held_ignores_manual_and_unfinished() {
        let mut idx = Index::new();
        idx.insert("a#1".into(), entry(DlState::Done, 1, true));
        idx.insert("a#2".into(), entry(DlState::Done, 1, false));
        idx.insert("a#3".into(), entry(DlState::Queued, 0, false));
        assert_eq!(auto_held(&idx), vec![("a".to_string(), 2)]);
    }

    #[test]
    fn signature_changes_only_with_relevant_history() {
        let h1 = hist(&[("a", hrec(5, false, NOW - DAY, &[1]))]);
        let mut h2 = h1.clone();
        // progress inside the same episode (pos / updated) does not change it
        h2["a"]["updated"] = json!(NOW);
        h2["a"]["pos"] = json!(77);
        assert_eq!(signature(&h1, NOW), signature(&h2, NOW));
        let mut h3 = h1.clone();
        h3["a"]["watched"] = json!([1, 5]);
        assert_ne!(signature(&h1, NOW), signature(&h3, NOW));
        let mut h4 = h1.clone();
        h4["a"]["ep"] = json!(6);
        assert_ne!(signature(&h1, NOW), signature(&h4, NOW));
    }

    #[test]
    fn hls_segments_and_variants() {
        let media = "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:6.0,\nseg1.ts\n#EXTINF:6.0,\nhttps://cdn.x/seg2.ts\nseg1.ts\n#EXT-X-ENDLIST\n";
        assert_eq!(segment_urls(media, "https://h/p/index.m3u8"), vec!["https://h/p/init.mp4", "https://h/p/seg1.ts", "https://cdn.x/seg2.ts"]);
        let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1920x1080\nhigh/index.m3u8\n";
        assert!(is_master(master) && !is_master(media));
        assert_eq!(best_variant(master, "https://h/p/m.m3u8").as_deref(), Some("https://h/p/high/index.m3u8"));
        let audio = "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"ไทย\",DEFAULT=YES,URI=\"a1.m3u8?t=1\"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"EN\",URI=\"a2.m3u8\"\n#EXT-X-MEDIA:TYPE=SUBTITLES,URI=\"s.m3u8\"\n";
        assert_eq!(audio_playlists(audio, "https://h/p/m.m3u8"), vec!["https://h/p/a1.m3u8?t=1", "https://h/p/a2.m3u8"]);
    }

    #[test]
    fn settings_defaults_and_bad_cap() {
        let d = tmpdir("set");
        let f = d.join("s.json");
        assert_eq!(DlSettings::load(&f), DlSettings::default());
        std::fs::write(&f, r#"{"capGb":7,"autoPrefetch":false}"#).unwrap();
        let s = DlSettings::load(&f);
        assert_eq!((s.cap_gb, s.auto_prefetch), (50, false));
        DlSettings { cap_gb: 100, ..s }.save(&f);
        assert_eq!(DlSettings::load(&f).cap_gb, 100);
        let _ = std::fs::remove_dir_all(d);
    }
}
