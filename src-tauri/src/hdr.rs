//! Series + movies (Thai dub / Thai sub) from 123-hdr.com (resources/hdr.json). Spec: docs/hdr-source.md of the Android repo.
//!
//! Catalog = bundled + refreshed from GitHub (same scheme as fourhd.rs); episodes are read live from the series page
//! (`<table id="Sequel">`); an episode is resolved to its HLS master playlist in 3 plain HTTP calls (episode page ->
//! `api/get.php` fragment -> `main.24playerhd.com` master). The master playlist is malformed (body repeated, mixed
//! CRLF/LF), so the a7v proxy serves a cleaned copy built by [`clean_master`]. Segments are fake `.webp` files with a
//! 42-byte RIFF header in front of plain MPEG-TS and live on hosts that rotate; [`learn_hosts`] remembers the hosts
//! that a playlist served from 24playerhd points to, so the proxy never opens to arbitrary hosts.
use crate::error::{A7Error, Kind, Res};
use crate::net::Net;
use crate::parsers::{Episode, SeriesCard, SeriesDetail};
use regex::Regex;
use scraper::{Html, Selector};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{OnceLock, RwLock};

pub const BASE_ID: i64 = 4_000_000;
pub const REMOTE: &str = "https://raw.githubusercontent.com/panuwat-oat/anime-seven-app/HEAD/catalog/hdr.json";
pub const BUNDLED: &str = include_str!("../resources/hdr.json");

/// The only fixed host of the player; segment hosts are learned at runtime.
pub const PLAYER_HOST: &str = "main.24playerhd.com";
const GET_URL: &str = "https://www.123-hdr.com/api/get.php";
/// Shown whenever any step of resolving an episode fails.
pub const NOT_FOUND_MSG: &str = "หาลิงก์ตัวเล่นจาก 123-HD ไม่เจอ (เว็บอาจเปลี่ยน)";
const MAX_LEARNED: usize = 256;

pub fn is_hdr(id: i64) -> bool {
    (BASE_ID..BASE_ID + 1_000_000).contains(&id)
}

/// Only 123-hdr.com pages are ever resolved (the command takes a URL from the page).
pub fn is_episode_url(url: &str) -> bool {
    match url::Url::parse(url) {
        Ok(u) => u.scheme() == "https" && matches!(u.host_str(), Some("www.123-hdr.com") | Some("123-hdr.com")),
        Err(_) => false,
    }
}

fn re(cell: &'static OnceLock<Regex>, p: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(p).unwrap())
}
fn sel(s: &str) -> Selector {
    Selector::parse(s).unwrap()
}

// ---------------------------------------------------------------- catalog entries

#[derive(Deserialize, Clone)]
struct RawSeries {
    key: String,
    title: Option<String>,
    poster: Option<String>,
    url: String,
    description: Option<String>,
    #[serde(rename = "introEnd")]
    intro_end: Option<i64>,
    #[serde(rename = "outroSkip")]
    outro_skip: Option<i64>,
}
#[derive(Deserialize)]
struct RawRoot {
    series: Vec<RawSeries>,
}

/// A catalog entry: what is known without opening the series page.
#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub id: i64,
    pub key: String,
    pub title: String,
    pub poster: String,
    pub show_url: String,
    pub description: String,
    pub intro_end: i64,
    pub outro_skip: i64,
}

impl Entry {
    pub fn slug(&self) -> String {
        format!("hdr-{}", self.key)
    }
}

pub fn parse_catalog(text: &str) -> Res<Vec<Entry>> {
    let root: RawRoot = serde_json::from_str(text).map_err(|e| A7Error::parse(format!("hdr.json: {e}")))?;
    Ok(root
        .series
        .into_iter()
        .enumerate()
        .map(|(i, s)| Entry {
            id: BASE_ID + i as i64,
            key: s.key,
            title: s.title.unwrap_or_default(),
            poster: s.poster.unwrap_or_default(),
            show_url: s.url,
            description: s.description.unwrap_or_default(),
            intro_end: s.intro_end.unwrap_or(0),
            outro_skip: s.outro_skip.unwrap_or(0),
        })
        .collect())
}

// ---------------------------------------------------------------- series page

/// Episodes of a series page: the `<table id="Sequel">` rows (`<td><a href>TITLE EP n</a></td><td>n</td>`), numbered from
/// the second cell, labelled `ตอน n`, in page order. No table (a movie) = one episode `เต็มเรื่อง` on the page itself.
pub fn parse_episodes(html: &str, page_url: &str) -> Vec<Episode> {
    let doc = Html::parse_document(html);
    let base = url::Url::parse(page_url).ok();
    let (tr, td, a) = (sel("#Sequel tr"), sel("td"), sel("a"));
    let mut rows: Vec<(i64, String)> = vec![];
    for row in doc.select(&tr) {
        let cells: Vec<_> = row.select(&td).collect();
        let Some(href) = cells.first().and_then(|c| c.select(&a).next()).and_then(|a| a.value().attr("href")) else { continue };
        let url = match &base {
            Some(b) => b.join(href).map(|u| u.to_string()).unwrap_or_else(|_| href.to_string()),
            None => href.to_string(),
        };
        let n = cells
            .get(1)
            .and_then(|c| c.text().collect::<String>().trim().parse::<i64>().ok())
            .filter(|n| *n > 0)
            .unwrap_or(rows.len() as i64 + 1);
        rows.push((n, url));
    }
    if rows.is_empty() {
        return vec![episode(1, page_url.to_string(), "เต็มเรื่อง".to_string())];
    }
    rows.into_iter().map(|(n, url)| episode(n, url, format!("ตอน {n}"))).collect()
}

fn episode(ep: i64, url: String, label: String) -> Episode {
    Episode { ep, play_id: 0, url, season: 0, label, compilation: false, op_start: None, op_end: None, ed_before_end: None }
}

pub fn detail_of(entry: &Entry, html: &str) -> Res<SeriesDetail> {
    let episodes = parse_episodes(html, &entry.show_url);
    Ok(SeriesDetail {
        id: entry.id,
        title: entry.title.clone(),
        full_title: entry.title.clone(),
        poster_url: entry.poster.clone(),
        description: entry.description.clone(),
        slug: entry.slug(),
        episodes,
        dub: true,
        sub: true,
        finished: false,
        seasons: vec![],
        youtube: false,
        channel: String::new(),
        fourhd: false,
        fairy: false,
        hdr: true,
        source_url: Some(entry.show_url.clone()),
        default_skip: Some((entry.intro_end, entry.outro_skip)),
    })
}

// ---------------------------------------------------------------- episode page -> player id

#[derive(Debug, Clone, PartialEq)]
pub struct Server {
    pub num: String,
    pub episode: String,
    /// `พากย์ไทย` / `ซับไทย`.
    pub label: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EpisodePage {
    pub nonce: String,
    pub post_id: String,
    pub servers: Vec<Server>,
}

/// nonce (may be empty: it is not checked), the episode's own post id and its servers (deduped by number).
pub fn parse_episode_page(html: &str) -> Option<EpisodePage> {
    static NONCE: OnceLock<Regex> = OnceLock::new();
    static POST: OnceLock<Regex> = OnceLock::new();
    static SRV: OnceLock<Regex> = OnceLock::new();
    let nonce = re(&NONCE, r#"ajax_player\s*=\s*\{[^}]*"nonce"\s*:\s*"([^"]*)""#).captures(html).map(|c| c[1].to_string()).unwrap_or_default();
    let srv = re(&SRV, r#"data-post-id="(\d+)"\s+data-server="(\d+)"\s+data-episode="(\d*)"[^>]*>\s*<i[^>]*>\s*</i>([^<]*)"#);
    let mut servers: Vec<Server> = vec![];
    let mut first_post = None;
    for c in srv.captures_iter(html) {
        first_post.get_or_insert_with(|| c[1].to_string());
        if servers.iter().any(|s| s.num == c[2]) {
            continue;
        }
        let label = c[4].split_whitespace().collect::<Vec<_>>().join(" ");
        servers.push(Server { num: c[2].to_string(), episode: c[3].to_string(), label });
    }
    if servers.is_empty() {
        return None;
    }
    let post_id = re(&POST, r#"(?s)halim_cfg\s*=\s*\{.*?"post_id"\s*:\s*"?(\d+)"#).captures(html).map(|c| c[1].to_string()).or(first_post)?;
    Some(EpisodePage { nonce, post_id, servers })
}

/// The server whose label is `preferred` first (when given and present), then the dub servers (label contains
/// พากย์), then the others; page order inside each group.
pub fn server_order(servers: &[Server], preferred: Option<&str>) -> Vec<Server> {
    let want = |s: &Server| preferred.is_some_and(|p| s.label == p);
    let (pref, others): (Vec<_>, Vec<_>) = servers.iter().cloned().partition(|s| want(s));
    let (dub, rest): (Vec<_>, Vec<_>) = others.into_iter().partition(|s| s.label.contains("พากย์"));
    pref.into_iter().chain(dub).chain(rest).collect()
}

/// Labels of every server of the page, deduped, dub first (the order of the language menu).
pub fn audio_labels(servers: &[Server]) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for s in server_order(servers, None) {
        if !out.contains(&s.label) {
            out.push(s.label);
        }
    }
    out
}

/// `get.php` fragment `<iframe src="https://main.24playerhd.com/index_th.php?id=<ID>&backup=0">` -> (id, backup).
pub fn parse_player_id(fragment: &str) -> Option<(String, bool)> {
    static SRC: OnceLock<Regex> = OnceLock::new();
    static BK: OnceLock<Regex> = OnceLock::new();
    let src = re(&SRC, r#"src="(https?://[^"]*24playerhd\.com/[^"]*)""#).captures(fragment)?[1].replace("&amp;", "&");
    let id = Regex::new(r"[?&]id=([A-Za-z0-9_-]+)").unwrap().captures(&src)?[1].to_string();
    let backup = re(&BK, r"[?&]backup=1\b").is_match(&src);
    Some((id, backup))
}

pub fn master_url(id: &str, backup: bool) -> String {
    let dir = if backup { "newplaylist_g" } else { "newplaylist" };
    format!("https://{PLAYER_HOST}/{dir}/{id}/{id}.m3u8")
}

// ---------------------------------------------------------------- the malformed master

#[derive(Debug, Clone, PartialEq)]
pub struct Variant {
    pub bandwidth: Option<u64>,
    pub resolution: Option<String>,
    pub url: String,
}

/// Variants of the master playlist, parsed by hand: lines split on CR / LF (a `#EXT…` glued behind a URI starts a new
/// line), every URI cut at the first `#`, resolved against `base`, only 24playerhd https URLs kept, duplicates dropped.
pub fn sanitize_master(raw: &str, base: &str) -> Vec<Variant> {
    static GLUE: OnceLock<Regex> = OnceLock::new();
    static BW: OnceLock<Regex> = OnceLock::new();
    static RES: OnceLock<Regex> = OnceLock::new();
    let text = raw.replace("\r\n", "\n").replace('\r', "\n");
    let text = re(&GLUE, r"([^\n])(#EXT)").replace_all(&text, "$1\n$2").into_owned();
    let Ok(base) = url::Url::parse(base) else { return vec![] };
    let mut out: Vec<Variant> = vec![];
    let mut pending: Option<(Option<u64>, Option<String>)> = None;
    for line in text.lines().map(|l| l.trim()) {
        if line.is_empty() {
            continue;
        }
        if let Some(attrs) = line.strip_prefix("#EXT-X-STREAM-INF:") {
            let bw = re(&BW, r"BANDWIDTH=(\d+)").captures(attrs).and_then(|c| c[1].parse().ok());
            let rs = re(&RES, r"RESOLUTION=(\d+x\d+)").captures(attrs).map(|c| c[1].to_string());
            pending = Some((bw, rs));
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        let Some((bandwidth, resolution)) = pending.take() else { continue };
        let uri = line.split('#').next().unwrap_or("").trim();
        let Ok(u) = base.join(uri) else { continue };
        if u.scheme() != "https" || u.host_str() != Some(PLAYER_HOST) {
            continue;
        }
        let url = u.to_string();
        if !out.iter().any(|v| v.url == url) {
            out.push(Variant { bandwidth, resolution, url });
        }
    }
    out
}

/// A well-formed master playlist (absolute variant URLs) built from [`sanitize_master`]; None when it has no variant.
pub fn clean_master(raw: &str, base: &str) -> Option<String> {
    let variants = sanitize_master(raw, base);
    if variants.is_empty() {
        return None;
    }
    let mut out = String::from("#EXTM3U\n");
    for v in &variants {
        let mut attrs: Vec<String> = vec![];
        if let Some(b) = v.bandwidth {
            attrs.push(format!("BANDWIDTH={b}"));
        }
        if let Some(r) = &v.resolution {
            attrs.push(format!("RESOLUTION={r}"));
        }
        out.push_str(&format!("#EXT-X-STREAM-INF:{}\n{}\n", attrs.join(","), v.url));
    }
    Some(out)
}

/// True for the master playlist URL of the player (`/newplaylist/<ID>/<ID>.m3u8`, backup `/newplaylist_g/…`).
pub fn is_master_url(u: &url::Url) -> bool {
    u.scheme() == "https" && u.host_str() == Some(PLAYER_HOST) && u.path().starts_with("/newplaylist")
}

/// What the proxy and the downloader hand on for an upstream playlist: the cleaned master for a hdr master URL
/// (unchanged when it has no variant), everything else as is.
pub fn clean_upstream(u: &url::Url, body: Vec<u8>) -> Vec<u8> {
    if !is_master_url(u) || !body.starts_with(b"#EXTM3U") {
        return body;
    }
    match clean_master(&String::from_utf8_lossy(&body), u.as_str()) {
        Some(c) => c.into_bytes(),
        None => body,
    }
}

// ---------------------------------------------------------------- segments + rotating hosts

/// `/file/hls<N>/<hash>_1080/<hash>-<i>.webp`: a fake webp = 42-byte RIFF header + plain MPEG-TS.
pub fn is_segment_path(path: &str) -> bool {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"^/file/hls\d+/.+\.webp$").is_match(path)
}

fn learned() -> &'static RwLock<HashSet<String>> {
    static L: OnceLock<RwLock<HashSet<String>>> = OnceLock::new();
    L.get_or_init(|| RwLock::new(HashSet::new()))
}

/// Allowed upstream host: the player itself or a segment host learned from one of its playlists.
pub fn is_hdr_host(host: &str) -> bool {
    host == PLAYER_HOST || learned().read().unwrap().contains(&host.to_ascii_lowercase())
}

/// A public-looking https hostname: no IP literal, no port, no local names.
fn plausible_host(u: &url::Url) -> Option<String> {
    if u.scheme() != "https" || u.port().is_some() || !u.username().is_empty() {
        return None;
    }
    let Some(url::Host::Domain(h)) = u.host() else { return None };
    let h = h.to_ascii_lowercase();
    let bad = h == "localhost" || h.ends_with(".localhost") || h.ends_with(".local") || h.ends_with(".internal") || h.ends_with(".lan");
    (h.contains('.') && !bad).then_some(h)
}

/// Remember the hosts that a playlist served from 24playerhd points to (media playlist lines + URI attributes).
/// Playlists from any other host teach nothing.
pub fn learn_hosts(base_url: &str, text: &str) {
    let Ok(base) = url::Url::parse(base_url) else { return };
    if base.scheme() != "https" || base.host_str() != Some(PLAYER_HOST) {
        return;
    }
    for line in text.lines().map(|l| l.trim()).filter(|l| !l.is_empty()) {
        let uri = if let Some(i) = line.find("URI=\"") {
            let rest = &line[i + 5..];
            rest.split('"').next().unwrap_or("")
        } else if line.starts_with('#') {
            continue;
        } else {
            line
        };
        let Ok(u) = base.join(uri) else { continue };
        if let Some(h) = plausible_host(&u) {
            let mut set = learned().write().unwrap();
            if set.len() < MAX_LEARNED {
                set.insert(h);
            }
        }
    }
}

#[cfg(test)]
pub fn forget_hosts() {
    learned().write().unwrap().clear();
}

/// Tests that touch the process-wide host set take this lock (they run on parallel threads).
#[cfg(test)]
pub static TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

// ---------------------------------------------------------------- resolving

fn nf() -> A7Error {
    A7Error::new(Kind::NotFound, NOT_FOUND_MSG)
}

async fn get_text(net: &Net, url: &str, referer: Option<&str>) -> Res<String> {
    let mut rb = net.client.get(url).header("User-Agent", net.ua()).header("Accept-Language", "th,en;q=0.8");
    if let Some(r) = referer {
        rb = rb.header("Referer", r);
    }
    let resp = rb.send().await.map_err(|_| nf())?;
    if !resp.status().is_success() {
        return Err(nf());
    }
    resp.text().await.map_err(|_| nf())
}

#[derive(Debug, Clone, PartialEq)]
pub struct Resolved {
    pub url: String,
    /// Label of the server used: `พากย์ไทย` / `ซับไทย`.
    pub audio: String,
    /// Labels of all servers the episode page offers (dub first); the language menu shows with 2 or more.
    pub audios: Vec<String>,
}

/// One server -> master URL, verified to have at least one variant.
async fn resolve_server(net: &Net, episode_url: &str, page: &EpisodePage, s: &Server) -> Res<String> {
    let form = [
        ("action", "halim_ajax_player"),
        ("nonce", page.nonce.as_str()),
        ("episode", s.episode.as_str()),
        ("server", s.num.as_str()),
        ("postid", page.post_id.as_str()),
    ];
    let resp = net
        .client
        .post(GET_URL)
        .header("User-Agent", net.ua())
        .header("Referer", episode_url)
        .header("X-Requested-With", "XMLHttpRequest")
        .form(&form)
        .send()
        .await
        .map_err(|_| nf())?;
    if !resp.status().is_success() {
        return Err(nf());
    }
    let fragment = resp.text().await.map_err(|_| nf())?;
    let (id, backup) = parse_player_id(&fragment).ok_or_else(nf)?;
    let master = master_url(&id, backup);
    let raw = get_text(net, &master, None).await?;
    if sanitize_master(&raw, &master).is_empty() {
        return Err(nf());
    }
    Ok(master)
}

/// Episode page URL -> master playlist URL (https, not yet rewritten to a7v) + the server label. The `preferred` server
/// first, then the dub, then the others; any failure ends in [`NOT_FOUND_MSG`]. Never cached.
pub async fn resolve(net: &Net, episode_url: &str, preferred: Option<&str>) -> Res<Resolved> {
    if !is_episode_url(episode_url) {
        return Err(nf());
    }
    let html = get_text(net, episode_url, None).await?;
    let page = parse_episode_page(&html).ok_or_else(nf)?;
    let audios = audio_labels(&page.servers);
    for s in server_order(&page.servers, preferred) {
        if let Ok(url) = resolve_server(net, episode_url, &page, &s).await {
            return Ok(Resolved { url, audio: s.label, audios });
        }
    }
    Err(nf())
}

// ---------------------------------------------------------------- catalog store

pub struct HdrCatalog {
    entries: RwLock<Vec<Entry>>,
    cache_file: Option<PathBuf>,
}

impl HdrCatalog {
    pub fn new(cache_file: Option<PathBuf>) -> Self {
        let c = HdrCatalog { entries: RwLock::new(vec![]), cache_file };
        let mut loaded = false;
        if let Some(f) = &c.cache_file {
            if let Ok(t) = std::fs::read_to_string(f) {
                loaded = c.apply(&t);
            }
        }
        if !loaded {
            c.apply(BUNDLED);
        }
        c
    }

    /// Returns false (and keeps the old data) when the text is not a usable catalog.
    pub fn apply(&self, text: &str) -> bool {
        match parse_catalog(text) {
            Ok(v) if !v.is_empty() => {
                let skips: HashMap<String, (i64, i64)> = v.iter().map(|e| (e.slug(), (e.intro_end, e.outro_skip))).collect();
                crate::history::set_extra_skip(skips);
                *self.entries.write().unwrap() = v;
                true
            }
            _ => false,
        }
    }

    pub fn entry(&self, id: i64) -> Option<Entry> {
        self.entries.read().unwrap().iter().find(|e| e.id == id).cloned()
    }

    pub fn cards(&self) -> Vec<SeriesCard> {
        self.entries
            .read()
            .unwrap()
            .iter()
            .map(|e| SeriesCard {
                id: e.id,
                url: e.show_url.clone(),
                title: e.title.clone(),
                full_title: e.title.clone(),
                poster_url: e.poster.clone(),
                dub: true,
                sub: true,
                episode_range_text: String::new(),
                youtube: None,
                slug: Some(e.slug()),
            })
            .collect()
    }

    /// Series page -> full series detail (episodes are read live).
    pub async fn series(&self, net: &Net, id: i64) -> Res<SeriesDetail> {
        let e = self.entry(id).ok_or_else(|| A7Error::new(Kind::NotFound, format!("no 123-HD series {id}")))?;
        if !is_episode_url(&e.show_url) {
            return Err(nf());
        }
        let html = get_text(net, &e.show_url, None).await?;
        detail_of(&e, &html)
    }

    /// Refresh from GitHub in the background; a good download replaces the cache file.
    pub async fn refresh(&self, net: &Net) {
        let Ok(p) = net.get(REMOTE, None).await else { return };
        if p.code == 200 && self.apply(&p.body) {
            if let Some(f) = &self.cache_file {
                let _ = std::fs::write(f, &p.body);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fx(n: &str) -> String {
        std::fs::read_to_string(format!("{}/tests/fixtures/hdr-{n}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    #[test]
    fn bundled_catalog_parses() {
        let v = parse_catalog(BUNDLED).unwrap();
        let q = v.iter().find(|e| e.key == "visionquest").expect("visionquest");
        assert_eq!(q.id, BASE_ID);
        assert_eq!(q.slug(), "hdr-visionquest");
        assert_eq!(q.show_url, "https://www.123-hdr.com/visionquest");
        assert_eq!((q.intro_end, q.outro_skip), (0, 0));
        assert!(is_hdr(q.id) && !is_hdr(3_000_000) && !is_hdr(5_000_000));
    }

    #[test]
    fn catalog_apply_rejects_garbage_and_cards() {
        let c = HdrCatalog::new(None);
        let before = c.cards().len();
        assert!(!c.apply("nope"));
        assert!(!c.apply(r#"{"series":[]}"#));
        assert_eq!(c.cards().len(), before);
        let card = &c.cards()[0];
        assert_eq!(card.slug.as_deref(), Some("hdr-visionquest"));
        assert_eq!(card.id, BASE_ID);
        assert!(card.dub && card.youtube.is_none());
    }

    #[test]
    fn series_page_episodes() {
        let eps = parse_episodes(&fx("series-visionquest.html"), "https://www.123-hdr.com/visionquest");
        assert_eq!(eps.len(), 8);
        assert_eq!((1..=8).collect::<Vec<_>>(), eps.iter().map(|e| e.ep).collect::<Vec<_>>());
        assert_eq!(eps[0].label, "ตอน 1");
        assert_eq!(eps[0].url, "https://www.123-hdr.com/visionquest");
        assert_eq!(eps[1].url, "https://www.123-hdr.com/visionquest-ep-2");
        assert_eq!(eps[7].url, "https://www.123-hdr.com/visionquest-ep-8");
        assert!(eps.iter().all(|e| e.play_id == 0 && e.season == 0 && !e.compilation && is_episode_url(&e.url)));
    }

    #[test]
    fn movie_without_sequel_table_is_one_full_episode() {
        let eps = parse_episodes("<html><body><h1>Movie</h1></body></html>", "https://www.123-hdr.com/some-movie");
        assert_eq!(eps.len(), 1);
        assert_eq!((eps[0].ep, eps[0].label.as_str(), eps[0].url.as_str()), (1, "เต็มเรื่อง", "https://www.123-hdr.com/some-movie"));
    }

    #[test]
    fn detail_marks_hdr_and_dub() {
        let e = parse_catalog(BUNDLED).unwrap().remove(0);
        let d = detail_of(&e, &fx("series-visionquest.html")).unwrap();
        assert!(d.hdr && d.dub && !d.fourhd && !d.fairy && !d.youtube && d.sub);
        assert_eq!(d.slug, "hdr-visionquest");
        assert_eq!(d.episodes.len(), 8);
        assert_eq!(d.default_skip, Some((0, 0)));
        assert_eq!(d.source_url.as_deref(), Some(e.show_url.as_str()));
    }

    #[test]
    fn episode_page_nonce_post_and_servers() {
        let p = parse_episode_page(&fx("episode-visionquest-ep-2.html")).unwrap();
        assert_eq!(p.nonce, "c50e18c0b8");
        assert_eq!(p.post_id, "199417");
        // the buttons appear twice on the page: one entry per server
        assert_eq!(
            p.servers,
            vec![
                Server { num: "1".into(), episode: "0".into(), label: "พากย์ไทย".into() },
                Server { num: "2".into(), episode: "0".into(), label: "ซับไทย".into() },
            ]
        );
        assert!(parse_episode_page("<html></html>").is_none());
    }

    #[test]
    fn dub_server_first_then_the_rest() {
        let s = |n: &str, l: &str| Server { num: n.into(), episode: "0".into(), label: l.into() };
        let order = server_order(&[s("1", "ซับไทย"), s("2", "พากย์ไทย"), s("3", "ซับไทย")], None);
        assert_eq!(order.iter().map(|x| x.num.as_str()).collect::<Vec<_>>(), vec!["2", "1", "3"]);
        // no dub at all: page order
        let order = server_order(&[s("1", "ซับไทย"), s("2", "ซับไทย")], None);
        assert_eq!(order.iter().map(|x| x.num.as_str()).collect::<Vec<_>>(), vec!["1", "2"]);
    }

    #[test]
    fn preferred_server_goes_first_then_dub_then_the_rest() {
        let s = |n: &str, l: &str| Server { num: n.into(), episode: "0".into(), label: l.into() };
        let all = [s("1", "พากย์ไทย"), s("2", "ซับไทย"), s("3", "พากย์ไทย 2")];
        let nums = |o: Vec<Server>| o.iter().map(|x| x.num.clone()).collect::<Vec<_>>();
        assert_eq!(nums(server_order(&all, Some("ซับไทย"))), vec!["2", "1", "3"]);
        assert_eq!(nums(server_order(&all, Some("พากย์ไทย"))), vec!["1", "3", "2"]);
        // a label the episode does not have: silently the default order
        assert_eq!(nums(server_order(&all, Some("พากย์อังกฤษ"))), vec!["1", "3", "2"]);
        assert_eq!(nums(server_order(&all, None)), vec!["1", "3", "2"]);
        // menu labels: dub first, deduped
        assert_eq!(audio_labels(&[s("1", "ซับไทย"), s("2", "พากย์ไทย"), s("3", "ซับไทย")]), vec!["พากย์ไทย", "ซับไทย"]);
        assert_eq!(audio_labels(&[s("1", "พากย์ไทย")]), vec!["พากย์ไทย"]);
    }

    #[test]
    fn get_php_fragment_gives_player_id() {
        assert_eq!(parse_player_id(&fx("get-ep2-server1.html")), Some(("46291ed40b25057fafd11ac5".into(), false)));
        assert!(parse_player_id(&fx("get-ep2-server2.html")).is_some());
        assert_eq!(
            parse_player_id(r#"<iframe src="https://main.24playerhd.com/index_th.php?id=abc123&amp;backup=1">"#),
            Some(("abc123".into(), true))
        );
        assert!(parse_player_id("<html>nothing</html>").is_none());
        assert_eq!(master_url("abc", false), "https://main.24playerhd.com/newplaylist/abc/abc.m3u8");
        assert_eq!(master_url("abc", true), "https://main.24playerhd.com/newplaylist_g/abc/abc.m3u8");
    }

    #[test]
    fn malformed_master_gives_exactly_two_clean_variants() {
        let base = "https://main.24playerhd.com/newplaylist/46291ed40b25057fafd11ac5/46291ed40b25057fafd11ac5.m3u8";
        for f in ["master-server1.m3u8", "master-server2.m3u8"] {
            let v = sanitize_master(&fx(f), base);
            assert_eq!(v.len(), 2, "{f}: {v:?}");
            assert_eq!(v[0].resolution.as_deref(), Some("480x360"));
            assert_eq!(v[0].bandwidth, Some(500_000));
            assert_eq!(v[1].resolution.as_deref(), Some("1920x1080"));
            assert_eq!(v[1].bandwidth, Some(3_000_000));
            assert!(v.iter().all(|x| x.url.starts_with("https://main.24playerhd.com/m3u8/") && x.url.ends_with(".m3u8") && !x.url.contains('#')), "{v:?}");
        }
        let v = sanitize_master(&fx("master-server1.m3u8"), base);
        assert_eq!(v[0].url, "https://main.24playerhd.com/m3u8/46291ed40b25057fafd11ac5/46291ed40b25057fafd11ac5168.m3u8");
        assert_eq!(v[1].url, "https://main.24playerhd.com/m3u8/46291ed40b25057fafd11ac5/46291ed40b25057fafd11ac5438.m3u8");
    }

    #[test]
    fn clean_master_is_well_formed_and_the_proxy_rewrites_it() {
        let _g = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let base = "https://main.24playerhd.com/newplaylist/x/x.m3u8";
        let clean = clean_master(&fx("master-server1.m3u8"), base).unwrap();
        assert!(clean.starts_with("#EXTM3U\n") && !clean.contains('\r') && clean.matches("#EXTM3U").count() == 1, "{clean}");
        assert_eq!(clean.matches("#EXT-X-STREAM-INF").count(), 2);
        let r = crate::videoproto::rewrite_m3u8(&clean, base);
        assert!(r.contains("\nhttp://a7v.localhost/main.24playerhd.com/m3u8/46291ed40b25057fafd11ac5/46291ed40b25057fafd11ac5438.m3u8"), "{r}");
        assert!(!r.contains("https://"), "{r}");
        // glued tag directly behind a URI, no newline at all
        let glued = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=2x2\n/a.m3u8#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=4x4\n/b.m3u8";
        assert_eq!(sanitize_master(glued, base).len(), 2);
        // foreign hosts and non-masters are never produced / altered
        assert!(clean_master("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://evil.example/x.m3u8\n", base).is_none());
        assert!(clean_master("garbage", base).is_none());
        let u = url::Url::parse(base).unwrap();
        let media = b"#EXTM3U\n#EXTINF:5,\nhttps://h.example/s.webp\n".to_vec();
        assert_eq!(clean_upstream(&url::Url::parse("https://main.24playerhd.com/m3u8/x/x438.m3u8").unwrap(), media.clone()), media);
        assert!(clean_upstream(&u, fx("master-server1.m3u8").into_bytes()).starts_with(b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500000"));
    }

    #[test]
    fn segment_path_shape() {
        assert!(is_segment_path("/file/hls13/290855f2d010ae48b814c7f087d7bda0_1080/290855f2d010ae48b814c7f087d7bda0-0.webp"));
        assert!(!is_segment_path("/o/abc/s/x.webp") && !is_segment_path("/file/x/y.webp") && !is_segment_path("/file/hls1/y.ts"));
    }

    #[test]
    fn hosts_are_learned_only_from_24playerhd_playlists() {
        let _g = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        forget_hosts();
        let media = fx("media-server1.m3u8");
        assert!(!is_hdr_host("www.life26092026.online"));
        // a playlist from some other host teaches nothing
        learn_hosts("https://cat.animenani.com/o/x/v/y", &media);
        learn_hosts("http://main.24playerhd.com/m3u8/x", &media);
        assert!(!is_hdr_host("www.life26092026.online"));
        learn_hosts("https://main.24playerhd.com/m3u8/46291ed40b25057fafd11ac5/46291ed40b25057fafd11ac5438.m3u8", &media);
        assert!(is_hdr_host("www.life26092026.online") && is_hdr_host("WWW.LIFE26092026.ONLINE"));
        assert!(is_hdr_host(PLAYER_HOST));
        // and the proxy now maps those segments, but never an unknown / lookalike host
        assert!(crate::videoproto::is_allowed_host("www.life26092026.online"));
        assert!(!crate::videoproto::is_allowed_host("www.life26092026.online.evil.com") && !crate::videoproto::is_allowed_host("evil.example"));
        assert!(!crate::videoproto::is_allowed_host("main.24playerhd.com.evil.com"));
        // no IPs, ports, local names or plain http
        learn_hosts(
            "https://main.24playerhd.com/m3u8/x/y.m3u8",
            "#EXTM3U\nhttps://127.0.0.1/a.webp\nhttps://192.168.1.5/a.webp\nhttps://localhost/a.webp\nhttps://nas.local/a.webp\nhttps://h.example:8443/a.webp\nhttp://plain.example/a.webp\nhttps://[::1]/a.webp\n",
        );
        for h in ["127.0.0.1", "192.168.1.5", "localhost", "nas.local", "h.example", "plain.example"] {
            assert!(!is_hdr_host(h), "{h}");
        }
        forget_hosts();
    }

    #[test]
    fn only_123_hdr_episode_urls() {
        assert!(is_episode_url("https://www.123-hdr.com/visionquest-ep-2"));
        assert!(!is_episode_url("https://www.123-hdr.com.evil.com/x"));
        assert!(!is_episode_url("http://www.123-hdr.com/x"));
        assert!(!is_episode_url("https://evil.com/www.123-hdr.com"));
    }

    /// Live, read-only: VISIONQUEST ep 2 -> master -> 1080p media playlist -> first segment (Range) stripped to TS.
    /// `cargo test live_visionquest_ep2 -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn live_visionquest_ep2() {
        let net = Net::new();
        let c = HdrCatalog::new(None);
        let d = c.series(&net, BASE_ID).await.expect("series page");
        println!("episodes: {}", d.episodes.len());
        assert!(d.episodes.len() >= 8, "episodes={}", d.episodes.len());
        let ep2 = &d.episodes[1];
        assert_eq!(ep2.url, "https://www.123-hdr.com/visionquest-ep-2");
        let r = resolve(&net, &ep2.url, None).await.expect("resolve");
        println!("master: {} (audio {})", r.url, r.audio);
        assert_eq!(r.audio, "พากย์ไทย");

        // master through the proxy: clean, two variants, all via a7v
        let mu = url::Url::parse(&crate::videoproto::to_proto_url(&r.url)).unwrap();
        let m = crate::videoproto::handle(&net, "GET", mu.path(), mu.query(), None).await;
        assert_eq!(m.status, 200, "proxy master");
        let mtext = String::from_utf8_lossy(&m.body).to_string();
        println!("--- proxied master\n{mtext}");
        assert_eq!(mtext.matches("#EXT-X-STREAM-INF").count(), 2);
        assert!(!mtext.contains("https://"));

        // the 1080p variant (second line) -> media playlist
        let v1080 = mtext.lines().filter(|l| l.starts_with("http://a7v.localhost/")).nth(1).expect("1080p variant").to_string();
        let vu = url::Url::parse(&v1080).unwrap();
        let media = crate::videoproto::handle(&net, "GET", vu.path(), vu.query(), None).await;
        assert_eq!(media.status, 200, "media playlist");
        let mt = String::from_utf8_lossy(&media.body).to_string();
        let segs: Vec<&str> = mt.lines().filter(|l| l.starts_with("http://a7v.localhost/")).collect();
        println!("1080p media playlist: {} segments, first: {}", segs.len(), segs[0]);
        assert!(segs.len() > 100 && segs[0].contains("/file/hls") && mt.contains("#EXT-X-ENDLIST"));
        let seg_host = url::Url::parse(segs[0]).unwrap().path().trim_start_matches('/').split('/').next().unwrap().to_string();
        println!("segment host: {seg_host} (learned: {})", is_hdr_host(&seg_host));
        assert!(is_hdr_host(&seg_host));

        // first segment, Range request straight at the CDN, stripped like the proxy does
        let su = url::Url::parse(&crate::videoproto::from_proto_path(url::Url::parse(segs[0]).unwrap().path(), url::Url::parse(segs[0]).unwrap().query()).unwrap()).unwrap();
        let resp = crate::videoproto::upstream_request(&net, &su).header("Range", "bytes=0-262143").send().await.unwrap();
        println!("segment status {} content-range {:?}", resp.status(), resp.headers().get("content-range"));
        assert!(resp.status().as_u16() == 206 || resp.status().as_u16() == 200);
        let body = resp.bytes().await.unwrap().to_vec();
        assert_eq!(&body[..4], b"RIFF");
        assert_eq!(crate::videoproto::find_ts_start(&body), Some(42));
        let ts = crate::videoproto::strip_png_header(body).unwrap();
        assert_eq!(ts[0], 0x47);
        println!("segment stripped OK: starts with 0x47 sync, {} bytes of TS in the ranged part", ts.len());

        // and the whole thing through the proxy handler (no Range): 200 + TS
        let pr = crate::videoproto::handle(&net, "GET", url::Url::parse(segs[0]).unwrap().path(), url::Url::parse(segs[0]).unwrap().query(), None).await;
        assert_eq!(pr.status, 200, "proxied segment");
        assert_eq!(pr.body.first().copied(), Some(0x47));
        println!("proxied segment: {} bytes, TS", pr.body.len());
    }
}
