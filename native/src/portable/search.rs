//! Shared search keys for the launcher and live command palette. Callers own
//! the index and its lifetime. No query or document data is cached here.
const LEADS: [char; 19] = [
    'ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ',
    'ㅌ', 'ㅍ', 'ㅎ',
];

// Mirror actions.ts plain(). Compose modern decomposed Hangul as well as
// accepting standalone leading jamo from Korean input methods.
pub(super) fn compact(lower: &str) -> String {
    let mut out = String::with_capacity(lower.len());
    let mut chars = lower.chars().peekable();
    while let Some(c) = chars.next() {
        if c.is_whitespace() || matches!(c, '.' | '_' | '·' | '/' | '…' | '(' | ')' | '-') {
            continue;
        }
        if ('\u{1100}'..='\u{1112}').contains(&c) {
            let lead = c as u32 - 0x1100;
            if let Some(v) = chars.next_if(|v| ('\u{1161}'..='\u{1175}').contains(v)) {
                let tail = chars
                    .next_if(|t| ('\u{11a8}'..='\u{11c2}').contains(t))
                    .map_or(0, |t| t as u32 - 0x11a7);
                let code = 0xac00 + (lead * 21 + v as u32 - 0x1161) * 28 + tail;
                out.push(char::from_u32(code).unwrap());
            } else {
                out.push(LEADS[lead as usize]);
            }
        } else {
            out.push(c);
        }
    }
    out
}

pub(crate) fn terms(text: &str) -> String {
    let mut keys = text.to_lowercase();
    let plain = compact(&keys);
    if plain != keys && !plain.is_empty() {
        keys.push(' ');
        keys.push_str(&plain);
    }
    if plain.chars().any(|c| ('가'..='힣').contains(&c)) {
        keys.push(' ');
        keys.extend(plain.chars().map(|c| match c {
            '가'..='힣' => LEADS[(c as usize - 0xac00) / 588],
            _ => c,
        }));
    }
    keys
}

pub(crate) fn query(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split_whitespace()
        .map(compact)
        .filter(|w| !w.is_empty())
        .collect()
}

pub(crate) fn matches(terms: &str, query: &[String]) -> bool {
    query.iter().all(|word| terms.contains(word))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initials_and_punctuation_keep_the_lowercase_index_and_meaningful_symbols() {
        let index = terms("빠른 마스크 · Quick_Mask… (Ctrl+Q)");
        assert!(index.starts_with("빠른 마스크 · quick_mask… (ctrl+q)"));
        for text in [
            "ㅃㄹㅁㅅㅋ",
            "ㅃㄹ ㅁㅅㅋ",
            "빠른/마스크",
            "Quick-Mask",
            "ㅁㅅㅋ CTRL+q",
            " (… ) ",
        ] {
            assert!(matches(&index, &query(text)), "{text}");
        }
        assert!(!matches(&index, &query("ㅃㄹ ctrl+x")));
        assert!(!matches(&index, &query("ctrlq")));
    }
    #[test]
    fn decomposed_hangul_and_modern_initials_find_composed_commands() {
        let decomposed = "사진 편집";
        assert!(matches(&terms(decomposed), &query("사진편집")));
        for s in [decomposed, "ᄉᄌᄑᄌ", "ㅅㅈㅍㅈ"] {
            assert!(matches(&terms("사진 편집"), &query(s)));
        }
    }
}
