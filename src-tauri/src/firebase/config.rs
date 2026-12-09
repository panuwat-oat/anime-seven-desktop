//! Public Firebase values (also in the Android app's firebase/config.json) and every URL, so a debug build can
//! point at the local Emulator Suite. The TV client secret is compiled in from the environment and never printed.
pub const PROJECT_ID: &str = "anime-seven-sync";
pub const API_KEY: &str = "AIzaSyAqKEnwqSgIFQ9z9WrpgZqjSfOfd4wUisk";
pub const DATABASE_URL: &str = "https://anime-seven-sync-default-rtdb.asia-southeast1.firebasedatabase.app";
pub const TV_CLIENT_ID: &str = "505868365980-kg1f129ireeuajmocitpbnd3qka6mrl7.apps.googleusercontent.com";
pub const EMULATOR_NS: &str = "anime-seven-sync-default-rtdb";
pub const EMULATOR_ENV: &str = "A7_FIREBASE_EMULATOR";

/// Set when the app was built with GOOGLE_TV_CLIENT_SECRET; None = the code sign-in is unavailable.
pub fn tv_secret() -> Option<&'static str> {
    option_env!("GOOGLE_TV_CLIENT_SECRET").filter(|s| !s.is_empty())
}

/// Emulator host (debug builds only, from the environment at run time).
pub fn emulator() -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var(EMULATOR_ENV).ok().filter(|s| !s.is_empty())
}

pub fn rtdb_url_with(emu: Option<&str>, path: &str, token: &str) -> String {
    match emu {
        None => format!("{}/{path}.json?auth={token}", DATABASE_URL.trim_end_matches('/')),
        Some(h) => format!("http://{h}:9000/{path}.json?ns={EMULATOR_NS}&auth={token}"),
    }
}

pub fn identity_url_with(emu: Option<&str>, action: &str) -> String {
    match emu {
        None => format!("https://identitytoolkit.googleapis.com/v1/{action}?key={API_KEY}"),
        Some(h) => format!("http://{h}:9099/identitytoolkit.googleapis.com/v1/{action}?key={API_KEY}"),
    }
}

pub fn secure_token_url_with(emu: Option<&str>) -> String {
    match emu {
        None => format!("https://securetoken.googleapis.com/v1/token?key={API_KEY}"),
        Some(h) => format!("http://{h}:9099/securetoken.googleapis.com/v1/token?key={API_KEY}"),
    }
}

pub fn rtdb_url(path: &str, token: &str) -> String {
    rtdb_url_with(emulator().as_deref(), path, token)
}
pub fn identity_url(action: &str) -> String {
    identity_url_with(emulator().as_deref(), action)
}
pub fn secure_token_url() -> String {
    secure_token_url_with(emulator().as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_firebase_urls() {
        assert_eq!(rtdb_url_with(None, "users/u/history", "T"), format!("{DATABASE_URL}/users/u/history.json?auth=T"));
        assert_eq!(identity_url_with(None, "accounts:signInWithIdp"), format!("https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key={API_KEY}"));
        assert_eq!(secure_token_url_with(None), format!("https://securetoken.googleapis.com/v1/token?key={API_KEY}"));
    }

    #[test]
    fn emulator_urls() {
        assert_eq!(rtdb_url_with(Some("127.0.0.1"), "users/u/events", "T"), "http://127.0.0.1:9000/users/u/events.json?ns=anime-seven-sync-default-rtdb&auth=T");
        assert_eq!(identity_url_with(Some("h"), "accounts:signInWithIdp"), format!("http://h:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key={API_KEY}"));
        assert_eq!(secure_token_url_with(Some("h")), format!("http://h:9099/securetoken.googleapis.com/v1/token?key={API_KEY}"));
    }
}
