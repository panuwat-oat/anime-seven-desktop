//! Thai-dub anime from fairyanime.net (resources/fairy.json), played through the same hls.js path as anime-seven.
//!
//! Catalog = bundled + refreshed from GitHub (same scheme as ytcatalog.rs). An episode (`w` = watch id) resolves to an
//! HLS master playlist in 2 HTTP calls; every request sends `Accept: */*` (tonytonychopper answers the literal body
//! `null` instead of the playlist when Accept is missing). Segments are plain MPEG-TS (no fake PNG header).
use crate::error::{A7Error, Kind, Res};
use crate::net::Net;
use crate::parsers::{Episode, SeriesCard, SeriesDetail};
use regex::Regex;
use serde::Deserialize;
use std::path::PathBuf;
use std::sync::{OnceLock, RwLock};

/// Ids 3_000_000..4_000_000 (YouTube 1_000_000.., 4hd 2_000_000.., 123-HD 4_000_000..).
pub const BASE_ID: i64 = 3_000_000;
pub const REMOTE: &str = "https://raw.githubusercontent.com/panuwat-oat/anime-seven-app/HEAD/catalog/fairy.json";
pub const BUNDLED: &str = include_str!("../resources/fairy.json");

const SITE: &str = "https://fairyanime.net";
const SITE_REFERER: &str = "https://fairyanime.net/";
const STREAMING: &str = "https://streaming.tonytonychopper.com";
/// Shown whenever any step fails (also used by the player for dead segments).
pub const GONE_MSG: &str = "ไฟล์วิดีโอตอนนี้หายจากต้นทางแล้ว";

pub fn is_fairy(id: i64) -> bool {
    (BASE_ID..crate::hdr::BASE_ID).contains(&id)
}

pub fn watch_url(w: &str) -> String {
    format!("{SITE}/watch/{w}.html")
}

/// `https://fairyanime.net/watch/<w>.html` -> `<w>` (alphanumeric only); anything else -> None.
pub fn watch_id(url: &str) -> Option<String> {
    let u = url::Url::parse(url).ok()?;
    if u.scheme() != "https" || u.host_str() != Some("fairyanime.net") {
        return None;
    }
    let w = u.path().strip_prefix("/watch/")?.strip_suffix(".html")?;
    (!w.is_empty() && w.chars().all(|c| c.is_ascii_alphanumeric())).then(|| w.to_string())
}

#[derive(Deserialize)]
struct RawEp {
    w: String,
    label: Option<String>,
}
#[derive(Deserialize)]
struct RawSeries {
    key: String,
    title: Option<String>,
    poster: Option<String>,
    eps: Vec<RawEp>,
}
#[derive(Deserialize)]
struct RawRoot {
    series: Vec<RawSeries>,
}

/// Series (ids BASE_ID+index). Episodes numbered 1..N in file order, `season` 0 like anime-seven.
pub fn parse(text: &str) -> Res<Vec<SeriesDetail>> {
    let root: RawRoot = serde_json::from_str(text).map_err(|e| A7Error::parse(format!("fairy.json: {e}")))?;
    Ok(root
        .series
        .into_iter()
        .enumerate()
        .map(|(idx, s)| {
            let title = s.title.unwrap_or_default();
            let episodes: Vec<Episode> = s
                .eps
                .iter()
                .enumerate()
                .map(|(i, e)| Episode {
                    ep: i as i64 + 1,
                    play_id: 0,
                    url: watch_url(&e.w),
                    season: 0,
                    label: e.label.clone().unwrap_or_default(),
                    compilation: false,
                    op_start: None,
                    op_end: None,
                    ed_before_end: None,
                })
                .collect();
            SeriesDetail {
                id: BASE_ID + idx as i64,
                full_title: title.clone(),
                title,
                poster_url: s.poster.unwrap_or_default(),
                description: "พากย์ไทยจาก FairyAnime".to_string(),
                slug: format!("fa-{}", s.key),
                episodes,
                dub: true,
                sub: false,
                finished: false,
                seasons: vec![],
                youtube: false,
                channel: String::new(),
                fourhd: false,
                fairy: true,
                hdr: false,
                source_url: None,
                default_skip: None,
            }
        })
        .collect())
}

// ---------------------------------------------------------------- resolving

fn gone() -> A7Error {
    A7Error::new(Kind::NotFound, GONE_MSG)
}

/// `/base/<w>/` JS -> playback key `<k>` (`playback/f/<k>/`). Missing or the literal `null` -> error.
pub fn parse_base_key(js: &str) -> Res<String> {
    static R: OnceLock<Regex> = OnceLock::new();
    if js.trim() == "null" {
        return Err(gone());
    }
    let re = R.get_or_init(|| Regex::new(r"playback/f/([A-Za-z0-9]+)/").unwrap());
    re.captures(js).map(|c| c[1].to_string()).ok_or_else(gone)
}

/// `/playback/v/<k>/` HTML -> HLS master playlist URL `https://<host>/file2/<vid>/`.
pub fn parse_playback(html: &str) -> Res<String> {
    static R: OnceLock<Regex> = OnceLock::new();
    let re = R.get_or_init(|| Regex::new(r#"src="https://([a-z0-9.-]+)/v2/([A-Za-z0-9]+)""#).unwrap());
    let c = re.captures(html).ok_or_else(gone)?;
    Ok(format!("https://{}/file2/{}/", &c[1], &c[2]))
}

/// GET with `Accept: */*`; any HTTP failure -> "file gone", only a transport failure stays a Network error.
async fn text(net: &Net, url: &str, referer: &str) -> Res<String> {
    let resp = net
        .client
        .get(url)
        .header("User-Agent", net.ua())
        .header("Accept", "*/*")
        .header("Referer", referer)
        .send()
        .await
        .map_err(A7Error::from)?;
    if !resp.status().is_success() {
        return Err(gone());
    }
    resp.text().await.map_err(A7Error::from)
}

/// Episode watch page URL -> HLS master playlist URL (https, not yet rewritten to a7v). Never cached.
pub async fn resolve(net: &Net, episode_url: &str) -> Res<String> {
    let w = watch_id(episode_url).ok_or_else(|| A7Error::new(Kind::NotFound, "ไม่ใช่ลิงก์ของ FairyAnime"))?;
    let js = text(net, &format!("{SITE}/base/{w}/"), &watch_url(&w)).await?;
    let k = parse_base_key(&js)?;
    let html = text(net, &format!("{STREAMING}/playback/v/{k}/"), SITE_REFERER).await?;
    parse_playback(&html)
}

// ---------------------------------------------------------------- catalog store

pub struct FairyCatalog {
    series: RwLock<Vec<SeriesDetail>>,
    cache_file: Option<PathBuf>,
}

impl FairyCatalog {
    pub fn new(cache_file: Option<PathBuf>) -> Self {
        let c = FairyCatalog { series: RwLock::new(vec![]), cache_file };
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
    /// No built-in OP/ED defaults are registered: only the per-series values the user saves in history apply.
    pub fn apply(&self, text: &str) -> bool {
        match parse(text) {
            Ok(v) if !v.is_empty() => {
                *self.series.write().unwrap() = v;
                true
            }
            _ => false,
        }
    }

    pub fn detail(&self, id: i64) -> Option<SeriesDetail> {
        self.series.read().unwrap().iter().find(|s| s.id == id).cloned()
    }

    fn card(d: &SeriesDetail) -> SeriesCard {
        SeriesCard {
            id: d.id,
            url: d.episodes.first().map(|e| e.url.clone()).unwrap_or_default(),
            title: d.title.clone(),
            full_title: d.full_title.clone(),
            poster_url: d.poster_url.clone(),
            dub: true,
            sub: false,
            episode_range_text: if d.episodes.is_empty() { String::new() } else { format!("ตอนที่ 1-{}", d.episodes.len()) },
            youtube: None,
            slug: Some(d.slug.clone()),
        }
    }

    pub fn cards(&self) -> Vec<SeriesCard> {
        self.series.read().unwrap().iter().map(Self::card).collect()
    }

    /// Catalog titles containing `query` (case-insensitive) as search-result cards.
    pub fn search(&self, query: &str) -> Vec<SeriesCard> {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return vec![];
        }
        self.series.read().unwrap().iter().filter(|d| d.title.to_lowercase().contains(&q)).map(Self::card).collect()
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
        std::fs::read_to_string(format!("{}/tests/fixtures/{n}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    #[test]
    fn bundled_catalog_parses() {
        let v = parse(BUNDLED).unwrap();
        assert!(!v.is_empty() && v.iter().all(|s| s.fairy && s.slug.starts_with("fa-") && !s.episodes.is_empty()));
        assert!(v.iter().enumerate().all(|(i, s)| s.id == BASE_ID + i as i64));
    }

    #[test]
    fn sample_catalog_parses() {
        let v = parse(&fx("fairy-sample.json")).unwrap();
        assert_eq!(v.len(), 2);
        let t = &v[0];
        assert_eq!((t.id, t.slug.as_str()), (BASE_ID, "fa-tank-chair-th"));
        assert_eq!(t.description, "พากย์ไทยจาก FairyAnime");
        assert!(t.dub && !t.sub && t.fairy && !t.youtube && !t.fourhd);
        assert_eq!(t.episodes.len(), 3);
        assert_eq!(t.episodes.iter().map(|e| e.ep).collect::<Vec<_>>(), vec![1, 2, 3]);
        assert_eq!(t.episodes[0].url, "https://fairyanime.net/watch/7gUtQixgiQ.html");
        assert_eq!(t.episodes[2].label, "ตอนที่ 9");
        assert_eq!(t.default_skip, None);
        let a = &v[1];
        assert_eq!((a.id, a.episodes[0].label.as_str()), (BASE_ID + 1, "ตอนที่ 5 (30)"));
        assert_eq!(a.poster_url, "");
    }

    #[test]
    fn ids_do_not_overlap_other_sources() {
        assert!(is_fairy(BASE_ID) && !is_fairy(crate::fourhd::BASE_ID) && !is_fairy(crate::hdr::BASE_ID));
        assert!(is_fairy(crate::hdr::BASE_ID - 1) && crate::hdr::is_hdr(crate::hdr::BASE_ID) && !crate::hdr::is_hdr(BASE_ID));
        assert!(crate::fourhd::is_4hd(crate::fourhd::BASE_ID) && !crate::fourhd::is_4hd(BASE_ID));
        assert!(crate::ytcatalog::is_yt(1_000_000) && !crate::ytcatalog::is_yt(crate::fourhd::BASE_ID));
    }

    #[test]
    fn apply_rejects_garbage_and_search_matches_titles() {
        let c = FairyCatalog::new(None);
        assert!(!c.apply("nope") && !c.apply(r#"{"series":[]}"#));
        assert!(c.apply(&fx("fairy-sample.json")));
        assert_eq!(c.cards().len(), 2);
        let r = c.search("tank");
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].slug.as_deref(), Some("fa-tank-chair-th"));
        assert_eq!(r[0].episode_range_text, "ตอนที่ 1-3");
        assert_eq!(c.search("AO NO HAKO").len(), 1);
        assert!(c.search("").is_empty() && c.search("zzz").is_empty());
        assert_eq!(c.detail(BASE_ID + 1).unwrap().slug, "fa-ao-no-hako-season2-th");
    }

    #[test]
    fn base_js_gives_playback_key() {
        assert_eq!(parse_base_key(&fx("fairy-base-0i4HauYIHD.js")).unwrap(), "uHQk1CqN");
    }

    #[test]
    fn null_or_missing_key_is_an_error() {
        for body in ["null", " null\n", "", "var x = 1;"] {
            let e = parse_base_key(body).unwrap_err();
            assert_eq!((e.kind, e.message.as_str()), (Kind::NotFound, GONE_MSG), "{body:?}");
        }
    }

    #[test]
    fn playback_html_gives_manifest() {
        assert_eq!(parse_playback(&fx("fairy-playback-v-uHQk1CqN.html")).unwrap(), "https://anime.tonytonychopper.net/file2/JnvXvJf3/");
        assert_eq!(parse_playback("<html>no player</html>").unwrap_err().message, GONE_MSG);
    }

    #[test]
    fn watch_url_round_trip_and_rejects_foreign_urls() {
        assert_eq!(watch_id(&watch_url("0i4HauYIHD")).as_deref(), Some("0i4HauYIHD"));
        for bad in ["https://evil.com/watch/x.html", "http://fairyanime.net/watch/x.html", "https://fairyanime.net/watch/a/b.html", "https://fairyanime.net/watch/.html", "nope"] {
            assert_eq!(watch_id(bad), None, "{bad}");
        }
    }

    /// Live (network) check against the real site; run with `cargo test fairy_live -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn fairy_live_resolves_sample_episode() {
        let net = Net::new();
        let m = resolve(&net, &watch_url("0i4HauYIHD")).await.expect("resolve");
        assert!(m.starts_with("https://") && m.contains("/file2/"), "{m}");
    }
}
