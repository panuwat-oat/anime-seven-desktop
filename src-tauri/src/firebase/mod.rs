//! Firebase RTDB sync (history + stats) behind a Google sign-in. Port of the Android `sync/firebase/*.kt`.
//! REST only (no SDK): `rest` is the HTTP surface (mocked in tests), `auth` the device-flow sign-in.
pub mod auth;
pub mod config;
pub mod events;
pub mod history;
pub mod migration;
pub mod qr;
pub mod rest;
pub mod slug;
pub mod sse;

use crate::gist::BoxFut;
use std::sync::Arc;
use std::time::Duration;

/// Shown for any transport failure (also what `HttpRest` returns).
pub const NO_NETWORK: &str = "เน็ตต่อ Firebase ไม่ได้";
/// The refresh token was revoked: only a new sign-in helps. SyncAlert and the settings row match on it.
pub const RELOGIN_MESSAGE: &str = "ต้องล็อกอินใหม่";

/// Error of every Firebase call: a message for the UI, `revoked` for a dead refresh token, `code` for a non-200 stream start.
#[derive(Debug, Clone, PartialEq)]
pub struct FbErr {
    pub msg: String,
    pub revoked: bool,
    pub code: Option<u16>,
}

impl FbErr {
    pub fn new(msg: impl Into<String>) -> Self {
        FbErr { msg: msg.into(), revoked: false, code: None }
    }
    pub fn revoked() -> Self {
        FbErr { msg: RELOGIN_MESSAGE.into(), revoked: true, code: None }
    }
    pub fn http(code: u16) -> Self {
        FbErr { msg: format!("Firebase {code}"), revoked: false, code: Some(code) }
    }
}

impl From<String> for FbErr {
    fn from(msg: String) -> Self {
        FbErr::new(msg)
    }
}

impl std::fmt::Display for FbErr {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.msg)
    }
}

/// Waits for a duration; replaced in tests so backoffs are recorded instead of slept.
pub type Sleeper = Arc<dyn Fn(Duration) -> BoxFut<'static, ()> + Send + Sync>;

pub fn real_sleeper() -> Sleeper {
    Arc::new(|d| Box::pin(tokio::time::sleep(d)))
}

pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

pub fn real_clock() -> Clock {
    Arc::new(crate::store::now_ms)
}

/// One RTDB call under `users/<uid>/`; an expired token (not a rules denial) is refreshed and the call repeated once.
pub async fn rtdb_call(rest: &dyn rest::Rest, auth: &auth::FirebaseAuth, method: &str, path: &str, body: Option<String>) -> Result<(u16, String), FbErr> {
    let uid = auth.uid().ok_or_else(|| FbErr::new("ยังไม่ได้ล็อกอิน"))?;
    let url = |token: &str| config::rtdb_url(&format!("users/{uid}/{path}"), token);
    let (code, text) = rest.send(method, &url(&auth.id_token(false).await?), body.clone(), rest::JSON).await?;
    if code == 401 && text.to_lowercase().contains("expired") {
        return Ok(rest.send(method, &url(&auth.id_token(true).await?), body, rest::JSON).await?);
    }
    Ok((code, text))
}
