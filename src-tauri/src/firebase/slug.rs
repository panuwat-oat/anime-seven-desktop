//! RTDB keys forbid `. $ # [ ] /`; percent-encode those (and `%` itself) so keys round-trip. Same as SlugKey.kt.
const SPECIAL: &str = ".$#[]/%";

pub fn encode(slug: &str) -> String {
    let mut out = String::with_capacity(slug.len());
    for c in slug.chars() {
        if SPECIAL.contains(c) {
            out.push_str(&format!("%{:02X}", c as u32));
        } else {
            out.push(c);
        }
    }
    out
}

pub fn decode(key: &str) -> String {
    let b = key.as_bytes();
    let mut out = String::with_capacity(key.len());
    let mut i = 0;
    while i < key.len() {
        // `get` keeps a multi-byte char after a `%` from being cut in the middle
        let code = if b[i] == b'%' { key.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()) } else { None };
        if let Some(c) = code {
            out.push(c as char);
            i += 3;
        } else {
            let ch = key[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_specials() {
        assert_eq!(encode("a.b/c%"), "a%2Eb%2Fc%25");
        assert_eq!(decode("a%2Eb%2Fc%25"), "a.b/c%");
        for s in ["plain-slug", "a$b#c[d]e", "ไทย.ชื่อ/ตอน", "100%", "%2E", ""] {
            assert_eq!(decode(&encode(s)), s);
        }
        assert_eq!(decode("%zz%"), "%zz%");
    }
}
