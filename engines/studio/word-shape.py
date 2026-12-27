"""Compose modern Hangul only while measuring and drawing Word runs."""
from pathlib import Path
import sys

root = Path(sys.argv[1])
def edit(file, before, after):
    path = root / file
    src = path.read_text()
    if src.count(before) != 1:
        raise ValueError(f"Check the pinned source for {file} before applying {before[:64]}")
    path.write_text(src.replace(before, after))

builder = 'crates/layout/src/para/builder.rs'
edit(builder, 'for (i, c) in text.char_indices() {', 'for (i, c) in officer_hangul_chars(text) {')
edit(builder, 'let ea: Vec<char> = text\n                .chars()', 'let ea: Vec<char> = officer_hangul_chars(text).map(|(_,c)|c)')
edit(builder, 'let substituted = expands || sub.char_indices().any(|(i, c)| self.numeral_char',
              'let substituted = expands || sub.char_indices().any(|(i, c)| officer_jamo(c) || self.numeral_char')
edit(builder, 'for (i, c) in sub.char_indices() {', 'for (i, c) in officer_hangul_chars(sub) {')
with (root / builder).open('a') as out:
    out.write('\n'+Path(__file__).with_name('word-hangul.rs').read_text())
edit('crates/layout/src/para/paragraph.rs',
'''    for (range, props) in p.run_ranges() {
        sh.run(&cx, range, props);
    }''',
'''    // Shaping may extend a style run to the end of a modern syllable.
    // Do not bring any hidden or deleted text into view.
    let join_hangul = p.text.chars().any(super::builder::officer_jamo) &&
        p.run_ranges().all(|(_,props)| {
            let rc=cx.res.char(props);
            !left_out(cx.env.doc, &rc, cx.env.show_hidden, cx.env.hide_deleted)
        });
    let mut used = 0;
    for (mut range, props) in p.run_ranges() {
        if join_hangul {
            range.start = range.start.max(used);
            if range.start >= range.end {continue}
            range.end=super::builder::officer_hangul_end(&p.text,range.end);
            used=range.end;
        }
        sh.run(&cx, range, props);
    }''')
# The localized dialog and the editor status bar are separate surfaces.
edit('crates/ui-egui/src/app/commands.rs',
     'let s = std::mem::take(&mut self.session.status);\n            let s = tl!(&s).to_string();',
'''let s = std::mem::take(&mut self.session.status);
            let count=s.strip_prefix("All done. We made ").and_then(|s|s.strip_suffix(" replacements."))
                .and_then(|s|s.parse::<usize>().ok());
            let s = match count {
                Some(n) if crate::i18n::current().code()=="ko" => format!("{n}곳을 바꿨습니다."),
                _ => tl!(&s).to_string()
            };''')
edit('crates/ui-egui/src/dialogs/find_replace.rs', 'Ok(r) => format!("Match {} of {}",',
'''Ok(r) if crate::i18n::current().code()=="ko" => format!("{}곳 중 {}번째",r["count"],r["index"].as_u64().unwrap_or(0)+1),
                Ok(r) => format!("Match {} of {}",''')
