//! text/event-stream parsing and the RTDB `put` / `patch` payload.
use serde_json::Value;

#[derive(Debug, Clone, PartialEq)]
pub struct SseEvent {
    pub event: String,
    pub data: String,
}

/// Feed lines (without the line break); an event ends at a blank line, `:` comments are skipped, multi-line data joins with \n.
pub struct SseParser {
    event: String,
    data: String,
    has: bool,
}

impl Default for SseParser {
    fn default() -> Self {
        SseParser { event: "message".into(), data: String::new(), has: false }
    }
}

impl SseParser {
    pub fn push_line(&mut self, line: &str) -> Option<SseEvent> {
        if line.is_empty() {
            let out = self.has.then(|| SseEvent { event: self.event.clone(), data: self.data.clone() });
            *self = SseParser::default();
            return out;
        }
        if line.starts_with(':') {
            return None;
        }
        let (name, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match name {
            "event" => {
                self.event = value.to_string();
                self.has = true;
            }
            "data" => {
                if !self.data.is_empty() {
                    self.data.push('\n');
                }
                self.data.push_str(value);
                self.has = true;
            }
            _ => {}
        }
        None
    }
}

/// Body of an RTDB `put`/`patch` event: `{"path":"/x","data":...}`. None = not that shape.
pub fn parse_rtdb(data: &str) -> Option<(String, Value)> {
    let v: Value = serde_json::from_str(data).ok()?;
    let o = v.as_object()?;
    let path = o.get("path").and_then(|p| p.as_str()).unwrap_or("/").to_string();
    Some((path, o.get("data").cloned().unwrap_or(Value::Null)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(lines: &[&str]) -> Vec<SseEvent> {
        let mut p = SseParser::default();
        lines.iter().filter_map(|l| p.push_line(l)).collect()
    }

    #[test]
    fn parses_all_event_kinds() {
        let ev = run(&[
            "event: put", r#"data: {"path":"/","data":{"s1":{"ep":1}}}"#, "",
            "event: keep-alive", "data: null", "",
            "event: patch", r#"data: {"path":"/","data":{"s1":{"ep":2},"s2":{"ep":5}}}"#, "",
            "event: cancel", "data: null", "",
            "event: auth_revoked", r#"data: "credential is no longer valid""#, "",
        ]);
        let names: Vec<&str> = ev.iter().map(|e| e.event.as_str()).collect();
        assert_eq!(names, ["put", "keep-alive", "patch", "cancel", "auth_revoked"]);
        let (path, data) = parse_rtdb(&ev[0].data).unwrap();
        assert_eq!(path, "/");
        assert!(data.get("s1").is_some());
        assert_eq!(parse_rtdb(&ev[2].data).unwrap().1.as_object().unwrap().len(), 2);
        assert_eq!(parse_rtdb(r#"{"path":"/s1","data":null}"#), Some(("/s1".to_string(), Value::Null)));
        assert_eq!(parse_rtdb("not json"), None);
    }

    #[test]
    fn multi_line_data_comments_and_blank_without_content() {
        let ev = run(&[": hello", "", "event: put", "data: a", "data: b", ": mid comment", "", "", "data: solo", ""]);
        assert_eq!(ev, vec![
            SseEvent { event: "put".into(), data: "a\nb".into() },
            SseEvent { event: "message".into(), data: "solo".into() },
        ]);
    }
}
