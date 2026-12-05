//! Western TV series (Thai dub) from 4hd.me (resources/4hd.json). Spec: docs/4hd-source.md of the Android repo.
//!
//! Catalog = bundled + refreshed from GitHub (same scheme as ytcatalog.rs); episodes are read live from the show
//! page; an episode is resolved to its HLS master playlist in 5 HTTP calls that all use [`FOURHD_UA`] (the token in
//! the m3u8 URL is bound to that User-Agent, so the a7v proxy must send the same one).
use crate::error::{A7Error, Kind, Res};
use crate::net::{Net, FOURHD_UA};
use crate::parsers::{Episode, Season, SeriesCard, SeriesDetail};
use regex::Regex;
use scraper::{ElementRef, Html, Node, Selector};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{OnceLock, RwLock};

pub const BASE_ID: i64 = 2_000_000;
pub const REMOTE: &str = "https://raw.githubusercontent.com/panuwat-oat/anime-seven-app/HEAD/catalog/4hd.json";
pub const BUNDLED: &str = include_str!("../resources/4hd.json");

const SITE: &str = "https://4hd.me";
const SITE_REFERER: &str = "https://4hd.me/";
const NOT_FOUND_MSG: &str = "หาลิงก์ผู้เล่นของ 4hd ไม่เจอ";

pub fn is_4hd(id: i64) -> bool {
    (BASE_ID..crate::fairy::BASE_ID).contains(&id)
}

/// Only 4hd.me episode pages are ever resolved (the command takes a URL from the page).
pub fn is_episode_url(url: &str) -> bool {
    match url::Url::parse(url) {
        Ok(u) => u.scheme() == "https" && u.host_str() == Some("4hd.me"),
        Err(_) => false,
    }
}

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

/// A catalog entry: what is known without opening the show page.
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
        format!("4hd-{}", self.key)
    }
}

pub fn parse_catalog(text: &str) -> Res<Vec<Entry>> {
    let root: RawRoot = serde_json::from_str(text).map_err(|e| A7Error::parse(format!("4hd.json: {e}")))?;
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

// ---------------------------------------------------------------- show page

fn sel(s: &str) -> Selector {
    Selector::parse(s).unwrap()
}
fn re(cell: &'static OnceLock<Regex>, p: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(p).unwrap())
}

/// First text node of an element (skips child elements such as `<i>date</i>`).
fn own_text(el: ElementRef) -> String {
    for c in el.children() {
        if let Node::Text(t) = c.value() {
            let s = t.trim();
            if !s.is_empty() {
                return s.to_string();
            }
        }
    }
    String::new()
}

/// Seasons + episodes (numbered 1..N across seasons) of a show page. `Episode.season` is the 1-based season index,
/// label = "ซีซั่น S ตอน E". Empty when the page has no `#seasons` block.
pub fn parse_show(html: &str) -> (Vec<Season>, Vec<Episode>) {
    static NUM: OnceLock<Regex> = OnceLock::new();
    let num = re(&NUM, r"(\d+)\s*-\s*(\d+)");
    let doc = Html::parse_document(html);
    let mut seasons = Vec::new();
    let mut eps: Vec<Episode> = Vec::new();
    for (si, se) in doc.select(&sel("#seasons .se-c")).enumerate() {
        let name = se.select(&sel(".se-q .title")).next().map(own_text).filter(|s| !s.is_empty()).unwrap_or_else(|| format!("ซีซั่น {}", si + 1));
        seasons.push(Season { name, compilation: false });
        let mut rows: Vec<(i64, i64, String)> = Vec::new();
        for (ri, li) in se.select(&sel("ul.episodios li")).enumerate() {
            let Some(href) = li.select(&sel(".episodiotitle a")).next().and_then(|a| a.value().attr("href")) else { continue };
            let numerando = li.select(&sel(".numerando")).next().map(|n| n.text().collect::<String>()).unwrap_or_default();
            let (s, e) = match num.captures(&numerando) {
                Some(c) => (c[1].parse().unwrap_or(si as i64 + 1), c[2].parse().unwrap_or(ri as i64 + 1)),
                None => (si as i64 + 1, ri as i64 + 1),
            };
            rows.push((s, e, href.to_string()));
        }
        rows.sort_by_key(|r| r.1);
        for (s, e, url) in rows {
            eps.push(Episode {
                ep: eps.len() as i64 + 1,
                play_id: 0,
                url,
                season: si as i64 + 1,
                label: format!("ซีซั่น {s} ตอน {e}"),
                compilation: false,
                op_start: None,
                op_end: None,
                ed_before_end: None,
            });
        }
    }
    (seasons, eps)
}

pub fn detail_of(entry: &Entry, html: &str) -> Res<SeriesDetail> {
    let (seasons, episodes) = parse_show(html);
    if episodes.is_empty() {
        return Err(A7Error::new(Kind::NotFound, format!("ไม่พบรายการตอนในหน้า 4hd ของ {}", entry.title)));
    }
    Ok(SeriesDetail {
        id: entry.id,
        title: entry.title.clone(),
        full_title: entry.title.clone(),
        poster_url: entry.poster.clone(),
        description: entry.description.clone(),
        slug: entry.slug(),
        episodes,
        dub: true,
        sub: false,
        finished: true,
        seasons,
        youtube: false,
        channel: String::new(),
        fourhd: true,
        fairy: false,
        hdr: false,
        source_url: Some(entry.show_url.clone()),
        default_skip: Some((entry.intro_end, entry.outro_skip)),
    })
}

// ---------------------------------------------------------------- episode -> master.m3u8

#[derive(Debug, Clone, PartialEq)]
pub struct PlayerOption {
    pub post: String,
    pub nume: String,
    pub kind: String,
}

/// The Thai-dub player option of an episode page (first non-trailer option when none says พากย์ไทย).
pub fn parse_player_option(html: &str) -> Option<PlayerOption> {
    let doc = Html::parse_document(html);
    let opts: Vec<(bool, PlayerOption)> = doc
        .select(&sel("li.dooplay_player_option"))
        .filter_map(|li| {
            let v = li.value();
            let nume = v.attr("data-nume")?;
            if nume == "trailer" {
                return None;
            }
            let title = li.select(&sel(".title")).next().map(|t| t.text().collect::<String>()).unwrap_or_default();
            let o = PlayerOption { post: v.attr("data-post")?.to_string(), nume: nume.to_string(), kind: v.attr("data-type").unwrap_or("tv").to_string() };
            Some((title.contains("พากย์ไทย"), o))
        })
        .collect();
    let pick = opts.iter().position(|(thai, _)| *thai).unwrap_or(0);
    opts.into_iter().nth(pick).map(|(_, o)| o)
}

pub fn parse_embed_url(json: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    v.get("embed_url")?.as_str().filter(|s| !s.is_empty()).map(|s| s.to_string())
}

/// `https://4hd.player-247.com/tv/796511/1` -> ("796511", "1").
pub fn parse_tv_ids(embed_url: &str) -> Option<(String, String)> {
    static R: OnceLock<Regex> = OnceLock::new();
    let c = re(&R, r"/tv/(\d+)/(\d+)").captures(embed_url)?;
    Some((c[1].to_string(), c[2].to_string()))
}

/// `sources` of the get_sources JSON: the plasmaplayer embed URL.
pub fn parse_plasma_embed(json: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    v.get("sources")?.as_str().filter(|s| s.contains("/e/")).map(|s| s.to_string())
}

/// `https://plasmaplayer.com/e/<code>` -> code.
pub fn plasma_code(embed: &str) -> Option<String> {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"/e/([A-Za-z0-9]+)").captures(embed).map(|c| c[1].to_string())
}

fn digit(c: char) -> u32 {
    match c {
        '0'..='9' => c as u32 - '0' as u32,
        'a'..='z' => c as u32 - 'a' as u32 + 10,
        'A'..='Z' => c as u32 - 'A' as u32 + 36,
        _ => c as u32 - 29,
    }
}

/// JS string-literal unescape for the two escapes the packer produces.
fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c == '\\' {
            if let Some(&n) = it.peek() {
                if n == '\'' || n == '\\' {
                    out.push(n);
                    it.next();
                    continue;
                }
            }
        }
        out.push(c);
    }
    out
}

/// Unpack Dean Edwards `eval(function(p,a,c,k,e,d){…}('P',A,C,'K1|K2|…'.split('|')))`; None when there is no such script.
pub fn unpack_packer(html: &str) -> Option<String> {
    static R: OnceLock<Regex> = OnceLock::new();
    static W: OnceLock<Regex> = OnceLock::new();
    let r = re(&R, r"\}\('((?:[^'\\]|\\.)*)',\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:[^'\\]|\\.)*)'\.split\('\|'\)");
    let c = r.captures(html)?;
    let payload = unescape(&c[1]);
    let radix: u32 = c[2].parse().ok()?;
    if radix < 2 {
        return None;
    }
    let keys: Vec<String> = unescape(&c[4]).split('|').map(|s| s.to_string()).collect();
    let words = re(&W, r"\b\w+\b");
    Some(
        words
            .replace_all(&payload, |m: &regex::Captures| {
                let w = &m[0];
                let n = w.chars().try_fold(0u64, |acc, ch| {
                    let d = digit(ch);
                    if d >= radix {
                        None
                    } else {
                        acc.checked_mul(radix as u64).and_then(|x| x.checked_add(d as u64))
                    }
                });
                match n.and_then(|n| keys.get(n as usize)) {
                    Some(k) if !k.is_empty() => k.clone(),
                    _ => w.to_string(),
                }
            })
            .into_owned(),
    )
}

#[derive(Debug, Clone, PartialEq)]
pub struct Master {
    pub url: String,
    pub duration: Option<f64>,
}

/// master.m3u8 URL (+ duration) out of an unpacked plasmaplayer script.
pub fn parse_master(unpacked: &str) -> Option<Master> {
    static F: OnceLock<Regex> = OnceLock::new();
    static D: OnceLock<Regex> = OnceLock::new();
    let url = re(&F, r#"file\s*:\s*"(https?://[^"]*master\.m3u8[^"]*)""#).captures(unpacked)?[1].replace("\\/", "/");
    let duration = re(&D, r#"duration\s*:\s*"?([0-9.]+)"#).captures(unpacked).and_then(|c| c[1].parse().ok());
    Some(Master { url, duration })
}

fn nf(detail: &str) -> A7Error {
    A7Error::new(Kind::NotFound, format!("{NOT_FOUND_MSG} ({detail})"))
}

async fn text(rb: reqwest::RequestBuilder, what: &str) -> Res<String> {
    let resp = rb.send().await.map_err(A7Error::from)?;
    let code = resp.status().as_u16();
    if !(200..300).contains(&code) {
        return Err(if code == 404 { nf(&format!("{what}: HTTP 404")) } else { A7Error::network(format!("{what}: HTTP {code}")) });
    }
    resp.text().await.map_err(A7Error::from)
}

/// Episode page -> master.m3u8 (5 HTTP calls, all with FOURHD_UA). Never cache the result: the token lives ~3 h.
pub async fn resolve(net: &Net, episode_url: &str) -> Res<Master> {
    if !is_episode_url(episode_url) {
        return Err(nf("ไม่ใช่ลิงก์ของ 4hd.me"));
    }
    let c = &net.client;
    // 1. episode page -> player option
    let page = text(c.get(episode_url).header("User-Agent", FOURHD_UA), "episode page").await?;
    let opt = parse_player_option(&page).ok_or_else(|| nf("ไม่มีตัวเลือกผู้เล่น"))?;
    // 2. admin-ajax -> embed url
    let form = [("action", "doo_player_ajax"), ("post", opt.post.as_str()), ("nume", opt.nume.as_str()), ("type", opt.kind.as_str())];
    let ajax = text(
        c.post(format!("{SITE}/wp-admin/admin-ajax.php")).header("User-Agent", FOURHD_UA).header("Referer", SITE_REFERER).form(&form),
        "admin-ajax",
    )
    .await?;
    let embed = parse_embed_url(&ajax).ok_or_else(|| nf("admin-ajax ไม่ส่ง embed_url"))?;
    // 3. get_sources (s3 = plasmaplayer)
    let (id, ep) = parse_tv_ids(&embed).ok_or_else(|| nf("embed_url ผิดรูป"))?;
    let host = url::Url::parse(&embed).ok().and_then(|u| u.host_str().map(|h| h.to_string())).ok_or_else(|| nf("embed_url ผิดรูป"))?;
    let src_json = text(
        c.get(format!("https://{host}/ajax/serie/get_sources/{id}/{ep}/s3"))
            .header("User-Agent", FOURHD_UA)
            .header("Referer", embed.as_str())
            .header("X-Requested-With", "XMLHttpRequest"),
        "get_sources",
    )
    .await?;
    let plasma = parse_plasma_embed(&src_json).ok_or_else(|| nf("ไม่มีตัวเล่นหลัก (s3)"))?;
    let code = plasma_code(&plasma).ok_or_else(|| nf("plasmaplayer ผิดรูป"))?;
    // 4. plasmaplayer /dl -> packed script -> master.m3u8 (the token is bound to FOURHD_UA)
    let dl_form = [("op", "embed"), ("file_code", code.as_str()), ("auto", "1"), ("referer", "https://4hd.player-247.com/")];
    let dl = text(
        c.post("https://plasmaplayer.com/dl").header("User-Agent", FOURHD_UA).header("Referer", plasma.as_str()).form(&dl_form),
        "plasmaplayer dl",
    )
    .await?;
    let unpacked = unpack_packer(&dl).ok_or_else(|| nf("อ่านสคริปต์ plasmaplayer ไม่ได้"))?;
    parse_master(&unpacked).ok_or_else(|| nf("ไม่เจอ master.m3u8"))
}

// ---------------------------------------------------------------- catalog store

pub struct HdCatalog {
    entries: RwLock<Vec<Entry>>,
    cache_file: Option<PathBuf>,
}

impl HdCatalog {
    pub fn new(cache_file: Option<PathBuf>) -> Self {
        let c = HdCatalog { entries: RwLock::new(vec![]), cache_file };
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
                sub: false,
                episode_range_text: String::new(),
                youtube: None,
                slug: Some(e.slug()),
            })
            .collect()
    }

    /// Show page -> full series detail (episodes are read live).
    pub async fn series(&self, net: &Net, id: i64) -> Res<SeriesDetail> {
        let e = self.entry(id).ok_or_else(|| A7Error::new(Kind::NotFound, format!("no 4hd series {id}")))?;
        let html = text(net.client.get(&e.show_url).header("User-Agent", FOURHD_UA), "show page").await?;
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
        std::fs::read_to_string(format!("{}/tests/fixtures/4hd-{n}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    #[test]
    fn bundled_catalog_parses() {
        let v = parse_catalog(BUNDLED).unwrap();
        let m = v.iter().find(|e| e.key == "the-mentalist").expect("mentalist");
        assert_eq!(m.id, BASE_ID);
        assert_eq!(m.slug(), "4hd-the-mentalist");
        assert!(m.show_url.starts_with("https://4hd.me/tvshows/"));
        assert_eq!((m.intro_end, m.outro_skip), (0, 0));
        assert!(is_4hd(m.id) && !is_4hd(1_000_000));
    }

    #[test]
    fn catalog_apply_rejects_garbage_and_cards() {
        let c = HdCatalog::new(None);
        let before = c.cards().len();
        assert!(!c.apply("nope"));
        assert!(!c.apply(r#"{"series":[]}"#));
        assert_eq!(c.cards().len(), before);
        let card = &c.cards()[0];
        assert_eq!(card.slug.as_deref(), Some("4hd-the-mentalist"));
        assert_eq!(card.id, BASE_ID);
        assert!(card.dub && card.youtube.is_none());
    }

    #[test]
    fn show_page_seasons_and_episodes() {
        let (seasons, eps) = parse_show(&fx("show-mentalist.html"));
        assert_eq!(seasons.len(), 7);
        assert_eq!(seasons[0].name, "ซีซั่น 1");
        assert_eq!(seasons[6].name, "ซีซั่น 7");
        assert_eq!(eps.len(), 151);
        assert_eq!((1..=151).collect::<Vec<_>>(), eps.iter().map(|e| e.ep).collect::<Vec<_>>());
        assert_eq!(eps[0].label, "ซีซั่น 1 ตอน 1");
        assert_eq!(eps[0].season, 1);
        assert!(eps[0].url.starts_with("https://4hd.me/episodes/the-mentalist-season-1"));
        assert_eq!(eps[150].season, 7);
        assert!(eps[150].label.starts_with("ซีซั่น 7 ตอน "));
        assert!(eps.iter().all(|e| e.play_id == 0 && !e.compilation && is_episode_url(&e.url)));
        // every season index used, in order
        let mut seen: Vec<i64> = eps.iter().map(|e| e.season).collect();
        seen.dedup();
        assert_eq!(seen, (1..=7).collect::<Vec<_>>());
        assert!(parse_show("<html></html>").1.is_empty());
    }

    #[test]
    fn detail_marks_fourhd_and_dub() {
        let e = parse_catalog(BUNDLED).unwrap().remove(0);
        let d = detail_of(&e, &fx("show-mentalist.html")).unwrap();
        assert!(d.fourhd && d.dub && !d.youtube && !d.sub);
        assert_eq!(d.slug, "4hd-the-mentalist");
        assert_eq!(d.seasons.len(), 7);
        assert_eq!(d.default_skip, Some((0, 0)));
        assert_eq!(d.source_url.as_deref(), Some(e.show_url.as_str()));
        assert!(detail_of(&e, "<html></html>").is_err());
    }

    #[test]
    fn episode_page_player_option() {
        let o = parse_player_option(&fx("episode-s1e1.html")).unwrap();
        assert_eq!(o, PlayerOption { post: "75820".into(), nume: "1".into(), kind: "tv".into() });
        // thai dub wins over earlier options; trailer is never picked
        let h = "<ul><li class='dooplay_player_option' data-type='movie' data-post='1' data-nume='trailer'><span class='title'>ตัวอย่าง</span></li>\
                 <li class='dooplay_player_option' data-type='tv' data-post='2' data-nume='1'><span class='title'>ซับไทย</span></li>\
                 <li class='dooplay_player_option' data-type='tv' data-post='3' data-nume='2'><span class='title'>พากย์ไทย</span></li></ul>";
        assert_eq!(parse_player_option(h).unwrap().post, "3");
        assert!(parse_player_option("<html></html>").is_none());
    }

    #[test]
    fn ajax_and_sources_json() {
        let embed = parse_embed_url(&fx("admin-ajax.json")).unwrap();
        assert_eq!(embed, "https://4hd.player-247.com/tv/796511/1");
        assert_eq!(parse_tv_ids(&embed), Some(("796511".into(), "1".into())));
        let plasma = parse_plasma_embed(&fx("get-sources-s3.json")).unwrap();
        assert_eq!(plasma, "https://plasmaplayer.com/e/i9iao6svusff");
        assert_eq!(plasma_code(&plasma).as_deref(), Some("i9iao6svusff"));
        assert!(parse_embed_url("{}").is_none() && parse_plasma_embed("{\"sources\":\"https://abyss/x\"}").is_none());
    }

    #[test]
    fn packer_unpacks_to_master() {
        let u = unpack_packer(&fx("plasma-dl.html")).expect("unpack");
        assert!(u.contains("sources:[{file:\"https://"), "{u}");
        let m = parse_master(&u).expect("master");
        assert!(m.url.starts_with("https://cstr3-gera.plasmacdn.com/hls2/"), "{}", m.url);
        assert!(m.url.contains("/master.m3u8?t=mWPRlZjFNhLSTcDZIQTUDuNLQu96W68CilAFI2m6px4&s=") && m.url.contains("&e=10800"), "{}", m.url);
        assert_eq!(m.duration, Some(2709.12));
    }

    #[test]
    fn packer_small_example_and_garbage() {
        // classic example: payload 0 1 2 with keys
        let t = "eval(function(p,a,c,k,e,d){}('0 1=\\'2\\';',3,3,'var|x|hi'.split('|')))";
        assert_eq!(unpack_packer(t).unwrap(), "var x='hi';");
        assert!(unpack_packer("<html>no script</html>").is_none());
        assert!(parse_master("nothing here").is_none());
    }

    #[test]
    fn only_4hd_episode_urls() {
        assert!(is_episode_url("https://4hd.me/episodes/x/"));
        assert!(!is_episode_url("https://4hd.me.evil.com/x"));
        assert!(!is_episode_url("http://4hd.me/x"));
        assert!(!is_episode_url("https://evil.com/4hd.me"));
    }

    /// Live: Mentalist S1E1 -> master URL -> fetched with the same UA the proxy uses -> 200 with a playlist.
    /// `cargo test -- --ignored live_mentalist_s1e1`
    #[tokio::test]
    #[ignore]
    async fn live_mentalist_s1e1() {
        let net = Net::new();
        let c = HdCatalog::new(None);
        let d = c.series(&net, BASE_ID).await.expect("show page");
        assert!(d.episodes.len() >= 151, "episodes={}", d.episodes.len());
        let m = resolve(&net, &d.episodes[0].url).await.expect("resolve");
        println!("master: {} (duration {:?})", m.url, m.duration);
        let mu = url::Url::parse(&crate::videoproto::to_proto_url(&m.url)).unwrap();
        let p = crate::videoproto::handle(&net, "GET", mu.path(), mu.query(), None).await;
        assert_eq!(p.status, 200, "proxy master status");
        let body = String::from_utf8_lossy(&p.body).to_string();
        assert!(body.starts_with("#EXTM3U"), "{}", &body[..body.len().min(200)]);
        assert!(body.contains("http://a7v.localhost/"), "playlist must be rewritten to a7v");
        assert!(!body.contains("https://cstr"), "no plasmacdn URL may stay un-proxied");
        // direct fetch with the same UA, like the proxy does
        let r = net.client.get(&m.url).header("User-Agent", FOURHD_UA).send().await.unwrap();
        assert_eq!(r.status().as_u16(), 200);
        // and a media playlist + first segment through the proxy
        let line = body.lines().find(|l| l.starts_with("http://a7v.localhost/")).unwrap().to_string();
        let u = url::Url::parse(&line).unwrap();
        let media = crate::videoproto::handle(&net, "GET", u.path(), u.query(), None).await;
        assert_eq!(media.status, 200, "media playlist");
        let mt = String::from_utf8_lossy(&media.body).to_string();
        let seg = mt.lines().find(|l| l.starts_with("http://a7v.localhost/")).expect("segment line").to_string();
        let su = url::Url::parse(&seg).unwrap();
        let s = crate::videoproto::handle(&net, "GET", su.path(), su.query(), None).await;
        assert_eq!(s.status, 200, "segment");
        assert_eq!(s.body.first().copied(), Some(0x47), "plain TS segment");
    }
}
