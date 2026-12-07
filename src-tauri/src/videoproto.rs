//! `a7v` custom URI scheme: proxies *.animenani.com with `Referer: https://nya.animenani.com/`, rewrites playlist /
//! preview-VTT URLs back into the scheme, strips the fake PNG header off HLS segments
//! (port of player/PngStripDataSource.kt) and adds CORS headers.
//!
//! On Windows (WebView2) a custom scheme is served as `http://a7v.localhost/<upstream-host>/<path>?<query>`,
//! on macOS / Linux as `a7v://localhost/<upstream-host>/<path>?<query>`.
use crate::net::{Net, FOURHD_UA};
use url::Url;

pub const SCHEME: &str = "a7v";
// Tests assert the Windows form on every OS.
#[cfg(any(windows, test))]
pub const PROTO_BASE: &str = "http://a7v.localhost";
// WKWebView blocks the http form (App Transport Security, error -1022).
#[cfg(not(any(windows, test)))]
pub const PROTO_BASE: &str = "a7v://localhost";
pub const VIDEO_REFERER: &str = "https://nya.animenani.com/";
pub const VIDEO_ORIGIN: &str = "https://nya.animenani.com";

const TS_PACKET: usize = 188;
const TS_SYNC_RUN: usize = 6;

/// First offset where 6 consecutive MPEG-TS sync bytes (0x47) appear 188 bytes apart, or None.
pub fn find_ts_start(bytes: &[u8]) -> Option<usize> {
    let span = (TS_SYNC_RUN - 1) * TS_PACKET;
    if bytes.len() <= span {
        return None;
    }
    let last = bytes.len() - span - 1;
    (0..=last).find(|&i| bytes[i] == 0x47 && (1..TS_SYNC_RUN).all(|k| bytes[i + k * TS_PACKET] == 0x47))
}

/// Drops the fake PNG header glued in front of the MPEG-TS payload. Err when no TS sync is found.
pub fn strip_png_header(mut data: Vec<u8>) -> Result<Vec<u8>, String> {
    match find_ts_start(&data) {
        Some(0) => Ok(data),
        Some(n) => {
            data.drain(..n);
            Ok(data)
        }
        None => Err(format!("No MPEG-TS sync found in segment ({} bytes)", data.len())),
    }
}

pub fn is_segment_path(path: &str) -> bool {
    // /o/<oid>/s/<x>.webp
    path.contains("/s/") && path.ends_with(".webp")
}

/// Only these hosts are ever proxied.
pub fn is_allowed_host(host: &str) -> bool {
    host == "animenani.com" || host.ends_with(".animenani.com") || is_plasma_host(host) || is_fairy_host(host) || crate::hdr::is_hdr_host(host)
}

/// FairyAnime HLS hosts: the playlists on `*.tonytonychopper.{net,com}` and the plain-TS segment hosts
/// (`fa-newNN[-a].top`, `ani10.top`). No fake PNG header, Referer not needed, but `Accept: */*` is.
pub fn is_fairy_host(host: &str) -> bool {
    let under = |d: &str| host == d || host.strip_suffix(d).is_some_and(|p| p.ends_with('.'));
    // Segment hosts seen in the wild: fa-new01..12(-a).top, ani09.top, ani10.top (one label + ".top").
    let seg = host.strip_suffix(".top").filter(|l| !l.is_empty() && !l.contains('.')).is_some_and(|l| {
        l.starts_with("fa-new") || l.strip_prefix("ani").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    });
    under("tonytonychopper.net") || under("tonytonychopper.com") || seg
}

/// 4hd HLS hosts (`*.plasmacdn.com`): plain TS segments, token bound to FOURHD_UA, Referer not needed.
pub fn is_plasma_host(host: &str) -> bool {
    host == "plasmacdn.com" || host.ends_with(".plasmacdn.com")
}

/// https://cat.animenani.com/o/x/a?y -> http://a7v.localhost/cat.animenani.com/o/x/a?y ; other hosts unchanged.
pub fn to_proto_url(url: &str) -> String {
    let Ok(u) = Url::parse(url) else { return url.to_string() };
    let Some(host) = u.host_str() else { return url.to_string() };
    if u.scheme() != "https" || !is_allowed_host(host) {
        return url.to_string();
    }
    let mut out = format!("{PROTO_BASE}/{host}{}", u.path());
    if let Some(q) = u.query() {
        out.push('?');
        out.push_str(q);
    }
    if let Some(f) = u.fragment() {
        out.push('#');
        out.push_str(f);
    }
    out
}

/// Request path `/cat.animenani.com/o/x/a` + query -> https upstream URL, or None when the host is not allowed.
pub fn from_proto_path(path: &str, query: Option<&str>) -> Option<String> {
    let rest = path.strip_prefix('/')?;
    let (host, tail) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    if !is_allowed_host(host) {
        return None;
    }
    let mut u = format!("https://{host}{tail}");
    if let Some(q) = query {
        if !q.is_empty() {
            u.push('?');
            u.push_str(q);
        }
    }
    Some(u)
}

fn resolve_to_proto(reference: &str, base: &str) -> String {
    match Url::parse(base).and_then(|b| b.join(reference)) {
        Ok(u) => to_proto_url(u.as_str()),
        Err(_) => reference.to_string(),
    }
}

/// Rewrite every URI line and every URI="..." attribute of an HLS playlist so it goes through a7v.
pub fn rewrite_m3u8(text: &str, base_url: &str) -> String {
    // 123-HD media playlists name their (rotating) segment hosts: remember them so the lines below get proxied
    crate::hdr::learn_hosts(base_url, text);
    text.lines()
        .map(|line| {
            let t = line.trim();
            if t.is_empty() {
                return line.to_string();
            }
            if t.starts_with('#') {
                return rewrite_uri_attrs(line, base_url);
            }
            resolve_to_proto(t, base_url)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn rewrite_uri_attrs(line: &str, base: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some(i) = rest.find("URI=\"") {
        let after = &rest[i + 5..];
        let Some(j) = after.find('"') else { break };
        out.push_str(&rest[..i + 5]);
        out.push_str(&resolve_to_proto(&after[..j], base));
        out.push('"');
        rest = &after[j + 1..];
    }
    out.push_str(rest);
    out
}

/// Rewrite image URLs in a WebVTT thumbnails file (`sprite.jpg#xywh=0,0,160,90` cue payloads).
pub fn rewrite_vtt(text: &str, base_url: &str) -> String {
    text.lines()
        .map(|line| {
            let t = line.trim();
            if t.is_empty() || t.starts_with("WEBVTT") || t.starts_with("NOTE") || t.contains("-->") {
                return line.to_string();
            }
            if t.chars().all(|c| c.is_ascii_digit()) {
                return line.to_string(); // cue identifier
            }
            resolve_to_proto(t, base_url)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn is_playlist(b: &[u8]) -> bool {
    b.starts_with(b"#EXTM3U")
}
pub fn is_vtt(b: &[u8]) -> bool {
    let b = b.strip_prefix(&[0xEF, 0xBB, 0xBF][..]).unwrap_or(b);
    b.starts_with(b"WEBVTT")
}

pub struct ProxyResponse {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Vec<u8>,
}

fn cors(mut h: Vec<(&'static str, String)>) -> Vec<(&'static str, String)> {
    h.push(("access-control-allow-origin", "*".into()));
    h.push(("access-control-allow-headers", "*".into()));
    h.push(("access-control-allow-methods", "GET, HEAD, OPTIONS".into()));
    h.push(("access-control-expose-headers", "content-length, content-range".into()));
    h
}

fn fail(status: u16, msg: &str) -> ProxyResponse {
    ProxyResponse { status, headers: cors(vec![("content-type", "text/plain; charset=utf-8".into())]), body: msg.as_bytes().to_vec() }
}

/// True for segments that carry a fake image header in front of the MPEG-TS: anime-seven (`/o/<oid>/s/<x>.webp` on
/// animenani.com, PNG) and 123-HD (`/file/hls<N>/<hash>_1080/<hash>-<i>.webp` on rotating hosts, a 42-byte RIFF/WEBP).
/// plasmacdn / FairyAnime segments are plain TS and go through as-is.
pub fn is_png_segment(u: &Url) -> bool {
    let host = u.host_str().unwrap_or("");
    !is_plasma_host(host) && !is_fairy_host(host) && (is_segment_path(u.path()) || (crate::hdr::is_segment_path(u.path()) && crate::hdr::is_hdr_host(host)))
}

/// GET request for an upstream media URL with the headers each source needs. Shared by the proxy and the
/// offline downloader so both talk to the CDNs exactly the same way.
pub fn upstream_request(net: &Net, u: &Url) -> reqwest::RequestBuilder {
    let host = u.host_str().unwrap_or("");
    let rb = net.client.get(u.as_str());
    if is_plasma_host(host) {
        rb.header("User-Agent", FOURHD_UA)
    } else if is_fairy_host(host) || crate::hdr::is_hdr_host(host) {
        // FairyAnime and 123-HD (main.24playerhd.com + its segment hosts): no Referer needed
        rb.header("User-Agent", net.ua()).header("Accept", "*/*")
    } else {
        rb.header("User-Agent", net.ua()).header("Referer", VIDEO_REFERER).header("Origin", VIDEO_ORIGIN)
    }
}

/// The whole proxy, independent of Tauri so `--selftest` can call it directly.
/// `path`/`query` are those of the scheme request (`/<host>/<path>`, `a=b`).
pub async fn handle(net: &Net, method: &str, path: &str, query: Option<&str>, range: Option<&str>) -> ProxyResponse {
    handle_with(net, None, method, path, query, range).await
}

/// Response for bytes served from the offline store: playlists are rewritten (base = the requested URL), everything
/// else is a segment that was stored already stripped (never strip twice).
pub fn stored_response(bytes: Vec<u8>, target: &str) -> ProxyResponse {
    if is_playlist(&bytes) {
        let text = rewrite_m3u8(&String::from_utf8_lossy(&bytes), target);
        return ProxyResponse {
            status: 200,
            headers: cors(vec![("content-type", "application/vnd.apple.mpegurl".into()), ("cache-control", "no-store".into())]),
            body: text.into_bytes(),
        };
    }
    ProxyResponse { status: 200, headers: cors(vec![("content-type", "video/mp2t".into()), ("cache-control", "no-store".into())]), body: bytes }
}

/// [`handle`] that first looks the target up in the offline download store (no network when it is there).
pub async fn handle_with(
    net: &Net,
    store: Option<&crate::downloads::DlStore>,
    method: &str,
    path: &str,
    query: Option<&str>,
    range: Option<&str>,
) -> ProxyResponse {
    if method.eq_ignore_ascii_case("OPTIONS") {
        return ProxyResponse { status: 204, headers: cors(vec![]), body: vec![] };
    }
    let Some(target) = from_proto_path(path, query) else { return fail(403, "forbidden") };
    let Ok(u) = Url::parse(&target) else { return fail(400, "bad url") };
    if let Some(st) = store {
        let key = crate::downloads::store_key(&target);
        if let Some(bytes) = st.read_file(&key).await {
            return stored_response(bytes, &target);
        }
    }
    let segment = is_png_segment(&u);

    let mut last_err = String::new();
    for attempt in 0..2 {
        let mut rb = upstream_request(net, &u);
        if let (Some(r), false) = (range, segment) {
            rb = rb.header("Range", r); // segments are stripped whole, never ranged
        }
        let resp = match rb.send().await {
            Ok(r) => r,
            Err(e) => {
                last_err = e.to_string();
                if attempt == 0 {
                    continue;
                }
                break;
            }
        };
        let status = resp.status().as_u16();
        let ct = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).map(|s| s.to_string());
        let cr = resp.headers().get("content-range").and_then(|v| v.to_str().ok()).map(|s| s.to_string());
        let raw = match resp.bytes().await {
            Ok(b) => b.to_vec(),
            Err(e) => {
                last_err = e.to_string();
                if attempt == 0 {
                    continue;
                }
                break;
            }
        };
        if !(200..300).contains(&status) {
            if status >= 500 && attempt == 0 {
                continue;
            }
            return ProxyResponse { status, headers: cors(vec![]), body: raw };
        }
        if segment {
            return match strip_png_header(raw) {
                Ok(body) => ProxyResponse { status: 200, headers: cors(vec![("content-type", "video/mp2t".into()), ("cache-control", "no-store".into())]), body },
                Err(e) => fail(502, &e),
            };
        }
        if is_playlist(&raw) {
            let raw = crate::hdr::clean_upstream(&u, raw);
            let text = rewrite_m3u8(&String::from_utf8_lossy(&raw), &target);
            return ProxyResponse {
                status: 200,
                headers: cors(vec![("content-type", "application/vnd.apple.mpegurl".into()), ("cache-control", "no-store".into())]),
                body: text.into_bytes(),
            };
        }
        if is_vtt(&raw) {
            let text = rewrite_vtt(&String::from_utf8_lossy(&raw), &target);
            return ProxyResponse {
                status: 200,
                headers: cors(vec![("content-type", "text/vtt; charset=utf-8".into()), ("cache-control", "no-store".into())]),
                body: text.into_bytes(),
            };
        }
        let mut h = vec![];
        if let Some(c) = ct {
            h.push(("content-type", c));
        }
        if let Some(c) = cr {
            h.push(("content-range", c));
        }
        return ProxyResponse { status, headers: cors(h), body: raw };
    }
    fail(502, &last_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fx(n: &str) -> Vec<u8> {
        std::fs::read(format!("{}/tests/fixtures/{n}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    #[test]
    fn png_header_fixture_starts_at_6455() {
        let b = fx("segment-head.bin");
        assert_eq!(find_ts_start(&b), Some(6455));
        let stripped = strip_png_header(b.clone()).unwrap();
        assert_eq!(stripped.len(), b.len() - 6455);
        assert_eq!(stripped[0], 0x47);
        assert_eq!(stripped[188], 0x47);
    }

    #[test]
    fn hdr_webp_segment_fixture_starts_at_42() {
        let b = fx("hdr-segment-head.bin");
        assert_eq!(&b[..4], b"RIFF");
        assert_eq!(&b[8..12], b"WEBP");
        assert_eq!(find_ts_start(&b), Some(42));
        let stripped = strip_png_header(b.clone()).unwrap();
        assert_eq!(stripped.len(), b.len() - 42);
        assert_eq!((stripped[0], stripped[188]), (0x47, 0x47));
    }

    #[test]
    fn hdr_segments_are_stripped_only_on_known_hosts_and_shape() {
        let _g = crate::hdr::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        crate::hdr::forget_hosts();
        let seg = "https://www.life26092026.online/file/hls13/290855f2d010ae48b814c7f087d7bda0_1080/290855f2d010ae48b814c7f087d7bda0-0.webp?s=m13";
        // host not learned yet: not allowed, not stripped
        assert!(!is_allowed_host("www.life26092026.online") && !is_png_segment(&Url::parse(seg).unwrap()));
        assert_eq!(from_proto_path("/www.life26092026.online/file/hls13/x_1080/x-0.webp", Some("s=m13")), None);
        let media = String::from_utf8(fx("hdr-media-server1.m3u8")).unwrap();
        let r = rewrite_m3u8(&media, "https://main.24playerhd.com/m3u8/46291ed40b25057fafd11ac5/46291ed40b25057fafd11ac5438.m3u8");
        let segs: Vec<_> = r.lines().filter(|l| !l.starts_with('#') && !l.is_empty()).collect();
        assert_eq!(segs.len(), 542);
        assert!(segs.iter().all(|l| l.starts_with("http://a7v.localhost/www.life26092026.online/file/hls13/")), "{:?}", segs.first());
        assert!(segs[0].ends_with("-0.webp?s=m13"));
        // now allowed + stripped, and the proxy path maps back to the https upstream
        assert!(is_png_segment(&Url::parse(seg).unwrap()));
        let u = Url::parse(segs[0]).unwrap();
        assert_eq!(from_proto_path(u.path(), u.query()).as_deref(), Some(seg));
        // same path on a host that is not 24playerhd-learned stays untouched
        assert!(!is_png_segment(&Url::parse("https://evil.example/file/hls13/a_1080/a-0.webp").unwrap()));
        // the anime-seven shape is still stripped
        assert!(is_png_segment(&Url::parse("https://cat.animenani.com/o/oid/s/9.webp").unwrap()));
        crate::hdr::forget_hosts();
    }

    #[test]
    fn already_ts_returns_zero_and_noise_none() {
        let mut b = vec![0u8; 188 * 8];
        for i in 0..8 {
            b[i * 188] = 0x47;
        }
        assert_eq!(find_ts_start(&b), Some(0));
        assert_eq!(strip_png_header(b.clone()).unwrap().len(), b.len());
        let noise: Vec<u8> = (0..100_000u32)
            .map(|i| {
                let b = (i.wrapping_mul(2654435761u32) >> 13) as u8;
                if b == 0x47 { 0 } else { b }
            })
            .collect();
        assert_eq!(find_ts_start(&noise), None);
        assert!(strip_png_header(noise).is_err());
        assert_eq!(find_ts_start(&vec![0x47u8; 188 * 5]), None);
    }

    #[test]
    fn m3u8_rewrite_master_and_media() {
        let master = String::from_utf8(fx("master.m3u8")).unwrap();
        let r = rewrite_m3u8(&master, "https://cat.animenani.com/o/aBO36k-NWAl44y/a");
        assert!(r.contains("\nhttp://a7v.localhost/cat.animenani.com/o/aBO36k-NWAl44y/v/7is2qXjAY133"), "{r}");
        assert!(r.starts_with("#EXTM3U"));
        assert!(r.contains("#EXT-X-STREAM-INF:BANDWIDTH=5394131"));

        let media = String::from_utf8(fx("media.m3u8")).unwrap();
        let r = rewrite_m3u8(&media, "https://cat.animenani.com/o/aBO36k-NWAl44y/v/7is2qXjAY133");
        let segs: Vec<_> = r.lines().filter(|l| !l.starts_with('#') && !l.is_empty()).collect();
        assert!(segs.len() > 100);
        assert!(segs.iter().all(|l| l.starts_with("http://a7v.localhost/cat.animenani.com/o/aBO36k-NWAl44y/s/")), "{:?}", segs.first());
        assert!(r.contains("#EXTINF:8.333333,"));
    }

    #[test]
    fn uri_attributes_and_foreign_hosts() {
        let t = "#EXT-X-KEY:METHOD=AES-128,URI=\"/k/1\",IV=0x1\n#EXT-X-MAP:URI=\"init.mp4\"\nhttps://evil.example/x.ts\n";
        let r = rewrite_m3u8(t, "https://cat.animenani.com/o/q/v/z");
        assert!(r.contains("URI=\"http://a7v.localhost/cat.animenani.com/k/1\",IV=0x1"), "{r}");
        assert!(r.contains("URI=\"http://a7v.localhost/cat.animenani.com/o/q/v/init.mp4\""));
        assert!(r.contains("\nhttps://evil.example/x.ts"), "foreign hosts untouched");
    }

    #[test]
    fn plasmacdn_master_is_rewritten_incl_audio_uri_attrs() {
        let master = String::from_utf8(fx("4hd-master.m3u8")).unwrap();
        let base = "https://cstr3-gera.plasmacdn.com/hls2/03/00006/i9iao6svusff_,n,h,.urlset/master.m3u8?t=T&s=1&e=10800";
        let r = rewrite_m3u8(&master, base);
        assert!(!r.contains("https://"), "{r}");
        // EXT-X-MEDIA audio renditions (Thai + English) keep every query parameter
        assert!(r.contains("NAME=\"ภาษาไทย\",LANGUAGE=\"th\",AUTOSELECT=YES,DEFAULT=YES,CHANNELS=\"2\",URI=\"http://a7v.localhost/cstr3-gera.plasmacdn.com/hls2/03/00006/i9iao6svusff_n/index-a1.m3u8?t=mWPRlZjFNhLSTcDZIQTUDuNLQu96W68CilAFI2m6px4&s=1796024267&e=10800&f=34480&i=0.3&sp=0\""), "{r}");
        assert!(r.contains("NAME=\"English\",LANGUAGE=\"en\"") && r.contains("index-a2.m3u8?t="));
        // variant lines and I-frame URI attributes
        assert!(r.contains("\nhttp://a7v.localhost/cstr3-gera.plasmacdn.com/hls2/03/00006/i9iao6svusff_h/index-v1-a2.m3u8?t="));
        assert!(r.contains("#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=21021,RESOLUTION=640x360,CODECS=\"avc1.64001e\",URI=\"http://a7v.localhost/cstr3-gera.plasmacdn.com/"));
        // and back
        let u = Url::parse(&to_proto_url(base)).unwrap();
        assert_eq!(from_proto_path(u.path(), u.query()).as_deref(), Some(base));
    }

    #[test]
    fn plasmacdn_hosts_allowed_but_not_lookalikes() {
        assert!(is_allowed_host("cstr3-gera.plasmacdn.com") && is_allowed_host("plasmacdn.com"));
        assert!(!is_allowed_host("plasmacdn.com.evil.com") && !is_allowed_host("evilplasmacdn.com"));
        assert!(is_plasma_host("a.plasmacdn.com") && !is_plasma_host("cat.animenani.com"));
    }

    #[test]
    fn fairy_hosts_allowed_but_not_lookalikes() {
        for h in ["anime.tonytonychopper.net", "tonytonychopper.net", "streaming.tonytonychopper.com", "fa-new11-a.top", "fa-new01.top", "ani10.top", "ani09.top"] {
            assert!(is_allowed_host(h) && is_fairy_host(h), "{h}");
        }
        for h in ["tonytonychopper.net.evil.com", "eviltonytonychopper.net", "fa-new11-a.top.evil.com", "evil.top", "fa-new.example.com", "ani.top", "anix9.top", "x.ani10.top"] {
            assert!(!is_allowed_host(h), "{h}");
        }
        assert!(!is_fairy_host("cat.animenani.com"));
    }

    #[test]
    fn fairy_playlists_rewrite_and_segments_stay_plain_ts() {
        let master = "#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
https://anime.tonytonychopper.net/quality2/JnvXvJf3/1080/
";
        let r = rewrite_m3u8(master, "https://anime.tonytonychopper.net/file2/JnvXvJf3/");
        assert!(r.contains("
http://a7v.localhost/anime.tonytonychopper.net/quality2/JnvXvJf3/1080/"), "{r}");
        let media = "#EXTM3U
#EXTINF:5.005000,
https://fa-new11-a.top/v1/segment/10c38577489942bb528f9846044470d3/1080p/1080p0.webp
";
        let r = rewrite_m3u8(media, "https://anime.tonytonychopper.net/quality2/JnvXvJf3/1080/");
        assert!(r.contains("
http://a7v.localhost/fa-new11-a.top/v1/segment/10c38577489942bb528f9846044470d3/1080p/1080p0.webp"), "{r}");
        // ...and the proxy path maps back to the https upstream
        let u = Url::parse("http://a7v.localhost/fa-new11-a.top/v1/segment/x/1080p/1080p0.webp").unwrap();
        assert_eq!(from_proto_path(u.path(), u.query()).as_deref(), Some("https://fa-new11-a.top/v1/segment/x/1080p/1080p0.webp"));
    }

    #[test]
    fn vtt_rewrite() {
        let t = "WEBVTT\n\n1\n00:00:00.000 --> 00:00:05.000\nsprite_0.jpg#xywh=0,0,160,90\n";
        let r = rewrite_vtt(t, "https://cat.animenani.com/o/q/pv");
        assert!(r.contains("http://a7v.localhost/cat.animenani.com/o/q/sprite_0.jpg#xywh=0,0,160,90"), "{r}");
        assert!(r.contains("00:00:00.000 --> 00:00:05.000"));
    }

    #[test]
    fn url_mapping_and_allow_list() {
        assert_eq!(to_proto_url("https://cat.animenani.com/o/x/a?y=1"), "http://a7v.localhost/cat.animenani.com/o/x/a?y=1");
        assert_eq!(from_proto_path("/cat.animenani.com/o/x/a", Some("y=1")).as_deref(), Some("https://cat.animenani.com/o/x/a?y=1"));
        assert_eq!(from_proto_path("/evil.com/x", None), None);
        assert_eq!(from_proto_path("/animenani.com.evil.com/x", None), None);
        assert!(is_segment_path("/o/abc/s/xyz-1_2.webp"));
        assert!(!is_segment_path("/o/abc/p"));
    }
}
