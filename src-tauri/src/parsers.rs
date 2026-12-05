//! Pure HTML/text -> model functions (port of data/Parsers.kt). No network here.
use crate::error::{A7Error, Res};
use base64::Engine;
use regex::Regex;
use scraper::{ElementRef, Html, Node, Selector};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::OnceLock;

pub const BASE: &str = "https://www.anime-seven.com";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SeriesCard {
    pub id: i64,
    pub url: String,
    pub title: String,
    pub full_title: String,
    pub poster_url: String,
    pub dub: bool,
    pub sub: bool,
    pub episode_range_text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub youtube: Option<bool>,
    /// History slug of a YouTube catalog entry (`yt-<key>`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slug: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Episode {
    pub ep: i64,
    pub play_id: i64,
    pub url: String,
    pub season: i64,
    pub label: String,
    pub compilation: bool,
    /// YouTube catalog only: OP window [op_start, op_end) in seconds, detected per episode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub op_start: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub op_end: Option<i64>,
    /// YouTube catalog only: ED starts this many seconds before the end (0 = post-credits scene, wait for the end).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ed_before_end: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Season {
    pub name: String,
    pub compilation: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SeriesDetail {
    pub id: i64,
    pub title: String,
    pub full_title: String,
    pub poster_url: String,
    pub description: String,
    pub slug: String,
    pub episodes: Vec<Episode>,
    pub dub: bool,
    pub sub: bool,
    pub finished: bool,
    pub seasons: Vec<Season>,
    pub youtube: bool,
    pub channel: String,
    /// Episodes come from 4hd.me (episode `url` = page to resolve; no playId).
    #[serde(default)]
    pub fourhd: bool,
    /// Episodes come from fairyanime.net (episode `url` = watch page to resolve; no playId).
    #[serde(default)]
    pub fairy: bool,
    /// Episodes come from 123-hdr.com (episode `url` = page to resolve; no playId).
    #[serde(default)]
    pub hdr: bool,
    /// 4hd and 123-HD only: the show page (history `seriesUrl`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_skip: Option<(i64, i64)>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VideoSource {
    pub manifest_url: String,
    pub poster_url: Option<String>,
    pub preview_vtt_url: Option<String>,
    pub status: Option<String>,
}

fn re(cell: &'static OnceLock<Regex>, p: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(p).unwrap())
}
fn series_href() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"^(?:https?://(?:www\.)?anime-seven\.com)?/(\d+)/?$")
}
fn play_href() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"/play/(\d+)/(.+)-(\d+)\.html")
}
fn ep_range() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"ตอนที่\s*[\d\-–,.\s]+")
}
fn trailing_flags() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"(\s|พากย์ไทย|ซับไทย|ยังไม่จบ|จบแล้ว)+$")
}
fn site_suffix() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"(?i)\s*-\s*Anime-Seven\s*$")
}
fn sel(s: &str) -> Selector {
    Selector::parse(s).unwrap()
}

pub fn is_cloudflare_challenge(code: u16, html: &str) -> bool {
    let head: String = html.chars().take(4000).collect();
    if head.to_lowercase().contains("<title>just a moment") {
        return true;
    }
    (code == 403 || code == 503) && html.contains("challenges.cloudflare.com")
}

pub fn absolute(url: &str) -> String {
    let u = url.trim();
    if u.is_empty() {
        String::new()
    } else if u.starts_with("//") {
        format!("https:{u}")
    } else if u.starts_with('/') {
        format!("{BASE}{u}")
    } else if u.starts_with("http") {
        u.to_string()
    } else {
        format!("{BASE}/{u}")
    }
}

pub fn clean_title(full: &str) -> String {
    let mut t = site_suffix().replace(full, "").trim().to_string();
    if let Some(m) = ep_range().find(&t) {
        t.truncate(m.start());
    }
    trailing_flags().replace(&t, "").trim().to_string()
}

fn episode_range_of(full: &str) -> String {
    ep_range().find(full).map(|m| m.as_str().trim().to_string()).unwrap_or_default()
}

/// jsoup Element.text(): whitespace collapsed, trimmed; <noscript>/<script>/<style> skipped.
fn text_of(el: ElementRef) -> String {
    fn walk(n: ego_tree::NodeRef<Node>, out: &mut Vec<String>) {
        match n.value() {
            Node::Text(t) => out.push(t.to_string()),
            Node::Element(e) => {
                let name = e.name();
                if name == "noscript" || name == "script" || name == "style" {
                    return;
                }
                for c in n.children() {
                    walk(c, out);
                }
            }
            _ => {}
        }
    }
    let mut parts = Vec::new();
    for c in el.children() {
        walk(c, &mut parts);
    }
    parts.join(" ").split_whitespace().collect::<Vec<_>>().join(" ")
}

fn img_url(img: ElementRef) -> String {
    for attr in ["data-src", "data-original", "src"] {
        let v = img.value().attr(attr).unwrap_or("");
        if v.contains("upload/") {
            return absolute(v);
        }
    }
    String::new()
}

/// Home page and search results: any anchor to /<id>/ is a series card.
pub fn parse_series_cards(html: &str) -> Vec<SeriesCard> {
    let doc = Html::parse_document(html);
    let a_sel = sel("a[href]");
    let img_sel = sel("img");
    let mut order: Vec<i64> = Vec::new();
    let mut by_id: HashMap<i64, (String, String)> = HashMap::new();
    for a in doc.select(&a_sel) {
        let href = a.value().attr("href").unwrap_or("").trim();
        let Some(m) = series_href().captures(href) else { continue };
        let Ok(id) = m[1].parse::<i64>() else { continue };
        if !by_id.contains_key(&id) {
            order.push(id);
            by_id.insert(id, (String::new(), String::new()));
        }
        let acc = by_id.get_mut(&id).unwrap();
        if acc.1.is_empty() {
            if let Some(img) = a.select(&img_sel).next() {
                acc.1 = img_url(img);
            }
        }
        let text = text_of(a);
        if !text.is_empty() && text.chars().count() > acc.0.chars().count() {
            acc.0 = text;
        }
        if acc.0.is_empty() {
            let t = a.value().attr("title").unwrap_or("").trim().to_string();
            let t = if t.is_empty() {
                a.select(&img_sel).next().and_then(|i| i.value().attr("alt")).unwrap_or("").trim().to_string()
            } else {
                t
            };
            if !t.is_empty() {
                acc.0 = t;
            }
        }
    }
    order
        .into_iter()
        .filter_map(|id| {
            let (full, poster) = by_id.remove(&id)?;
            if full.is_empty() {
                return None;
            }
            Some(SeriesCard {
                id,
                url: format!("{BASE}/{id}/"),
                title: clean_title(&full),
                dub: full.contains("พากย์ไทย"),
                sub: full.contains("ซับไทย"),
                episode_range_text: episode_range_of(&full),
                full_title: full,
                poster_url: poster,
                youtube: None,
                slug: None,
            })
        })
        .collect()
}

fn meta(doc: &Html, prop: &str) -> String {
    let s = sel(&format!("meta[property=\"{prop}\"]"));
    doc.select(&s).next().and_then(|e| e.value().attr("content")).unwrap_or("").trim().to_string()
}

pub fn parse_series_detail(html: &str, fallback_id: Option<i64>) -> Res<SeriesDetail> {
    let doc = Html::parse_document(html);
    let og_title = meta(&doc, "og:title");
    let raw_title = if og_title.is_empty() {
        doc.select(&sel("title")).next().map(|t| t.text().collect::<String>().trim().to_string()).unwrap_or_default()
    } else {
        og_title
    };
    let full_title = site_suffix().replace(&raw_title, "").trim().to_string();
    if full_title.is_empty() {
        return Err(A7Error::parse("series title not found"));
    }
    static ID_RE: OnceLock<Regex> = OnceLock::new();
    let id = re(&ID_RE, r"/(\d+)/?$")
        .captures(&meta(&doc, "og:url"))
        .and_then(|c| c[1].parse::<i64>().ok())
        .or(fallback_id)
        .ok_or_else(|| A7Error::parse("series id not found"))?;
    let mut eps: std::collections::BTreeMap<i64, Episode> = Default::default();
    let mut slug = String::new();
    for a in doc.select(&sel("a[href*=\"/play/\"]")) {
        let href = a.value().attr("href").unwrap_or("");
        let Some(m) = play_href().captures(href) else { continue };
        let (Ok(play_id), Ok(ep)) = (m[1].parse::<i64>(), m[3].parse::<i64>()) else { continue };
        if slug.is_empty() {
            slug = m[2].to_string();
        }
        eps.entry(ep).or_insert_with(|| Episode {
            ep,
            play_id,
            url: absolute(href),
            season: 0,
            label: String::new(),
            compilation: false,
            op_start: None,
            op_end: None,
            ed_before_end: None,
        });
    }
    Ok(SeriesDetail {
        id,
        title: clean_title(&full_title),
        poster_url: absolute(&meta(&doc, "og:image")),
        description: meta(&doc, "og:description"),
        slug,
        episodes: eps.into_values().collect(),
        dub: full_title.contains("พากย์ไทย"),
        sub: full_title.contains("ซับไทย"),
        finished: full_title.contains("จบแล้ว") || !full_title.contains("ยังไม่จบ"),
        seasons: vec![],
        youtube: false,
        channel: String::new(),
        fourhd: false,
        fairy: false,
        hdr: false,
        source_url: None,
        default_skip: None,
        full_title,
    })
}

/// All player URLs from /playervy/<id>, nya.animenani.com first (stable).
pub fn parse_player_urls(html: &str) -> Vec<String> {
    let doc = Html::parse_document(html);
    let mut urls: Vec<String> = Vec::new();
    for e in doc.select(&sel("[data-video]")) {
        let u = e.value().attr("data-video").unwrap_or("").trim().to_string();
        if u.starts_with("http") && !urls.contains(&u) {
            urls.push(u);
        }
    }
    let (mut nya, rest): (Vec<_>, Vec<_>) = urls.into_iter().partition(|u| u.contains("nya.animenani.com"));
    nya.extend(rest);
    nya
}

/// decodeURIComponent semantics ('+' is kept).
pub fn percent_decode(s: &[u8]) -> String {
    percent_encoding::percent_decode(s).decode_utf8_lossy().into_owned()
}

/// Port of the embed page's bootstrap script.
pub fn parse_embed(html: &str) -> Res<VideoSource> {
    static S_RE: OnceLock<Regex> = OnceLock::new();
    let s = re(&S_RE, r#"const\s+s\s*=\s*"([^"]+)""#)
        .captures(html)
        .map(|c| c[1].to_string())
        .ok_or_else(|| A7Error::parse("embed bootstrap not found"))?;
    let mut n: String = s.chars().rev().collect::<String>().replace('-', "+").replace('_', "/");
    while n.len() % 4 != 0 {
        n.push('=');
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(n.as_bytes())
        .map_err(|e| A7Error::parse(format!("embed bootstrap decode failed: {e}")))?;
    let json = percent_decode(&bytes);
    let v: serde_json::Value =
        serde_json::from_str(&json).map_err(|e| A7Error::parse(format!("embed bootstrap json: {e}")))?;
    let obj = v.as_object().ok_or_else(|| A7Error::parse("embed bootstrap is not an object"))?;
    let st = |k: &str| obj.get(k).and_then(|x| x.as_str()).map(|x| x.to_string());
    let manifest = st("manifestUrl")
        .ok_or_else(|| A7Error::parse(format!("no manifestUrl (status={})", st("status").unwrap_or_default())))?;
    Ok(VideoSource { manifest_url: manifest, poster_url: st("posterUrl"), preview_vtt_url: st("previewVttUrl"), status: st("status") })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fx(n: &str) -> String {
        std::fs::read_to_string(format!("{}/tests/fixtures/{n}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    #[test]
    fn home_cards() {
        let cards = parse_series_cards(&fx("home.html"));
        assert!(cards.len() >= 10, "cards={}", cards.len());
        let ids: std::collections::HashSet<_> = cards.iter().map(|c| c.id).collect();
        assert_eq!(ids.len(), cards.len());
        for c in &cards {
            assert!(!c.title.trim().is_empty());
            assert!(c.poster_url.starts_with("https://www.anime-seven.com/upload/"), "poster for {}: {}", c.id, c.poster_url);
            assert_eq!(c.url, format!("https://www.anime-seven.com/{}/", c.id));
            assert!(!c.title.contains("ตอนที่"), "title not cleaned: {}", c.title);
        }
        assert!(cards.iter().any(|c| c.dub));
        assert!(cards.iter().any(|c| c.sub));
        assert!(cards.iter().any(|c| c.episode_range_text.starts_with("ตอนที่")));
    }

    #[test]
    fn series_detail() {
        let s = parse_series_detail(&fx("series-3113.html"), None).unwrap();
        assert_eq!(s.id, 3113);
        assert_eq!(s.episodes.len(), 244);
        assert_eq!(s.slug, "swallowed-star");
        assert_eq!((s.episodes[0].ep, s.episodes[0].play_id), (1, 211593));
        let last = s.episodes.last().unwrap();
        assert_eq!((last.ep, last.play_id), (244, 231714));
        assert_eq!(s.poster_url, "https://www.anime-seven.com/upload/f9a3430db9deb095e27908099c00ed3d.jpg");
        assert!(s.description.starts_with("ภัยพิบัติ"));
        assert!(s.dub);
        assert!(!s.finished);
        assert_eq!(s.title, "Swallowed Star มหาศึกล้างพิภพ");
        assert_eq!(s.episodes.iter().map(|e| e.ep).collect::<Vec<_>>(), (1..=244).collect::<Vec<_>>());
    }

    #[test]
    fn player_urls() {
        let urls = parse_player_urls(&fx("playervy-231451.html"));
        assert_eq!(urls[0], "https://nya.animenani.com/embed/mov_AdRMifbEsAjUbj");
        assert!(urls.len() >= 2);
    }

    #[test]
    fn embed_manifest() {
        let v = parse_embed(&fx("embed.html")).unwrap();
        assert_eq!(v.manifest_url, "https://cat.animenani.com/o/aBO36k-NWAl44y/a");
        assert_eq!(v.poster_url.as_deref(), Some("https://cat.animenani.com/o/aBO36k-NWAl44y/p"));
        assert_eq!(v.status.as_deref(), Some("ready"));
    }

    #[test]
    fn percent_decode_keeps_plus() {
        assert_eq!(percent_decode(b"a+b%20c"), "a+b c");
        assert_eq!(percent_decode("%E0%B8%81".as_bytes()), "ก");
    }

    #[test]
    fn cloudflare_detection() {
        assert!(is_cloudflare_challenge(403, &fx("cloudflare-challenge.html")));
        assert!(!is_cloudflare_challenge(200, &fx("home.html")));
    }

    #[test]
    fn titles() {
        assert_eq!(clean_title("Swallowed Star มหาศึกล้างพิภพ ตอนที่ 1-244 พากย์ไทย ยังไม่จบ"), "Swallowed Star มหาศึกล้างพิภพ");
    }
}
