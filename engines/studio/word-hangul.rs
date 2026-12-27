// The bundled Korean font covers syllables but not every individual Jamo.
// Use the same display units for face selection and shaping, preserving the
// backing UTF-8 and returning the first original byte of each display unit.
pub(super) fn officer_hangul_chars(text: &str) -> impl Iterator<Item = (usize, char)> + '_ {
    let mut src = text.char_indices().peekable();
    std::iter::from_fn(move || {
        let (index, first) = src.next()?;
        let mut cp = first as u32;
        if (0x1100..=0x1112).contains(&cp) {
            if let Some(&(_, vowel @ '\u{1161}'..='\u{1175}')) = src.peek() {
                cp = 0xac00 + ((cp - 0x1100) * 21 + vowel as u32 - 0x1161) * 28;
                src.next();
            }
        }
        if (0xac00..=0xd7a3).contains(&cp) && (cp - 0xac00) % 28 == 0 {
            if let Some(&(_, tail @ '\u{11a8}'..='\u{11c2}')) = src.peek() {
                cp += tail as u32 - 0x11a7;
                src.next();
            }
        }
        Some((index, char::from_u32(cp).unwrap_or(first)))
    })
}

pub(super) fn officer_jamo(c: char) -> bool {
    matches!(c, '\u{1161}'..='\u{1175}' | '\u{11a8}'..='\u{11c2}')
}

// A style boundary can be in the middle of a decomposed syllable. Draw the
// whole syllable in the first run without writing back a different style.
pub(super) fn officer_hangul_end(text: &str, end: usize) -> usize {
    let Some(right) = text.get(end..) else { return end };
    if !right.chars().next().is_some_and(officer_jamo) { return end }
    let Some(left) = text.get(..end) else { return end };
    let mut prior = left.char_indices().rev();
    let Some((at, c)) = prior.next() else { return end };
    let from = if matches!(c, '\u{1161}'..='\u{1175}') {
        prior.next().map_or(at, |(i, _)| i)
    } else { at };
    let Some(tail) = text.get(from..) else { return end };
    officer_hangul_chars(tail).nth(1).map_or(text.len(), |(i, _)| end.max(from + i))
}

#[cfg(test)]
mod officer_hangul_tests {
    use super::*;
    #[test]
    fn modern_syllables_keep_original_offsets() {
        let mixed = "닭값!닭 📝ᄀ";
        let units: Vec<_> = officer_hangul_chars(mixed).collect();
        assert_eq!(units.iter().map(|(_, c)| *c).collect::<String>(), "닭값!닭 📝ᄀ");
        assert_eq!(units.iter().map(|(n, _)| *n).collect::<Vec<_>>(), [0, 9, 18, 19, 25, 26, 30]);
        for (at, expected) in [(0,0),(3,9),(6,9),(9,9),(12,18),(15,18),(19,19),(22,25),(25,25)] {
            assert_eq!(officer_hangul_end(mixed,at),expected);
        }
    }
    #[test]
    fn leaves_noncomposable_input_alone() {
        for text in ["Aᅡᆰ", "닭ᆰ", "ㄷㅏㄹㄱ", "ᄀ ᅡ", "ㅎ😄", "e\u{301}", "ᅀᆞᆯ"] {
            assert_eq!(officer_hangul_chars(text).collect::<Vec<_>>(),text.char_indices().collect::<Vec<_>>());
            for (n, _) in text.char_indices() { assert_eq!(officer_hangul_end(text,n),n); }
        }
    }
    #[test]
    fn every_modern_syllable_and_split() {
        for i in 0..11172 {
            let mut jamo = String::from(char::from_u32(0x1100 + i/588).unwrap());
            jamo.push(char::from_u32(0x1161 + (i/28)%21).unwrap());
            if i%28 != 0 { jamo.push(char::from_u32(0x11a7 + i%28).unwrap()); }
            assert_eq!(officer_hangul_chars(&jamo).collect::<Vec<_>>(),[(0,char::from_u32(0xac00+i).unwrap())]);
            for (n,_) in jamo.char_indices().skip(1) { assert_eq!(officer_hangul_end(&jamo,n),jamo.len()); }
        }
    }
}
