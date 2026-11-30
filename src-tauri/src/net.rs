use crate::error::{A7Error, Res};
use std::sync::{Arc, RwLock};
use std::time::Duration;

/// Fallback UA; replaced by the real WebView2 UA after a Cloudflare solve (cf_clearance is bound to the UA).
const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36 Edg/149.0.0.0";

/// User-Agent for everything 4hd: the resolver (token is minted for it) and the a7v proxy for plasmacdn.com
/// (the token only works with the very same UA). Never replaced at runtime, unlike the Cloudflare-solved UA above.
pub const FOURHD_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

pub struct Page {
    pub code: u16,
    pub body: String,
}

/// Shared HTTP client: one cookie jar (also fed by Cloudflare window results) and one UA.
pub struct Net {
    pub client: reqwest::Client,
    pub jar: Arc<reqwest::cookie::Jar>,
    ua: RwLock<String>,
}

impl Net {
    pub fn new() -> Arc<Net> {
        let jar = Arc::new(reqwest::cookie::Jar::default());
        let client = reqwest::Client::builder()
            .cookie_provider(jar.clone())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(45))
            .pool_idle_timeout(Duration::from_secs(60))
            .build()
            .expect("http client");
        Arc::new(Net { client, jar, ua: RwLock::new(DEFAULT_UA.to_string()) })
    }

    pub fn ua(&self) -> String {
        self.ua.read().unwrap().clone()
    }
    pub fn set_ua(&self, ua: &str) {
        if !ua.is_empty() {
            *self.ua.write().unwrap() = ua.to_string();
        }
    }

    pub fn request(&self, url: &str, referer: Option<&str>) -> reqwest::RequestBuilder {
        let mut rb = self
            .client
            .get(url)
            .header("User-Agent", self.ua())
            .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
            .header("Accept-Language", "th,en;q=0.8");
        if let Some(r) = referer {
            rb = rb.header("Referer", r);
        }
        rb
    }

    pub async fn get(&self, url: &str, referer: Option<&str>) -> Res<Page> {
        let resp = self.request(url, referer).send().await.map_err(A7Error::from)?;
        let code = resp.status().as_u16();
        let body = resp.text().await.map_err(A7Error::from)?;
        Ok(Page { code, body })
    }
}
