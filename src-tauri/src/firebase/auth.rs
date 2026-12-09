//! Google device flow -> Google ID token -> Firebase signInWithIdp -> refreshable Firebase ID token. Never logs tokens.
use super::config;
use super::rest::{Rest, FORM, JSON};
use super::{real_clock, real_sleeper, Clock, FbErr, Sleeper};
use crate::store::Secrets;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::Notify;

const REFRESH_MARGIN_MS: i64 = 5 * 60 * 1000;
const REVOKED: [&str; 4] = ["TOKEN_EXPIRED", "USER_NOT_FOUND", "INVALID_REFRESH_TOKEN", "USER_DISABLED"];
pub const NO_TV_SECRET: &str = "เวอร์ชันนี้ไม่มีค่า TV client";
const DEVICE_CODE_URL: &str = "https://oauth2.googleapis.com/device/code";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";

#[derive(Debug, Clone, PartialEq)]
pub struct DeviceCode {
    pub user_code: String,
    pub verification_url: String,
    pub device_code: String,
    pub interval_sec: u64,
    pub expires_at_ms: i64,
}

/// What the QR code and the "open google.com/device" button point at: the page with the code already typed in.
pub fn qr_url(c: &DeviceCode) -> String {
    let q: String = url::form_urlencoded::Serializer::new(String::new()).append_pair("user_code", &c.user_code).finish();
    format!("{}?{q}", c.verification_url)
}

/// Stops a waiting device flow ("ยกเลิก", a new code, closing the dialog).
#[derive(Default)]
pub struct CancelToken {
    flag: AtomicBool,
    notify: Notify,
}

impl CancelToken {
    pub fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
        self.notify.notify_one();
    }
    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }
    async fn cancelled(&self) {
        if !self.is_cancelled() {
            self.notify.notified().await;
        }
    }
}

pub struct FirebaseAuth {
    rest: Arc<dyn Rest>,
    secrets: Arc<dyn Secrets>,
    /// A7_NO_SYNC: signed out as far as everyone can tell, and the credential store is never read.
    disabled: bool,
    tv_secret: Option<String>,
    now: Clock,
    sleep: Sleeper,
    cached: Mutex<Option<(String, i64)>>,
}

fn obj(body: &str) -> Value {
    serde_json::from_str::<Value>(body).ok().filter(|v| v.is_object()).unwrap_or_else(|| json!({}))
}

/// String or number field as text (Google sends `interval` / `expires_in` as numbers, Firebase `expiresIn` as a string).
fn field(j: &Value, k: &str) -> Option<String> {
    match j.get(k)? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn form(kv: &[(&str, &str)]) -> String {
    url::form_urlencoded::Serializer::new(String::new()).extend_pairs(kv).finish()
}

fn err_message(body: &str) -> Option<String> {
    obj(body).get("error")?.get("message")?.as_str().map(|s| s.to_string())
}

impl FirebaseAuth {
    pub fn new(rest: Arc<dyn Rest>, secrets: Arc<dyn Secrets>, disabled: bool) -> Arc<Self> {
        Self::with(rest, secrets, disabled, config::tv_secret().map(|s| s.to_string()), real_clock(), real_sleeper())
    }

    pub fn with(rest: Arc<dyn Rest>, secrets: Arc<dyn Secrets>, disabled: bool, tv_secret: Option<String>, now: Clock, sleep: Sleeper) -> Arc<Self> {
        Arc::new(FirebaseAuth { rest, secrets, disabled, tv_secret, now, sleep, cached: Mutex::new(None) })
    }

    pub fn uid(&self) -> Option<String> {
        if self.disabled { None } else { self.secrets.fb_uid() }
    }
    pub fn email(&self) -> Option<String> {
        if self.disabled { None } else { self.secrets.fb_email() }
    }
    /// Stays true after a revoked refresh token (uid kept) so the UI can ask for a new sign-in.
    pub fn signed_in(&self) -> bool {
        self.uid().is_some()
    }
    /// Signed in once but the refresh token was revoked: only a new sign-in helps.
    pub fn needs_relogin(&self) -> bool {
        !self.disabled && self.secrets.fb_uid().is_some() && self.secrets.fb_refresh_token().is_none()
    }
    pub fn has_tv_secret(&self) -> bool {
        self.tv_secret.is_some()
    }

    pub async fn start_device_flow(&self) -> Result<DeviceCode, FbErr> {
        if self.disabled {
            return Err(FbErr::new("ซิงก์ปิดอยู่ (A7_NO_SYNC)"));
        }
        if self.tv_secret.is_none() {
            return Err(FbErr::new(NO_TV_SECRET));
        }
        let body = form(&[("client_id", config::TV_CLIENT_ID), ("scope", "openid email profile")]);
        let (code, text) = self.rest.send("POST", DEVICE_CODE_URL, Some(body), FORM).await?;
        if code != 200 {
            return Err(FbErr::new(format!("ขอรหัสไม่สำเร็จ ({code})")));
        }
        let j = obj(&text);
        let need = |k: &str| field(&j, k).ok_or_else(|| FbErr::new("ขอรหัสไม่สำเร็จ"));
        Ok(DeviceCode {
            user_code: need("user_code")?,
            verification_url: need("verification_url")?,
            device_code: need("device_code")?,
            interval_sec: field(&j, "interval").and_then(|s| s.parse().ok()).unwrap_or(5),
            expires_at_ms: (self.now)() + field(&j, "expires_in").and_then(|s| s.parse::<i64>().ok()).unwrap_or(1800) * 1000,
        })
    }

    /// Polls until the user approves; returns the Google ID token.
    pub async fn await_device_flow(&self, code: &DeviceCode, cancel: &CancelToken) -> Result<String, FbErr> {
        let secret = self.tv_secret.as_deref().ok_or_else(|| FbErr::new(NO_TV_SECRET))?;
        let mut interval = code.interval_sec;
        loop {
            if (self.now)() > code.expires_at_ms {
                return Err(FbErr::new("รหัสหมดอายุ"));
            }
            tokio::select! {
                _ = (self.sleep)(Duration::from_secs(interval)) => {}
                _ = cancel.cancelled() => return Err(FbErr::new("ยกเลิกแล้ว")),
            }
            if cancel.is_cancelled() {
                return Err(FbErr::new("ยกเลิกแล้ว"));
            }
            let body = form(&[
                ("client_id", config::TV_CLIENT_ID),
                ("client_secret", secret),
                ("device_code", &code.device_code),
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ]);
            let Ok((status, text)) = self.rest.send("POST", TOKEN_URL, Some(body), FORM).await else {
                continue; // flaky network: try again next round
            };
            let j = obj(&text);
            if status == 200 {
                return field(&j, "id_token").ok_or_else(|| FbErr::new("ไม่ได้รับ id_token"));
            }
            match field(&j, "error").as_deref() {
                Some("authorization_pending") => {}
                Some("slow_down") => interval += 5,
                Some("expired_token") => return Err(FbErr::new("รหัสหมดอายุ")),
                Some("access_denied") => return Err(FbErr::new("ยกเลิกแล้ว")),
                other => return Err(FbErr::new(format!("ล็อกอินไม่สำเร็จ ({})", other.map(|s| s.to_string()).unwrap_or(status.to_string())))),
            }
        }
    }

    /// Returns the Firebase uid; stores refresh token, uid and email.
    pub async fn sign_in_with_google_id_token(&self, id_token: &str) -> Result<String, FbErr> {
        if self.disabled {
            return Err(FbErr::new("ซิงก์ปิดอยู่ (A7_NO_SYNC)"));
        }
        let enc: String = url::form_urlencoded::byte_serialize(id_token.as_bytes()).collect();
        let body = json!({
            "postBody": format!("id_token={enc}&providerId=google.com"),
            "requestUri": "http://localhost",
            "returnSecureToken": true,
        })
        .to_string();
        let (code, text) = self.rest.send("POST", &config::identity_url("accounts:signInWithIdp"), Some(body), JSON).await?;
        if code != 200 {
            return Err(FbErr::new(format!("ล็อกอิน Firebase ไม่สำเร็จ ({})", err_message(&text).unwrap_or(code.to_string()))));
        }
        let j = obj(&text);
        let uid = field(&j, "localId").ok_or_else(|| FbErr::new("ล็อกอิน Firebase ไม่สำเร็จ"))?;
        self.secrets.set_fb_refresh_token(field(&j, "refreshToken").as_deref());
        self.secrets.set_fb_uid(Some(&uid));
        self.secrets.set_fb_email(field(&j, "email").as_deref());
        self.cache(field(&j, "idToken"), field(&j, "expiresIn"));
        Ok(uid)
    }

    /// Valid Firebase ID token; refreshed when it has < 5 min left (or `force`).
    pub async fn id_token(&self, force: bool) -> Result<String, FbErr> {
        if self.disabled {
            return Err(FbErr::new("ซิงก์ปิดอยู่ (A7_NO_SYNC)"));
        }
        if !force {
            if let Some((t, exp)) = self.cached.lock().unwrap().clone() {
                if (self.now)() < exp - REFRESH_MARGIN_MS {
                    return Ok(t);
                }
            }
        }
        let refresh = self.secrets.fb_refresh_token().ok_or_else(FbErr::revoked)?;
        let body = form(&[("grant_type", "refresh_token"), ("refresh_token", &refresh)]);
        let (code, text) = self.rest.send("POST", &config::secure_token_url(), Some(body), FORM).await?;
        if code != 200 {
            let msg = err_message(&text);
            if msg.as_deref().is_some_and(|m| REVOKED.iter().any(|r| m.starts_with(r))) {
                self.secrets.set_fb_refresh_token(None); // keep uid: signed_in stays true so the UI asks for a new sign-in
                *self.cached.lock().unwrap() = None;
                return Err(FbErr::revoked());
            }
            return Err(FbErr::new(format!("ต่ออายุ token ไม่สำเร็จ ({})", msg.unwrap_or(code.to_string()))));
        }
        let j = obj(&text);
        if let Some(r) = field(&j, "refresh_token") {
            self.secrets.set_fb_refresh_token(Some(&r));
        }
        self.cache(field(&j, "id_token"), field(&j, "expires_in"));
        let cached = self.cached.lock().unwrap().clone();
        cached.map(|c| c.0).ok_or_else(|| FbErr::new("ต่ออายุ token ไม่สำเร็จ"))
    }

    pub fn sign_out(&self) {
        if self.disabled {
            return;
        }
        self.secrets.clear_firebase();
        *self.cached.lock().unwrap() = None;
    }

    fn cache(&self, token: Option<String>, expires_in_sec: Option<String>) {
        let exp = (self.now)() + expires_in_sec.and_then(|s| s.parse::<i64>().ok()).unwrap_or(3600) * 1000;
        *self.cached.lock().unwrap() = token.map(|t| (t, exp));
    }
}

#[cfg(test)]
mod tests {
    use super::super::rest::fake::{FakeRest, Req};
    use super::*;
    use crate::store::MemSecrets;
    use std::sync::atomic::AtomicI64;

    const DEVICE_BODY: &str = r#"{"device_code":"dc","user_code":"UC","verification_url":"https://g.co/device","interval":5,"expires_in":1800}"#;

    struct Rig {
        auth: Arc<FirebaseAuth>,
        secrets: Arc<MemSecrets>,
        sleeps: Arc<Mutex<Vec<u64>>>,
        time: Arc<AtomicI64>,
    }

    fn rig(rest: Arc<FakeRest>) -> Rig {
        let secrets = Arc::new(MemSecrets::default());
        let sleeps = Arc::new(Mutex::new(vec![]));
        let time = Arc::new(AtomicI64::new(0));
        let (s, t) = (sleeps.clone(), time.clone());
        let auth = FirebaseAuth::with(
            rest,
            secrets.clone(),
            false,
            Some("SECRET".into()),
            Arc::new(move || t.load(Ordering::SeqCst)),
            Arc::new(move |d| {
                s.lock().unwrap().push(d.as_millis() as u64);
                Box::pin(async {})
            }),
        );
        Rig { auth, secrets, sleeps, time }
    }

    fn far() -> DeviceCode {
        DeviceCode { user_code: "u".into(), verification_url: "v".into(), device_code: "dc".into(), interval_sec: 5, expires_at_ms: i64::MAX }
    }

    #[tokio::test]
    async fn device_flow_polls_until_token() {
        let mut polls = 0;
        let rest = FakeRest::new(move |r: &Req| {
            if r.url.ends_with("/device/code") {
                (200, DEVICE_BODY.into())
            } else {
                polls += 1;
                if polls <= 2 { (428, r#"{"error":"authorization_pending"}"#.into()) } else { (200, r#"{"id_token":"g"}"#.into()) }
            }
        });
        let r = rig(rest.clone());
        let code = r.auth.start_device_flow().await.unwrap();
        assert_eq!(code.user_code, "UC");
        assert_eq!(qr_url(&code), "https://g.co/device?user_code=UC");
        assert_eq!(r.auth.await_device_flow(&code, &CancelToken::default()).await.unwrap(), "g");
        let tokens: Vec<_> = rest.reqs().into_iter().filter(|q| q.url.ends_with("/token")).collect();
        assert_eq!(tokens.len(), 3);
        assert!(tokens[0].body.as_ref().unwrap().contains("client_secret=SECRET"));
    }

    #[tokio::test]
    async fn slow_down_adds_five_seconds() {
        let mut polls = 0;
        let rest = FakeRest::new(move |_| {
            polls += 1;
            if polls == 1 { (403, r#"{"error":"slow_down"}"#.into()) } else { (200, r#"{"id_token":"g"}"#.into()) }
        });
        let r = rig(rest);
        r.auth.await_device_flow(&far(), &CancelToken::default()).await.unwrap();
        assert_eq!(*r.sleeps.lock().unwrap(), vec![5000, 10000]);
    }

    #[tokio::test]
    async fn network_error_while_polling_retries() {
        struct Flaky(Mutex<u32>);
        impl Rest for Flaky {
            fn send<'a>(&'a self, _m: &'a str, _u: &'a str, _b: Option<String>, _c: &'a str) -> crate::gist::BoxFut<'a, Result<(u16, String), String>> {
                Box::pin(async move {
                    let mut n = self.0.lock().unwrap();
                    *n += 1;
                    if *n == 1 { Err("timeout".into()) } else { Ok((200, r#"{"id_token":"g"}"#.into())) }
                })
            }
            fn stream<'a>(&'a self, _u: &'a str) -> crate::gist::BoxFut<'a, Result<tokio::sync::mpsc::Receiver<super::super::sse::SseEvent>, FbErr>> {
                unreachable!()
            }
        }
        let flaky = Arc::new(Flaky(Mutex::new(0)));
        let auth = FirebaseAuth::with(flaky.clone(), Arc::new(MemSecrets::default()), false, Some("S".into()), Arc::new(|| 0), Arc::new(|_| Box::pin(async {})));
        assert_eq!(auth.await_device_flow(&far(), &CancelToken::default()).await.unwrap(), "g");
        assert_eq!(*flaky.0.lock().unwrap(), 2);
    }

    #[tokio::test]
    async fn device_flow_expired_denied_and_cancelled() {
        for (e, msg) in [("expired_token", "รหัสหมดอายุ"), ("access_denied", "ยกเลิกแล้ว")] {
            let r = rig(FakeRest::new(move |_| (400, format!(r#"{{"error":"{e}"}}"#))));
            assert_eq!(r.auth.await_device_flow(&far(), &CancelToken::default()).await.unwrap_err().msg, msg);
        }
        let r = rig(FakeRest::new(|_| (400, r#"{"error":"x"}"#.into())));
        let mut old = far();
        old.expires_at_ms = -1;
        assert_eq!(r.auth.await_device_flow(&old, &CancelToken::default()).await.unwrap_err().msg, "รหัสหมดอายุ");
        let c = CancelToken::default();
        c.cancel();
        assert_eq!(r.auth.await_device_flow(&far(), &c).await.unwrap_err().msg, "ยกเลิกแล้ว");
    }

    #[tokio::test]
    async fn no_tv_secret_refuses_to_start() {
        let auth = FirebaseAuth::with(FakeRest::new(|_| (500, "".into())), Arc::new(MemSecrets::default()), false, None, real_clock(), real_sleeper());
        assert_eq!(auth.start_device_flow().await.unwrap_err().msg, NO_TV_SECRET);
        assert!(!auth.has_tv_secret());
    }

    #[tokio::test]
    async fn sign_in_stores_refresh_uid_and_email() {
        let rest = FakeRest::new(|_| (200, r#"{"localId":"u1","refreshToken":"r1","email":"a@b.c","idToken":"fb","expiresIn":"3600"}"#.into()));
        let r = rig(rest.clone());
        assert_eq!(r.auth.sign_in_with_google_id_token("g").await.unwrap(), "u1");
        let body = rest.reqs()[0].body.clone().unwrap();
        assert!(body.contains(r#""postBody":"id_token=g&providerId=google.com""#), "{body}");
        assert!(body.contains(r#""returnSecureToken":true"#));
        assert_eq!((r.secrets.fb_uid().as_deref(), r.secrets.fb_refresh_token().as_deref(), r.secrets.fb_email().as_deref()), (Some("u1"), Some("r1"), Some("a@b.c")));
        assert!(r.auth.signed_in() && !r.auth.needs_relogin());
        assert_eq!(r.auth.id_token(false).await.unwrap(), "fb"); // cached from sign-in, no refresh call
        assert_eq!(rest.reqs().len(), 1);
    }

    #[tokio::test]
    async fn id_token_refreshes_when_stale() {
        let rest = FakeRest::new(|_| (200, r#"{"localId":"u1","refreshToken":"r1","idToken":"fb1","expiresIn":"3600"}"#.into()));
        let r = rig(rest.clone());
        r.auth.sign_in_with_google_id_token("g").await.unwrap();
        r.time.store(3600_000 - 5 * 60_000 - 1, Ordering::SeqCst);
        assert_eq!(r.auth.id_token(false).await.unwrap(), "fb1");
        r.time.fetch_add(2, Ordering::SeqCst);
        assert_eq!(r.auth.id_token(false).await.unwrap(), "T1"); // the fake's securetoken endpoint
        assert_eq!(r.secrets.fb_refresh_token().as_deref(), Some("r")); // rotated to the one the endpoint returned
        assert_eq!(r.auth.id_token(true).await.unwrap(), "T2"); // force
    }

    #[tokio::test]
    async fn revoked_refresh_token_needs_relogin_and_keeps_uid() {
        for m in ["TOKEN_EXPIRED", "USER_NOT_FOUND", "INVALID_REFRESH_TOKEN"] {
            let rest = FakeRest::new(|_| (200, "".into()));
            let r = rig(rest);
            r.secrets.set_fb_refresh_token(Some("r"));
            r.secrets.set_fb_uid(Some("u1"));
            // a rest that answers the securetoken call with the revoked error
            let auth = FirebaseAuth::with(
                Arc::new(Revoked(m)),
                r.secrets.clone(),
                false,
                None,
                Arc::new(|| 0),
                Arc::new(|_| Box::pin(async {})),
            );
            let e = auth.id_token(false).await.unwrap_err();
            assert!(e.revoked);
            assert_eq!(e.msg, "ต้องล็อกอินใหม่");
            assert_eq!(r.secrets.fb_refresh_token(), None);
            assert_eq!(r.secrets.fb_uid().as_deref(), Some("u1"));
            assert!(auth.signed_in() && auth.needs_relogin());
        }
    }

    struct Revoked(&'static str);
    impl Rest for Revoked {
        fn send<'a>(&'a self, _m: &'a str, _u: &'a str, _b: Option<String>, _c: &'a str) -> crate::gist::BoxFut<'a, Result<(u16, String), String>> {
            let m = self.0;
            Box::pin(async move { Ok((400, format!(r#"{{"error":{{"message":"{m}"}}}}"#))) })
        }
        fn stream<'a>(&'a self, _u: &'a str) -> crate::gist::BoxFut<'a, Result<tokio::sync::mpsc::Receiver<super::super::sse::SseEvent>, FbErr>> {
            unreachable!()
        }
    }

    #[tokio::test]
    async fn transient_refresh_error_keeps_the_token() {
        struct Down;
        impl Rest for Down {
            fn send<'a>(&'a self, _m: &'a str, _u: &'a str, _b: Option<String>, _c: &'a str) -> crate::gist::BoxFut<'a, Result<(u16, String), String>> {
                Box::pin(async { Ok((503, "oops".into())) })
            }
            fn stream<'a>(&'a self, _u: &'a str) -> crate::gist::BoxFut<'a, Result<tokio::sync::mpsc::Receiver<super::super::sse::SseEvent>, FbErr>> {
                unreachable!()
            }
        }
        let secrets = Arc::new(MemSecrets::default());
        secrets.set_fb_refresh_token(Some("r"));
        secrets.set_fb_uid(Some("u1"));
        let auth = FirebaseAuth::with(Arc::new(Down), secrets.clone(), false, None, Arc::new(|| 0), Arc::new(|_| Box::pin(async {})));
        assert!(!auth.id_token(false).await.unwrap_err().revoked);
        assert_eq!(secrets.fb_refresh_token().as_deref(), Some("r"));
        assert!(!auth.needs_relogin());
    }

    #[tokio::test]
    async fn sign_out_clears_firebase_only_and_clear_gist_clears_the_rest() {
        let r = rig(FakeRest::new(|_| (200, "".into())));
        for (set, v) in [("t", "token"), ("g", "gist"), ("e", "events")] {
            match set {
                "t" => r.secrets.set_token(Some(v)),
                "g" => r.secrets.set_gist_id(Some(v)),
                _ => r.secrets.set_events_gist_id(Some(v)),
            }
        }
        r.secrets.set_fb_uid(Some("u"));
        r.secrets.set_fb_refresh_token(Some("r"));
        r.secrets.set_fb_email(Some("e"));
        r.auth.sign_out();
        assert_eq!((r.secrets.fb_uid(), r.secrets.fb_refresh_token(), r.secrets.fb_email()), (None, None, None));
        assert_eq!(r.secrets.token().as_deref(), Some("token"));
        r.secrets.clear_gist();
        assert_eq!((r.secrets.token(), r.secrets.gist_id(), r.secrets.events_gist_id()), (None, None, None));
    }

    #[tokio::test]
    async fn disabled_never_reads_the_credential_store() {
        struct Boom;
        impl Secrets for Boom {
            fn token(&self) -> Option<String> { panic!("read") }
            fn set_token(&self, _: Option<&str>) { panic!("write") }
            fn gist_id(&self) -> Option<String> { panic!("read") }
            fn set_gist_id(&self, _: Option<&str>) { panic!("write") }
            fn events_gist_id(&self) -> Option<String> { panic!("read") }
            fn set_events_gist_id(&self, _: Option<&str>) { panic!("write") }
            fn fb_refresh_token(&self) -> Option<String> { panic!("read") }
            fn set_fb_refresh_token(&self, _: Option<&str>) { panic!("write") }
            fn fb_uid(&self) -> Option<String> { panic!("read") }
            fn set_fb_uid(&self, _: Option<&str>) { panic!("write") }
            fn fb_email(&self) -> Option<String> { panic!("read") }
            fn set_fb_email(&self, _: Option<&str>) { panic!("write") }
        }
        let auth = FirebaseAuth::with(FakeRest::new(|_| (200, "".into())), Arc::new(Boom), true, None, real_clock(), real_sleeper());
        assert!(!auth.signed_in() && !auth.needs_relogin() && auth.email().is_none());
        auth.sign_out();
        assert!(auth.id_token(false).await.is_err());
    }
}
