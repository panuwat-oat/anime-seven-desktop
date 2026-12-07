//! Pure model + merge logic, port of sync/History.kt (itself a port of anime-seven.user.js).
//! Records are raw JSON objects so fields we do not know about survive a round trip.
//! All mutations return new maps; inputs are never mutated.
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, HashMap};
use std::sync::RwLock;

/// slug -> record (a JSON object). Key order is preserved (serde_json `preserve_order`).
pub type History = Map<String, Value>;

#[derive(Debug, Clone, PartialEq)]
pub struct ResumeTarget {
    pub ep: i64,
    pub url: Option<String>,
    pub pos: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SkipTimes {
    pub intro_end: f64,
    pub outro_skip: f64,
}

/// Built-in per-series defaults: slug -> (introEnd, outroSkip).
pub const SERIES_SKIP: &[(&str, (i64, i64))] = &[("swallowed-star", (140, 180))];

/// Extra built-in defaults (YouTube + 4hd catalogs), consulted after SERIES_SKIP; each catalog adds its own slugs.
static EXTRA_SKIP: RwLock<Option<HashMap<String, (i64, i64)>>> = RwLock::new(None);
pub fn set_extra_skip(m: HashMap<String, (i64, i64)>) {
    EXTRA_SKIP.write().unwrap().get_or_insert_with(HashMap::new).extend(m);
}
fn default_skip(slug: &str) -> Option<(i64, i64)> {
    SERIES_SKIP
        .iter()
        .find(|(s, _)| *s == slug)
        .map(|(_, v)| *v)
        .or_else(|| EXTRA_SKIP.read().unwrap().as_ref().and_then(|m| m.get(slug).copied()))
}

/// JSON number that prints as an integer when whole (JS JSON.stringify(660) -> 660, not 660.0).
pub fn num(d: f64) -> Value {
    if d.is_finite() && d == d.floor() && d.abs() < 9.0e15 {
        Value::from(d as i64)
    } else {
        serde_json::Number::from_f64(d).map(Value::Number).unwrap_or(Value::Null)
    }
}

/// Re-print any whole floats of a patch as integers.
pub fn normalize_numbers(v: &Value) -> Value {
    match v {
        Value::Number(n) if n.is_f64() => num(n.as_f64().unwrap()),
        Value::Array(a) => Value::Array(a.iter().map(normalize_numbers).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, x)| (k.clone(), normalize_numbers(x))).collect()),
        x => x.clone(),
    }
}

fn as_f64(v: Option<&Value>) -> Option<f64> {
    v.and_then(|x| x.as_f64())
}
fn as_bool(v: Option<&Value>) -> bool {
    v.and_then(|x| x.as_bool()).unwrap_or(false)
}
fn as_str(v: Option<&Value>) -> Option<&str> {
    v.and_then(|x| x.as_str())
}

pub fn rec(v: &Value) -> Option<&Map<String, Value>> {
    v.as_object()
}
pub fn is_deleted(r: &Map<String, Value>) -> bool {
    as_bool(r.get("deleted"))
}
pub fn updated_of(r: &Map<String, Value>) -> i64 {
    as_f64(r.get("updated")).map(|x| x as i64).unwrap_or(0)
}
pub fn watched_of(r: &Map<String, Value>) -> Vec<i64> {
    r.get("watched")
        .and_then(|w| w.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_f64()).map(|x| x as i64).collect())
        .unwrap_or_default()
}
fn skip_of(r: &Map<String, Value>) -> Option<&Map<String, Value>> {
    r.get("skip").and_then(|s| s.as_object())
}
fn skip_t(r: &Map<String, Value>) -> f64 {
    skip_of(r).and_then(|s| as_f64(s.get("t"))).unwrap_or(0.0)
}

pub fn parse_history(text: &str) -> Result<History, serde_json::Error> {
    let root: Value = serde_json::from_str(text)?;
    let mut out = History::new();
    if let Value::Object(o) = root {
        for (k, v) in o {
            if v.is_object() {
                out.insert(k, v);
            }
        }
    }
    Ok(out)
}

pub fn history_to_string(h: &History) -> String {
    serde_json::to_string(h).unwrap_or_else(|_| "{}".into())
}

/// Port of mergeHist: per slug the newer `updated` wins; if either side is deleted the winner is taken
/// as-is, otherwise winner + `watched` = sorted union. `skip` is the one with the larger skip.t (ties -> a's),
/// attached even to a tombstone. Inputs are never mutated.
pub fn merge_hist(a: &History, b: &History) -> History {
    let mut out = History::new();
    let mut slugs: Vec<&String> = a.keys().collect();
    for k in b.keys() {
        if !a.contains_key(k) {
            slugs.push(k);
        }
    }
    for slug in slugs {
        let (x, y) = (a.get(slug).and_then(rec), b.get(slug).and_then(rec));
        let (x, y) = match (x, y) {
            (Some(x), Some(y)) => (x, y),
            (Some(x), None) => {
                out.insert(slug.clone(), Value::Object(x.clone()));
                continue;
            }
            (None, Some(y)) => {
                out.insert(slug.clone(), Value::Object(y.clone()));
                continue;
            }
            (None, None) => continue,
        };
        let (win, lose) = if updated_of(y) > updated_of(x) { (y, x) } else { (x, y) };
        let mut res = win.clone();
        if !(is_deleted(win) || is_deleted(lose)) {
            let union: BTreeSet<i64> = watched_of(win).into_iter().chain(watched_of(lose)).collect();
            res.insert("watched".into(), Value::Array(union.into_iter().map(Value::from).collect()));
        }
        let sk = if skip_t(x) >= skip_t(y) { skip_of(x).or_else(|| skip_of(y)) } else { skip_of(y) };
        if let Some(sk) = sk {
            res.insert("skip".into(), Value::Object(sk.clone()));
        }
        out.insert(slug.clone(), Value::Object(res));
    }
    out
}

/// True when `local` holds something `remote` lacks (missing series, newer record, newer skip, extra watched
/// episode), i.e. a push is still owed. Ties never count, so two devices cannot push back and forth forever.
pub fn is_ahead(local: &History, remote: &History) -> bool {
    local.iter().any(|(slug, v)| {
        let Some(l) = rec(v) else { return false };
        let Some(r) = remote.get(slug).and_then(rec) else { return true };
        if updated_of(l) > updated_of(r) || skip_t(l) > skip_t(r) {
            return true;
        }
        if is_deleted(l) || is_deleted(r) {
            return false;
        }
        let theirs = watched_of(r);
        watched_of(l).iter().any(|e| !theirs.contains(e))
    })
}

pub fn resume_target(r: &Map<String, Value>) -> ResumeTarget {
    let ep = as_f64(r.get("ep")).map(|x| x as i64).unwrap_or(0);
    let url = as_str(r.get("url")).map(|s| s.to_string());
    let next = as_str(r.get("nextUrl")).map(|s| s.to_string());
    let done = as_bool(r.get("done"));
    if done && next.is_some() {
        ResumeTarget { ep: ep + 1, url: next, pos: 0.0 }
    } else {
        ResumeTarget { ep, url, pos: if done { 0.0 } else { as_f64(r.get("pos")).unwrap_or(0.0) } }
    }
}

/// Defaults overlaid by built-in SERIES_SKIP overlaid by the record's own skip (all keys kept).
fn skip_object(slug: &str, r: Option<&Map<String, Value>>) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("introEnd".into(), num(0.0));
    m.insert("outroSkip".into(), num(0.0));
    if let Some((i, o)) = default_skip(slug) {
        m.insert("introEnd".into(), Value::from(i));
        m.insert("outroSkip".into(), Value::from(o));
    }
    if let Some(s) = r.and_then(skip_of) {
        for (k, v) in s {
            m.insert(k.clone(), v.clone());
        }
    }
    m
}

/// Port of skipFor. `r` may be a tombstone (its skip still counts).
pub fn skip_for(slug: &str, r: Option<&Map<String, Value>>) -> SkipTimes {
    let o = skip_object(slug, r);
    SkipTimes { intro_end: as_f64(o.get("introEnd")).unwrap_or(0.0), outro_skip: as_f64(o.get("outroSkip")).unwrap_or(0.0) }
}

// ---- pure mutations (the store applies these under its lock) ----

/// updateHist: start from a live record, or a fresh {watched: []} (+ surviving skip of a tombstone).
pub fn update_record(h: &History, slug: &str, patch: &Map<String, Value>, now: i64) -> History {
    let old = h.get(slug).and_then(rec);
    let mut base: Map<String, Value> = match old {
        Some(o) if !is_deleted(o) => o.clone(),
        _ => {
            let mut b = Map::new();
            b.insert("watched".into(), Value::Array(vec![]));
            if let Some(s) = old.and_then(skip_of) {
                b.insert("skip".into(), Value::Object(s.clone()));
            }
            b
        }
    };
    for (k, v) in patch {
        base.insert(k.clone(), v.clone());
    }
    // A save that changes nothing must not get a fresh `updated`, or it would win the merge over newer progress elsewhere.
    if let Some(o) = old.filter(|o| !is_deleted(o)) {
        let strip = |m: &Map<String, Value>| {
            let mut m = m.clone();
            m.remove("updated");
            m
        };
        if strip(o) == strip(&base) {
            return h.clone();
        }
    }
    base.insert("updated".into(), Value::from(now));
    let mut out = h.clone();
    out.insert(slug.to_string(), Value::Object(base));
    out
}

/// markWatched: no-op for unknown/deleted slugs; does NOT bump `updated` (same as userscript).
pub fn mark_watched_in(h: &History, slug: &str, ep: i64) -> History {
    let Some(cur) = h.get(slug).and_then(rec) else { return h.clone() };
    if is_deleted(cur) {
        return h.clone();
    }
    let mut w = watched_of(cur);
    if w.contains(&ep) {
        return h.clone();
    }
    w.push(ep);
    let mut c = cur.clone();
    c.insert("watched".into(), Value::Array(w.into_iter().map(Value::from).collect()));
    let mut out = h.clone();
    out.insert(slug.to_string(), Value::Object(c));
    out
}

/// setSkip: skip = skipFor + patch + t=now; creates {watched:[],updated:now} when absent; keeps tombstones.
pub fn set_skip_in(h: &History, slug: &str, intro_end: Option<f64>, outro_skip: Option<f64>, now: i64) -> History {
    let cur = h.get(slug).and_then(rec);
    let mut m = skip_object(slug, cur);
    if let Some(i) = intro_end {
        m.insert("introEnd".into(), num(i));
    }
    if let Some(o) = outro_skip {
        m.insert("outroSkip".into(), num(o));
    }
    m.insert("t".into(), Value::from(now));
    let mut base = match cur {
        Some(c) => c.clone(),
        None => json!({"watched": [], "updated": now}).as_object().unwrap().clone(),
    };
    base.insert("skip".into(), Value::Object(m));
    let mut out = h.clone();
    out.insert(slug.to_string(), Value::Object(base));
    out
}

/// delete: tombstone {deleted:true, updated}, keeping skip.
pub fn delete_in(h: &History, slug: &str, now: i64) -> History {
    let mut m = Map::new();
    m.insert("deleted".into(), Value::Bool(true));
    m.insert("updated".into(), Value::from(now));
    if let Some(s) = h.get(slug).and_then(rec).and_then(skip_of) {
        m.insert("skip".into(), Value::Object(s.clone()));
    }
    let mut out = h.clone();
    out.insert(slug.to_string(), Value::Object(m));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(s: &str) -> History {
        parse_history(s).unwrap()
    }
    fn j(s: &str) -> Value {
        serde_json::from_str(s).unwrap()
    }

    #[test]
    fn finished_flag_is_kept_bumps_updated_and_can_be_cleared() {
        let base = h(r#"{"a":{"ep":3,"watched":[1,2,3],"updated":10,"title":"A"}}"#);
        let fin = update_record(&base, "a", j(r#"{"finished":true}"#).as_object().unwrap(), 20);
        let r = fin.get("a").unwrap();
        assert_eq!(r["finished"], Value::Bool(true));
        assert_eq!(r["updated"], Value::from(20));
        assert_eq!(r["title"], "A");
        // the newer record wins a merge, so the flag syncs
        assert_eq!(merge_hist(&base, &fin).get("a").unwrap()["finished"], Value::Bool(true));
        let cleared = update_record(&fin, "a", j(r#"{"ep":4,"finished":false}"#).as_object().unwrap(), 30);
        assert_eq!(cleared.get("a").unwrap()["finished"], Value::Bool(false));
        assert_eq!(merge_hist(&fin, &cleared).get("a").unwrap()["finished"], Value::Bool(false));
    }

    #[test]
    fn unchanged_update_keeps_updated() {
        let base = h(r#"{"a":{"ep":3,"pos":10,"watched":[1],"updated":10}}"#);
        let p = j(r#"{"ep":3,"pos":10}"#);
        let same = update_record(&base, "a", p.as_object().unwrap(), 20);
        assert_eq!(same, base);
        let moved = update_record(&base, "a", j(r#"{"pos":11}"#).as_object().unwrap(), 30);
        assert_eq!(moved["a"]["updated"], Value::from(30));
    }

    // ---- merge.test.js cases ----

    #[test]
    fn newer_wins_watched_unioned() {
        let m = merge_hist(
            &h(r#"{"s":{"ep":5,"updated":1,"watched":[1,2]}}"#),
            &h(r#"{"s":{"ep":7,"updated":2,"watched":[3]}}"#),
        );
        assert_eq!(m["s"], j(r#"{"ep":7,"updated":2,"watched":[1,2,3]}"#));
    }

    #[test]
    fn slug_on_one_side_kept() {
        let m = merge_hist(&h(r#"{"a":{"updated":1,"watched":[]}}"#), &h(r#"{"b":{"updated":1,"watched":[]}}"#));
        let mut k: Vec<_> = m.keys().cloned().collect();
        k.sort();
        assert_eq!(k, vec!["a", "b"]);
    }

    #[test]
    fn newer_tombstone_wins_over_old_record() {
        let m = merge_hist(&h(r#"{"s":{"ep":5,"updated":1,"watched":[1]}}"#), &h(r#"{"s":{"deleted":true,"updated":2}}"#));
        assert_eq!(m["s"], j(r#"{"deleted":true,"updated":2}"#));
    }

    #[test]
    fn rewatched_after_delete_newer_record_wins() {
        let m = merge_hist(&h(r#"{"s":{"deleted":true,"updated":2}}"#), &h(r#"{"s":{"ep":1,"updated":3,"watched":[1]}}"#));
        assert_eq!(m["s"], j(r#"{"ep":1,"updated":3,"watched":[1]}"#));
    }

    #[test]
    fn inputs_not_mutated() {
        let a = h(r#"{"s":{"updated":2,"watched":[1]}}"#);
        let b = h(r#"{"s":{"updated":1,"watched":[9]}}"#);
        let a_copy = a.clone();
        merge_hist(&a, &b);
        assert_eq!(a, a_copy);
        assert_eq!(watched_of(rec(&a["s"]).unwrap()), vec![1]);
    }

    #[test]
    fn newer_skip_wins_regardless_of_winner() {
        let m = merge_hist(
            &h(r#"{"s":{"ep":5,"updated":9,"watched":[],"skip":{"introEnd":10,"t":1}}}"#),
            &h(r#"{"s":{"ep":6,"updated":1,"watched":[],"skip":{"introEnd":90,"t":5}}}"#),
        );
        assert_eq!(m["s"]["ep"], json!(5));
        assert_eq!(m["s"]["skip"]["introEnd"], json!(90));
    }

    #[test]
    fn skip_survives_tombstone() {
        let m = merge_hist(
            &h(r#"{"s":{"ep":5,"updated":1,"watched":[],"skip":{"introEnd":90,"t":1}}}"#),
            &h(r#"{"s":{"deleted":true,"updated":2}}"#),
        );
        assert_eq!(m["s"], j(r#"{"deleted":true,"updated":2,"skip":{"introEnd":90,"t":1}}"#));
    }

    #[test]
    fn skip_tie_keeps_a_and_omitted_when_none() {
        let m = merge_hist(
            &h(r#"{"s":{"updated":1,"watched":[],"skip":{"introEnd":1,"t":3}},"n":{"updated":1,"watched":[]}}"#),
            &h(r#"{"s":{"updated":2,"watched":[],"skip":{"introEnd":2,"t":3}},"n":{"updated":2,"watched":[]}}"#),
        );
        assert_eq!(m["s"]["skip"]["introEnd"], json!(1));
        assert!(m["n"].get("skip").is_none());
    }

    // ---- Android History tests ----

    const FIXTURE: &str = r#"{"sample-show":{"watched":[1,2,4,5,6],"title":"Sample Show","seriesUrl":"https://www.anime-seven.com/1/","ep":7,"url":"https://www.anime-seven.com/play/1/sample-show-7.html","pos":300,"dur":1258,"done":false,"nextUrl":"https://www.anime-seven.com/play/2/sample-show-8.html","updated":1795981276711}}"#;

    #[test]
    fn fixture_round_trip_keeps_all_fields_and_whole_numbers_print_without_point_zero() {
        let parsed = h(FIXTURE);
        assert_eq!(history_to_string(&parsed), FIXTURE, "byte-compatible round trip (field order kept)");
        let r = rec(&parsed["sample-show"]).unwrap();
        assert_eq!(r["ep"], json!(7));
        assert_eq!(r["pos"].as_f64(), Some(300.0));
        assert_eq!(watched_of(r), vec![1, 2, 4, 5, 6]);
        assert_eq!(merge_hist(&parsed, &parsed), parsed);
    }

    #[test]
    fn number_formatting() {
        assert_eq!(num(660.0).to_string(), "660");
        assert_eq!(num(12.5).to_string(), "12.5");
        assert_eq!(num(0.0).to_string(), "0");
        let n = normalize_numbers(&json!({"pos": 660.0, "dur": 1258.25, "ep": 3}));
        assert_eq!(n.to_string(), r#"{"pos":660,"dur":1258.25,"ep":3}"#);
    }

    #[test]
    fn unknown_fields_survive_merge_and_update() {
        let a = h(r#"{"s":{"ep":1,"updated":2,"watched":[1],"future":{"x":[1,2]}}}"#);
        let m = merge_hist(&a, &h(r#"{"s":{"ep":1,"updated":1,"watched":[2]}}"#));
        assert_eq!(m["s"]["future"], j(r#"{"x":[1,2]}"#));
        let mut patch = Map::new();
        patch.insert("pos".into(), num(12.5));
        let u = update_record(&m, "s", &patch, 99);
        assert_eq!(u["s"]["future"], j(r#"{"x":[1,2]}"#));
        assert_eq!(updated_of(rec(&u["s"]).unwrap()), 99);
    }

    #[test]
    fn resume_target_cases() {
        let r = |s: &str| j(s).as_object().unwrap().clone();
        assert_eq!(
            resume_target(&r(r#"{"ep":5,"url":"u5","pos":100,"done":true,"nextUrl":"u6"}"#)),
            ResumeTarget { ep: 6, url: Some("u6".into()), pos: 0.0 }
        );
        assert_eq!(
            resume_target(&r(r#"{"ep":5,"url":"u5","pos":100,"done":true}"#)),
            ResumeTarget { ep: 5, url: Some("u5".into()), pos: 0.0 }
        );
        assert_eq!(
            resume_target(&r(r#"{"ep":5,"url":"u5","pos":100.5,"done":false,"nextUrl":"u6"}"#)),
            ResumeTarget { ep: 5, url: Some("u5".into()), pos: 100.5 }
        );
    }

    #[test]
    fn series_skip_defaults() {
        assert_eq!(SERIES_SKIP, &[("swallowed-star", (140, 180))]);
        let none = SkipTimes { intro_end: 0.0, outro_skip: 0.0 };
        assert_eq!(skip_for("unknown", None), none);
        assert_eq!(skip_for("swallowed-star", None), SkipTimes { intro_end: 140.0, outro_skip: 180.0 });
        let r = j(r#"{"updated":1,"watched":[],"skip":{"introEnd":95,"t":1}}"#);
        let r = r.as_object().unwrap();
        assert_eq!(skip_for("swallowed-star", Some(r)), SkipTimes { intro_end: 95.0, outro_skip: 180.0 });
        assert_eq!(skip_for("other", Some(r)), SkipTimes { intro_end: 95.0, outro_skip: 0.0 });
        let tomb = j(r#"{"deleted":true,"updated":1,"skip":{"outroSkip":30,"t":1}}"#);
        assert_eq!(skip_for("swallowed-star", tomb.as_object()), SkipTimes { intro_end: 140.0, outro_skip: 30.0 });
    }

    #[test]
    fn mutations_match_userscript() {
        let mut p = Map::new();
        p.insert("ep".into(), json!(3));
        p.insert("pos".into(), num(10.0));
        let mut hh = update_record(&History::new(), "s", &p, 5);
        assert_eq!(hh["s"], j(r#"{"watched":[],"ep":3,"pos":10,"updated":5}"#));
        assert_eq!(hh["s"].to_string(), r#"{"watched":[],"ep":3,"pos":10,"updated":5}"#);
        hh = mark_watched_in(&hh, "s", 2);
        hh = mark_watched_in(&hh, "s", 2);
        assert_eq!(watched_of(rec(&hh["s"]).unwrap()), vec![2]);
        assert_eq!(updated_of(rec(&hh["s"]).unwrap()), 5, "markWatched does not bump updated");
        assert!(mark_watched_in(&History::new(), "x", 1).is_empty());

        hh = set_skip_in(&hh, "s", Some(50.0), None, 7);
        assert_eq!(hh["s"]["skip"], j(r#"{"introEnd":50,"outroSkip":0,"t":7}"#));
        hh = delete_in(&hh, "s", 8);
        assert_eq!(hh["s"], j(r#"{"deleted":true,"updated":8,"skip":{"introEnd":50,"outroSkip":0,"t":7}}"#));
        // markWatched on a tombstone is a no-op
        assert_eq!(mark_watched_in(&hh, "s", 1), hh);
        // update after tombstone: fresh record, skip kept, old watched not resurrected
        let mut p = Map::new();
        p.insert("ep".into(), json!(1));
        hh = update_record(&hh, "s", &p, 9);
        assert!(watched_of(rec(&hh["s"]).unwrap()).is_empty());
        assert!(!is_deleted(rec(&hh["s"]).unwrap()));
        assert_eq!(hh["s"]["skip"]["introEnd"], json!(50));
        // setSkip on a missing slug creates {watched:[],updated}
        let c = set_skip_in(&History::new(), "n", None, Some(20.0), 3);
        assert_eq!(c["n"]["watched"], json!([]));
        assert_eq!(updated_of(rec(&c["n"]).unwrap()), 3);
        assert!(c["n"].get("deleted").is_none());
        assert!(c["n"]["skip"].get("t").is_some());
    }

    #[test]
    fn set_skip_none_leaves_value_unchanged() {
        let mut hh = set_skip_in(&History::new(), "s", Some(40.0), Some(90.0), 1);
        hh = set_skip_in(&hh, "s", None, Some(120.0), 2);
        assert_eq!(hh["s"]["skip"]["introEnd"], json!(40));
        assert_eq!(hh["s"]["skip"]["outroSkip"], json!(120));
        hh = set_skip_in(&hh, "s", Some(55.0), None, 3);
        assert_eq!(hh["s"]["skip"]["introEnd"], json!(55));
        assert_eq!(hh["s"]["skip"]["outroSkip"], json!(120));
        assert_eq!(hh["s"]["skip"]["t"], json!(3));
    }
}
