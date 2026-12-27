"""Compose Hangul during DeckCraft fallback and shaping without changing PPTX or caret indices."""
from pathlib import Path
import sys

root = Path(sys.argv[1])
def edit(file, before, after):
    path = root / file
    src = path.read_text()
    if src.count(before) != 1:
        raise ValueError(f"Check the pinned source for {file} before applying {before[:64]}")
    path.write_text(src.replace(before, after))

# Share Word's iterator. Original byte offsets drive glyph selection and the
# PDF text layer, even if a single syllable spans multiple differently styled runs.
fonts = 'crates/fonts/src/'
helper = Path(__file__).with_name('word-hangul.rs').read_text()
edit(fonts+'lib.rs', 'mod fallback;', '#[allow(dead_code)]\nmod officer_korean {\n'+helper+'\n}\nmod fallback;')
edit(fonts+'fallback.rs', '        if is_emoji_cluster(cluster) {', '''        let display;
        let cluster = if cluster.iter().copied().any(crate::officer_korean::officer_jamo) {
            let raw: String = cluster.iter().collect();
            display = crate::officer_korean::officer_hangul_chars(&raw).map(|(_,c)| c).collect::<Vec<_>>();
            display.as_slice()
        } else { cluster };
        if is_emoji_cluster(cluster) {''')
# Do not bisect the components at the shaper's 1024-byte chunk limit.
for part in ('window','text','piece'):
    edit(fonts+'shape.rs', 'for (i, c) in '+part+'.char_indices() {',
         'for (i, c) in crate::officer_korean::officer_hangul_chars('+part+') {')
# Different language, capitalization or kerning in the middle of a syllable
# must not split the item. Keep the original cells for selections and undo.
edit('crates/text/src/shape.rs', 'while b < n && key(b) == key(a) {', r'''while b < n && (key(b) == key(a) || (
            !boundary.get(b).copied().unwrap_or(true) &&
            chars.get(b).is_some_and(|c| matches!(c, '\u{1161}'..='\u{1175}' | '\u{11a8}'..='\u{11c2}'))
        )) {''')
