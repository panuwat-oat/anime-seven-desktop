//! `--selftest`: headless checks against the LIVE site; prints PASS/FAIL lines and exits (0 = all passed).
use crate::client::Client;
use crate::commands::video_info;
use crate::net::Net;
use crate::videoproto;
use crate::ytcatalog::YtCatalog;
use std::sync::Arc;
use tauri::AppHandle;
use url::Url;

struct Report {
    failed: u32,
}
impl Report {
    fn check(&mut self, ok: bool, name: &str, detail: String) {
        if !ok {
            self.failed += 1;
        }
        println!("{} {}{}", if ok { "PASS" } else { "FAIL" }, name, if detail.is_empty() { String::new() } else { format!(" :: {detail}") });
    }
}

/// Run the scheme handler the way a request from the page would: `http://a7v.localhost/<host>/<path>?<q>`.
async fn via_proxy(net: &Net, proto_url: &str) -> videoproto::ProxyResponse {
    let u = Url::parse(proto_url).expect("proto url");
    videoproto::handle(net, "GET", u.path(), u.query(), None).await
}

pub async fn run(_app: AppHandle, client: Arc<Client>, yt: Arc<YtCatalog>, net: Arc<Net>) -> i32 {
    let mut r = Report { failed: 0 };
    println!("== anime-seven-desktop selftest ==");

    match client.home().await {
        Ok(cards) => {
            let firsts: Vec<_> = cards.iter().take(3).map(|c| format!("\"{}\" (id {})", c.title, c.id)).collect();
            r.check(cards.len() >= 10, "home()", format!("{} cards; first: {}", cards.len(), firsts.join(", ")));
        }
        Err(e) => r.check(false, "home()", e.to_string()),
    }

    let mut latest_play = None;
    match client.series(3113).await {
        Ok(s) => {
            let last = s.episodes.last().cloned();
            r.check(
                s.slug == "swallowed-star" && s.episodes.len() >= 200,
                "series(3113)",
                format!("\"{}\" slug={} episodes={} last=ep{}", s.title, s.slug, s.episodes.len(), last.as_ref().map(|e| e.ep).unwrap_or(0)),
            );
            latest_play = last;
        }
        Err(e) => r.check(false, "series(3113)", e.to_string()),
    }

    if let Some(ep) = latest_play {
        match video_info(&client, ep.play_id).await {
            Ok(v) => {
                r.check(v.src.starts_with(&format!("{}/cat.animenani.com/", videoproto::PROTO_BASE)), "video(latest)", format!("playId={} ep={} src={}", ep.play_id, ep.ep, v.src));
                r.check(v.preview_vtt.is_some() || v.poster.is_some(), "video poster/previewVtt", format!("poster={} previewVtt={}", v.poster.as_deref().unwrap_or("-"), v.preview_vtt.as_deref().unwrap_or("-")));
                proxy_chain(&mut r, &net, &v.src, v.preview_vtt.as_deref()).await;
            }
            Err(e) => r.check(false, "video(latest)", e.to_string()),
        }
    }

    let yc = yt.cards();
    let dr = yt.all().into_iter().find(|s| s.slug == "yt-dr-stone");
    r.check(
        !yc.is_empty() && dr.as_ref().map(|d| d.episodes.len()).unwrap_or(0) > 0,
        "ytCatalog()",
        format!("{} series; dr-stone episodes={}", yc.len(), dr.map(|d| d.episodes.len()).unwrap_or(0)),
    );

    match client.search("swallowed").await {
        Ok(cards) => r.check(
            cards.iter().any(|c| c.id == 3113),
            "search(\"swallowed\") via CF path",
            format!("{} results, first: {}", cards.len(), cards.first().map(|c| c.title.as_str()).unwrap_or("-")),
        ),
        Err(e) => r.check(false, "search(\"swallowed\") via CF path", e.to_string()),
    }

    println!("== {} ==", if r.failed == 0 { "ALL PASSED".to_string() } else { format!("{} FAILED", r.failed) });
    if r.failed == 0 {
        0
    } else {
        1
    }
}

async fn proxy_chain(r: &mut Report, net: &Net, master_url: &str, vtt: Option<&str>) {
    let master = via_proxy(net, master_url).await;
    let mtext = String::from_utf8_lossy(&master.body).to_string();
    r.check(master.status == 200 && mtext.starts_with("#EXTM3U"), "proxy master playlist", format!("status={} bytes={}", master.status, master.body.len()));
    let Some(media_url) = mtext.lines().find(|l| !l.starts_with('#') && !l.trim().is_empty()).map(|s| s.to_string()) else {
        r.check(false, "master has a variant", mtext);
        return;
    };
    r.check(media_url.starts_with(&format!("{}/cat.animenani.com/", videoproto::PROTO_BASE)), "master rewritten to a7v", media_url.clone());

    let media = via_proxy(net, &media_url).await;
    let ptext = String::from_utf8_lossy(&media.body).to_string();
    let segs: Vec<&str> = ptext.lines().filter(|l| !l.starts_with('#') && !l.trim().is_empty()).collect();
    r.check(
        media.status == 200 && !segs.is_empty() && segs.iter().all(|s| s.starts_with(&format!("{}/", videoproto::PROTO_BASE))),
        "proxy media playlist",
        format!("status={} segments={}", media.status, segs.len()),
    );
    let Some(first) = segs.first() else { return };

    let seg = via_proxy(net, first).await;
    let b = &seg.body;
    let ok = seg.status == 200 && b.len() > 188 * 6 && b[0] == 0x47 && b[188] == 0x47 && b[376] == 0x47;
    r.check(ok, "proxy first segment is MPEG-TS", format!("status={} bytes={} b[0]=0x{:02x} b[188]=0x{:02x}", seg.status, b.len(), b.first().copied().unwrap_or(0), b.get(188).copied().unwrap_or(0)));

    if let Some(vtt) = vtt {
        let v = via_proxy(net, vtt).await;
        let text = String::from_utf8_lossy(&v.body).to_string();
        r.check(v.status == 200 && text.starts_with("WEBVTT"), "proxy previewVtt", format!("status={} bytes={}", v.status, v.body.len()));
        if let Some(img) = text.lines().find(|l| l.contains("xywh") || l.ends_with(".jpg") || l.ends_with(".webp")) {
            let img_url = img.split('#').next().unwrap_or(img);
            if img_url.starts_with(&format!("{}/", videoproto::PROTO_BASE)) {
                let s = via_proxy(net, img_url).await;
                r.check(s.status == 200 && !s.body.is_empty(), "proxy preview sprite", format!("status={} bytes={}", s.status, s.body.len()));
            }
        }
    }
}
