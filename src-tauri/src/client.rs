//! Port of data/AnimeSevenClient.kt.
use crate::cf::CfFn;
use crate::error::{A7Error, Kind, Res};
use crate::net::Net;
use crate::parsers::{self as P, SeriesCard, SeriesDetail, VideoSource, BASE};
use crate::fairy::{self, FairyCatalog};
use crate::fourhd::{self, HdCatalog};
use crate::hdr::{self, HdrCatalog};
use crate::ytcatalog::{self, YtCatalog};
use std::sync::{Arc, RwLock};

pub struct Client {
    pub net: Arc<Net>,
    pub yt: Arc<YtCatalog>,
    pub hd: Arc<HdCatalog>,
    pub hdr: Arc<HdrCatalog>,
    pub fa: Arc<FairyCatalog>,
    cf: RwLock<Option<CfFn>>,
}

impl Client {
    pub fn new(net: Arc<Net>, yt: Arc<YtCatalog>, hd: Arc<HdCatalog>, hdr: Arc<HdrCatalog>, fa: Arc<FairyCatalog>) -> Arc<Client> {
        Arc::new(Client { net, yt, hd, hdr, fa, cf: RwLock::new(None) })
    }

    pub fn set_cf(&self, f: CfFn) {
        *self.cf.write().unwrap() = Some(f);
    }

    async fn cf_fetch(&self, url: &str) -> Res<String> {
        let f = self.cf.read().unwrap().clone();
        match f {
            Some(f) => f(url.to_string()).await,
            None => Err(A7Error::new(Kind::Blocked, format!("Cloudflare challenge at {url}"))),
        }
    }

    /// GET and map status codes to typed errors.
    async fn get(&self, url: &str, referer: Option<&str>) -> Res<String> {
        let p = self.net.get(url, referer).await?;
        if P::is_cloudflare_challenge(p.code, &p.body) {
            return Err(A7Error::new(Kind::Blocked, format!("Cloudflare challenge at {url}")));
        }
        match p.code {
            404 => Err(A7Error::new(Kind::NotFound, format!("404 {url}"))),
            403 => Err(A7Error::new(Kind::Blocked, format!("403 {url}"))),
            200..=299 => Ok(p.body),
            c => Err(A7Error::network(format!("HTTP {c} {url}"))),
        }
    }

    /// Plain fetch first; on a Cloudflare challenge fall back to the hidden window.
    async fn get_with_cf_fallback(&self, url: &str) -> Res<String> {
        let p = self.net.get(url, None).await?;
        if P::is_cloudflare_challenge(p.code, &p.body) {
            return self.cf_fetch(url).await;
        }
        match p.code {
            404 => Err(A7Error::new(Kind::NotFound, format!("404 {url}"))),
            403 => self.cf_fetch(url).await,
            200..=299 => Ok(p.body),
            c => Err(A7Error::network(format!("HTTP {c} {url}"))),
        }
    }

    pub async fn home(&self) -> Res<Vec<SeriesCard>> {
        Ok(P::parse_series_cards(&self.get(&format!("{BASE}/"), None).await?))
    }

    pub async fn series(&self, id: i64) -> Res<SeriesDetail> {
        if ytcatalog::is_yt(id) {
            return self.yt.detail(id).ok_or_else(|| A7Error::new(Kind::NotFound, format!("no YouTube series {id}")));
        }
        if fourhd::is_4hd(id) {
            return self.hd.series(&self.net, id).await;
        }
        if hdr::is_hdr(id) {
            return self.hdr.series(&self.net, id).await;
        }
        if fairy::is_fairy(id) {
            return self.fa.detail(id).ok_or_else(|| A7Error::new(Kind::NotFound, format!("no FairyAnime series {id}")));
        }
        P::parse_series_detail(&self.get(&format!("{BASE}/{id}/"), None).await?, Some(id))
    }

    pub async fn search(&self, query: &str) -> Res<Vec<SeriesCard>> {
        let mut u = url::Url::parse(&format!("{BASE}/index.php")).unwrap();
        u.query_pairs_mut().append_pair("search", query);
        let mut cards = P::parse_series_cards(&self.get_with_cf_fallback(u.as_str()).await?);
        // FairyAnime catalog titles that match are listed after the web results
        cards.extend(self.fa.search(query));
        Ok(cards)
    }

    pub async fn player_urls(&self, play_id: i64) -> Res<Vec<String>> {
        let html = self.get(&format!("{BASE}/playervy/{play_id}"), Some(&format!("{BASE}/playery/{play_id}"))).await?;
        Ok(P::parse_player_urls(&html))
    }

    /// 4hd episode page -> master.m3u8 (always resolved fresh: the token is bound to the UA and expires in ~3 h).
    pub async fn fourhd_source(&self, episode_url: &str) -> Res<fourhd::Master> {
        fourhd::resolve(&self.net, episode_url).await
    }

    /// 123-HD episode page -> master playlist + the audio server used (resolved fresh each call).
    /// `preferred` = the server label to try first (`พากย์ไทย` / `ซับไทย`); None = dub first.
    pub async fn hdr_source(&self, episode_url: &str, preferred: Option<&str>) -> Res<hdr::Resolved> {
        hdr::resolve(&self.net, episode_url, preferred).await
    }

    /// FairyAnime watch page -> HLS master playlist URL (always resolved fresh).
    pub async fn fairy_source(&self, episode_url: &str) -> Res<String> {
        fairy::resolve(&self.net, episode_url).await
    }

    pub async fn video_source(&self, play_id: i64) -> Res<VideoSource> {
        let players = self.player_urls(play_id).await?;
        let nya = players
            .iter()
            .find(|u| u.contains("nya.animenani.com"))
            .ok_or_else(|| A7Error::new(Kind::NotFound, format!("no nya player for play {play_id} (found {} other)", players.len())))?;
        let html = self.get(nya, Some(&format!("{BASE}/"))).await?;
        P::parse_embed(&html)
    }
}
