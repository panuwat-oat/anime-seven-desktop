//! Thai-dub series from official YouTube channels (resources/youtube.json). Port of data/YtCatalog.kt.
use crate::error::{A7Error, Res};
use crate::net::Net;
use crate::parsers::{Episode, Season, SeriesCard, SeriesDetail};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::RwLock;

pub const BASE_ID: i64 = 1_000_000;
pub const REMOTE: &str = "https://raw.githubusercontent.com/panuwat-oat/anime-seven-app/HEAD/catalog/youtube.json";
pub const BUNDLED: &str = include_str!("../resources/youtube.json");

pub fn is_yt(id: i64) -> bool {
    (BASE_ID..crate::fourhd::BASE_ID).contains(&id)
}
pub fn watch_url(id: &str) -> String {
    format!("https://www.youtube.com/watch?v={id}")
}

#[derive(Deserialize)]
struct RawVideo {
    id: String,
    title: Option<String>,
    /// [start, end] in seconds; ignored unless exactly 2 ints with end > start.
    op: Option<Vec<serde_json::Value>>,
    /// seconds before the end where the ED starts (0 = post-credits scene).
    ed: Option<i64>,
}
#[derive(Deserialize)]
struct RawSeason {
    name: Option<String>,
    compilation: Option<bool>,
    videos: Vec<RawVideo>,
}
#[derive(Deserialize)]
struct RawSeries {
    key: String,
    title: Option<String>,
    channel: Option<String>,
    poster: Option<String>,
    #[serde(rename = "introEnd")]
    intro_end: Option<i64>,
    #[serde(rename = "outroSkip")]
    outro_skip: Option<i64>,
    seasons: Vec<RawSeason>,
}
#[derive(Deserialize)]
struct RawRoot {
    series: Vec<RawSeries>,
}

/// Series (ids BASE_ID+index) with their default (introEnd, outroSkip). Episodes numbered 1..N across seasons.
pub fn parse(text: &str) -> Res<Vec<SeriesDetail>> {
    let root: RawRoot = serde_json::from_str(text).map_err(|e| A7Error::parse(format!("youtube.json: {e}")))?;
    Ok(root
        .series
        .into_iter()
        .enumerate()
        .map(|(idx, s)| {
            let channel = s.channel.clone().unwrap_or_default();
            let mut eps: Vec<Episode> = Vec::new();
            for (si, se) in s.seasons.iter().enumerate() {
                let comp = se.compilation.unwrap_or(false);
                for (vi, vo) in se.videos.iter().enumerate() {
                    let label = if comp {
                        vo.title.clone().or_else(|| se.name.clone()).unwrap_or_default()
                    } else {
                        format!("{} ตอน {}", se.name.clone().unwrap_or_default(), vi + 1)
                    };
                    let op = vo.op.as_ref().and_then(|v| match v.as_slice() {
                        [a, b] => match (a.as_i64(), b.as_i64()) {
                            (Some(a), Some(b)) if b > a => Some((a, b)),
                            _ => None,
                        },
                        _ => None,
                    });
                    eps.push(Episode {
                        ep: eps.len() as i64 + 1,
                        play_id: 0,
                        url: watch_url(&vo.id),
                        season: si as i64 + 1,
                        label,
                        compilation: comp,
                        op_start: op.map(|o| o.0),
                        op_end: op.map(|o| o.1),
                        ed_before_end: vo.ed,
                    });
                }
            }
            let title = s.title.clone().unwrap_or_default();
            SeriesDetail {
                id: BASE_ID + idx as i64,
                full_title: title.clone(),
                title,
                poster_url: s.poster.clone().unwrap_or_default(),
                description: format!("พากย์ไทยจากช่อง {channel} บน YouTube"),
                slug: format!("yt-{}", s.key),
                episodes: eps,
                dub: true,
                sub: false,
                finished: true,
                seasons: s
                    .seasons
                    .iter()
                    .map(|se| Season { name: se.name.clone().unwrap_or_default(), compilation: se.compilation.unwrap_or(false) })
                    .collect(),
                youtube: true,
                channel,
                fourhd: false,
                fairy: false,
                hdr: false,
                source_url: None,
                default_skip: Some((s.intro_end.unwrap_or(0), s.outro_skip.unwrap_or(0))),
            }
        })
        .collect())
}

pub struct YtCatalog {
    series: RwLock<Vec<SeriesDetail>>,
    cache_file: Option<PathBuf>,
}

impl YtCatalog {
    pub fn new(cache_file: Option<PathBuf>) -> Self {
        let c = YtCatalog { series: RwLock::new(vec![]), cache_file };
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
        match parse(text) {
            Ok(v) if !v.is_empty() => {
                let skips: HashMap<String, (i64, i64)> =
                    v.iter().filter_map(|d| d.default_skip.map(|s| (d.slug.clone(), s))).collect();
                crate::history::set_extra_skip(skips);
                *self.series.write().unwrap() = v;
                true
            }
            _ => false,
        }
    }

    pub fn all(&self) -> Vec<SeriesDetail> {
        self.series.read().unwrap().clone()
    }
    pub fn detail(&self, id: i64) -> Option<SeriesDetail> {
        self.series.read().unwrap().iter().find(|s| s.id == id).cloned()
    }
    pub fn id_for_slug(&self, slug: &str) -> Option<i64> {
        self.series.read().unwrap().iter().find(|s| s.slug == slug).map(|s| s.id)
    }
    pub fn cards(&self) -> Vec<SeriesCard> {
        self.series
            .read()
            .unwrap()
            .iter()
            .map(|d| SeriesCard {
                id: d.id,
                url: d.episodes.first().map(|e| e.url.clone()).unwrap_or_default(),
                title: d.title.clone(),
                full_title: d.full_title.clone(),
                poster_url: d.poster_url.clone(),
                dub: true,
                sub: false,
                episode_range_text: if d.episodes.is_empty() { String::new() } else { format!("ตอนที่ 1-{}", d.episodes.len()) },
                youtube: Some(true),
                slug: Some(d.slug.clone()),
            })
            .collect()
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

    #[test]
    fn bundled_catalog_parses() {
        let v = parse(BUNDLED).unwrap();
        let dr = v.iter().find(|s| s.slug == "yt-dr-stone").expect("dr stone");
        assert_eq!(dr.id, BASE_ID);
        assert_eq!(dr.episodes.len(), 96);
        assert_eq!(dr.episodes[0].url, "https://www.youtube.com/watch?v=F0mucq3YryM");
        assert_eq!(dr.episodes[0].label, "ภาค 1 ตอน 1");
        assert_eq!(dr.default_skip, Some((0, 75)));
        assert!(dr.youtube && dr.dub);
        assert_eq!((1..=96).collect::<Vec<_>>(), dr.episodes.iter().map(|e| e.ep).collect::<Vec<_>>());
    }

    #[test]
    fn per_episode_op_and_ed() {
        let j = r#"{"series":[{"key":"y","title":"Y","channel":"C","poster":"p","seasons":[{"name":"S","videos":[
            {"id":"aaaaaaaaaaa","op":[95,184],"ed":88},{"id":"bbbbbbbbbbb"},{"id":"ccccccccccc","op":[50,40]},
            {"id":"ddddddddddd","op":[1,2,3],"ed":0}]}]}]}"#;
        let eps = &parse(j).unwrap()[0].episodes;
        assert_eq!((eps[0].op_start, eps[0].op_end, eps[0].ed_before_end), (Some(95), Some(184), Some(88)));
        assert_eq!((eps[1].op_start, eps[1].op_end, eps[1].ed_before_end), (None, None, None));
        assert_eq!((eps[2].op_start, eps[2].op_end), (None, None)); // invalid window ignored
        assert_eq!((eps[3].op_end, eps[3].ed_before_end), (None, Some(0))); // wrong arity ignored; ed 0 kept
    }

    #[test]
    fn bundled_has_per_episode_times() {
        let v = parse(BUNDLED).unwrap();
        let dr = v.iter().find(|s| s.slug == "yt-dr-stone").unwrap();
        assert_eq!(dr.episodes[0].op_end, None); // episode 1: no times detected
        let first = &dr.episodes[1];
        assert_eq!((first.op_start, first.op_end, first.ed_before_end), (Some(136), Some(225), Some(92)));
        assert!(dr.episodes.iter().any(|e| e.op_end.is_none()));
    }

    #[test]
    fn apply_rejects_garbage_and_keeps_old() {
        let c = YtCatalog::new(None);
        let before = c.all().len();
        assert!(!c.apply("not json"));
        assert!(!c.apply(r#"{"series":[]}"#));
        assert_eq!(c.all().len(), before);
        assert_eq!(c.id_for_slug("yt-dr-stone"), Some(BASE_ID));
        assert_eq!(c.cards()[0].episode_range_text, "ตอนที่ 1-96");
    }
}
