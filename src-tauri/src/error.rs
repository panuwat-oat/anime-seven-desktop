use serde::Serialize;
use std::fmt;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
pub enum Kind {
    NotFound,
    Blocked,
    Network,
    Parse,
}

/// Crosses IPC as `{kind, message}`; the TS shim rethrows it as an Error with `.kind`.
#[derive(Debug, Clone, Serialize)]
pub struct A7Error {
    pub kind: Kind,
    pub message: String,
}

pub type Res<T> = Result<T, A7Error>;

impl A7Error {
    pub fn new(kind: Kind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }
    pub fn parse(m: impl Into<String>) -> Self {
        Self::new(Kind::Parse, m)
    }
    pub fn network(m: impl Into<String>) -> Self {
        Self::new(Kind::Network, m)
    }
}

impl fmt::Display for A7Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}: {}", self.kind, self.message)
    }
}
impl std::error::Error for A7Error {}

impl From<reqwest::Error> for A7Error {
    fn from(e: reqwest::Error) -> Self {
        A7Error::network(e.to_string())
    }
}
