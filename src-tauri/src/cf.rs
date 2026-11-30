//! Cloudflare fallback (port of CfWebFetcher.kt): a hidden WebView2 window loads the URL, waits until the real page
//! is there and reports `documentElement.outerHTML` back over IPC (`cf_report`). The cf_clearance cookie and the
//! WebView's user agent are copied into the shared reqwest jar / `Net` so later plain requests pass too.
use crate::error::{A7Error, Kind, Res};
use crate::net::Net;
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::oneshot;

pub type CfFn = Arc<dyn Fn(String) -> Pin<Box<dyn Future<Output = Res<String>> + Send>> + Send + Sync>;

type Pending = Mutex<HashMap<String, oneshot::Sender<(String, String)>>>;
fn pending() -> &'static Pending {
    static P: OnceLock<Pending> = OnceLock::new();
    P.get_or_init(Default::default)
}

/// Called by the `cf_report` command from the hidden window.
pub fn report(id: &str, html: String, ua: String) {
    if let Some(tx) = pending().lock().unwrap().remove(id) {
        let _ = tx.send((html, ua));
    }
}

const SHOW_AFTER: Duration = Duration::from_secs(10);
const GIVE_UP: Duration = Duration::from_secs(90);

fn init_script(id: &str) -> String {
    format!(
        r#"(function(){{
  if (window.__a7cf) return; window.__a7cf = true;
  var id = "{id}";
  var h = setInterval(function(){{
    try {{
      var t = document.title || '';
      if (t && !/^just a moment/i.test(t) && document.documentElement && document.readyState !== 'loading') {{
        clearInterval(h);
        window.__TAURI_INTERNALS__.invoke('cf_report', {{ id: id, html: document.documentElement.outerHTML, ua: navigator.userAgent }});
      }}
    }} catch (e) {{}}
  }}, 500);
}})();"#
    )
}

pub fn make(app: AppHandle, net: Arc<Net>) -> CfFn {
    Arc::new(move |url: String| {
        let app = app.clone();
        let net = net.clone();
        Box::pin(async move { fetch(app, net, url).await })
    })
}

static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub async fn fetch(app: AppHandle, net: Arc<Net>, url: String) -> Res<String> {
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let id = format!("{n}");
    let label = format!("cf-{n}");
    let parsed: tauri::Url = url.parse().map_err(|_| A7Error::parse("bad url"))?;
    let (tx, mut rx) = oneshot::channel();
    pending().lock().unwrap().insert(id.clone(), tx);

    let win = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(parsed.clone()))
        .title("Cloudflare")
        .visible(false)
        .inner_size(1000.0, 760.0)
        .initialization_script(init_script(&id))
        .additional_browser_args(&crate::browser_args())
        .build()
        .map_err(|e| A7Error::new(Kind::Blocked, format!("cannot open Cloudflare window: {e}")))?;

    let got = match tokio::time::timeout(SHOW_AFTER, &mut rx).await {
        Ok(r) => r.ok(),
        Err(_) => {
            // an interactive challenge needs the user: show the window and wait longer
            let _ = win.show();
            tokio::time::timeout(GIVE_UP - SHOW_AFTER, &mut rx).await.ok().and_then(|r| r.ok())
        }
    };
    pending().lock().unwrap().remove(&id);

    let result = match got {
        Some((html, ua)) => {
            net.set_ua(&ua);
            if let Ok(cookies) = win.cookies_for_url(parsed.clone()) {
                for c in cookies {
                    net.jar.add_cookie_str(&c.to_string(), &parsed);
                }
            }
            if html.is_empty() {
                Err(A7Error::parse("empty document from window"))
            } else {
                Ok(html)
            }
        }
        None => Err(A7Error::new(Kind::Blocked, "Cloudflare challenge timed out")),
    };
    let _ = win.destroy();
    let _ = app.get_webview_window(&label); // ensure handle released
    result
}
