//! Plain HTTP for Firebase; a trait so tests fake it. `send` returns any status; only transport failures are `Err`.
use super::sse::{SseEvent, SseParser};
use super::{FbErr, NO_NETWORK};
use crate::gist::BoxFut;
use std::time::Duration;
use tokio::sync::mpsc;

pub const JSON: &str = "application/json";
pub const FORM: &str = "application/x-www-form-urlencoded";

pub trait Rest: Send + Sync {
    /// `(status, body)` for any HTTP answer; `Err(NO_NETWORK)` when the request never got one.
    fn send<'a>(&'a self, method: &'a str, url: &'a str, body: Option<String>, content_type: &'a str) -> BoxFut<'a, Result<(u16, String), String>>;

    /// Opens an SSE stream. The events end (channel closes) when the server closes it; a non-200 start is `Err` with `code`.
    /// Dropping the receiver ends the connection.
    fn stream<'a>(&'a self, url: &'a str) -> BoxFut<'a, Result<mpsc::Receiver<SseEvent>, FbErr>>;
}

/// Normal calls: 10 s connect / 15 s total. Streams: no total timeout, 90 s without a byte (RTDB keep-alive is every 30 s).
pub struct HttpRest {
    calls: reqwest::Client,
    streams: reqwest::Client,
}

const CALL_TIMEOUT: Duration = Duration::from_secs(15);
const STREAM_IDLE: Duration = Duration::from_secs(90);

impl HttpRest {
    pub fn new() -> Self {
        let b = || reqwest::Client::builder().connect_timeout(Duration::from_secs(10)).user_agent("anime-seven-desktop");
        HttpRest { calls: b().build().expect("http client"), streams: b().build().expect("http client") }
    }
}

impl Rest for HttpRest {
    fn send<'a>(&'a self, method: &'a str, url: &'a str, body: Option<String>, content_type: &'a str) -> BoxFut<'a, Result<(u16, String), String>> {
        Box::pin(async move {
            let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
            let mut rb = self.calls.request(m, url).timeout(CALL_TIMEOUT);
            if let Some(b) = body {
                rb = rb.header("Content-Type", content_type).body(b);
            }
            let resp = rb.send().await.map_err(|_| NO_NETWORK.to_string())?;
            let code = resp.status().as_u16();
            let text = resp.text().await.map_err(|_| NO_NETWORK.to_string())?;
            Ok((code, text))
        })
    }

    fn stream<'a>(&'a self, url: &'a str) -> BoxFut<'a, Result<mpsc::Receiver<SseEvent>, FbErr>> {
        Box::pin(async move {
            let mut resp = self.streams.get(url).header("Accept", "text/event-stream").send().await.map_err(|_| FbErr::new(NO_NETWORK))?;
            if resp.status().as_u16() != 200 {
                return Err(FbErr::http(resp.status().as_u16()));
            }
            let (tx, rx) = mpsc::channel(64);
            tauri::async_runtime::spawn(async move {
                let mut buf: Vec<u8> = Vec::new();
                let mut parser = SseParser::default();
                loop {
                    let chunk = tokio::select! {
                        _ = tx.closed() => return,
                        c = tokio::time::timeout(STREAM_IDLE, resp.chunk()) => c,
                    };
                    let Ok(Ok(Some(bytes))) = chunk else { return };
                    buf.extend_from_slice(&bytes);
                    while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
                        let line: Vec<u8> = buf.drain(..=pos).collect();
                        let text = String::from_utf8_lossy(&line[..line.len() - 1]);
                        if let Some(ev) = parser.push_line(text.trim_end_matches('\r')) {
                            if tx.send(ev).await.is_err() {
                                return;
                            }
                        }
                    }
                }
            });
            Ok(rx)
        })
    }
}

#[cfg(test)]
pub mod fake {
    //! A scriptable `Rest` for the Firebase tests. The securetoken endpoint is built in and hands out T1, T2, ...
    use super::*;
    use std::collections::VecDeque;
    use std::sync::Mutex;

    #[derive(Debug, Clone)]
    pub struct Req {
        pub method: String,
        pub url: String,
        pub body: Option<String>,
    }

    /// How a scripted stream behaves after its events.
    pub enum End {
        Close,
        Hang,
        Fail(FbErr),
    }

    pub type Handler = Box<dyn FnMut(&Req) -> (u16, String) + Send>;

    pub struct FakeRest {
        handler: Mutex<Handler>,
        pub reqs: Mutex<Vec<Req>>,
        pub streams: Mutex<VecDeque<(Vec<SseEvent>, End)>>,
        pub stream_urls: Mutex<Vec<String>>,
        tokens: Mutex<u32>,
    }

    impl FakeRest {
        pub fn new(h: impl FnMut(&Req) -> (u16, String) + Send + 'static) -> std::sync::Arc<Self> {
            std::sync::Arc::new(FakeRest {
                handler: Mutex::new(Box::new(h)),
                reqs: Mutex::new(vec![]),
                streams: Mutex::new(VecDeque::new()),
                stream_urls: Mutex::new(vec![]),
                tokens: Mutex::new(0),
            })
        }
        pub fn push_stream(&self, events: Vec<(&str, &str)>, end: End) {
            let ev = events.into_iter().map(|(e, d)| SseEvent { event: e.into(), data: d.into() }).collect();
            self.streams.lock().unwrap().push_back((ev, end));
        }
        pub fn reqs(&self) -> Vec<Req> {
            self.reqs.lock().unwrap().clone()
        }
        pub fn patches(&self) -> Vec<Req> {
            self.reqs().into_iter().filter(|r| r.method == "PATCH").collect()
        }
        pub fn count(&self, method: &str) -> usize {
            self.reqs().iter().filter(|r| r.method == method).count()
        }
    }

    impl Rest for FakeRest {
        fn send<'a>(&'a self, method: &'a str, url: &'a str, body: Option<String>, _ct: &'a str) -> BoxFut<'a, Result<(u16, String), String>> {
            Box::pin(async move {
                if url.starts_with("https://securetoken") {
                    let mut t = self.tokens.lock().unwrap();
                    *t += 1;
                    return Ok((200, format!(r#"{{"id_token":"T{}","refresh_token":"r","expires_in":"3600"}}"#, *t)));
                }
                let r = Req { method: method.into(), url: url.into(), body };
                self.reqs.lock().unwrap().push(r.clone());
                Ok((self.handler.lock().unwrap())(&r))
            })
        }
        fn stream<'a>(&'a self, url: &'a str) -> BoxFut<'a, Result<mpsc::Receiver<SseEvent>, FbErr>> {
            Box::pin(async move {
                self.stream_urls.lock().unwrap().push(url.to_string());
                let (events, end) = self.streams.lock().unwrap().pop_front().expect("no scripted stream left");
                if let End::Fail(e) = end {
                    return Err(e);
                }
                let (tx, rx) = mpsc::channel(64);
                tokio::spawn(async move {
                    for e in events {
                        if tx.send(e).await.is_err() {
                            return;
                        }
                    }
                    if matches!(end, End::Hang) {
                        tx.closed().await;
                    }
                });
                Ok(rx)
            })
        }
    }
}
