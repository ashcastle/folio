//! Offline Markdown layout for the native text system. Text ranges use UTF-16
//! offsets, including for Hangul, supplementary characters and combining marks.
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use std::ops::Range;
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Face {
    Heading(u8),
    Strong,
    Strike,
    Code,
    Emphasis,
    Link,
    Quote,
    Rule,
}
pub struct Mark {
    pub span: Range<usize>,
    pub face: Face,
}
#[derive(Default)]
pub struct Layout {
    pub text: String,
    pub marks: Vec<Mark>,
    units: usize,
}
impl Layout {
    fn push(&mut self, text: &str) {
        self.text.push_str(text);
        self.units += text.encode_utf16().count();
    }
    fn line(&mut self) {
        if self.units > 0 && !self.text.ends_with('\n') {
            self.push("\n");
        }
    }
    fn paragraph(&mut self) {
        self.line();
        if self.units > 0 && !self.text.ends_with("\n\n") {
            self.push("\n");
        }
    }
    fn mark(&mut self, from: usize, face: Face) {
        if from < self.units {
            self.marks.push(Mark {
                span: from..self.units,
                face,
            });
        }
    }
}
pub fn render(input: &str) -> Layout {
    let mut out = Layout::default();
    let mut stack: Vec<Option<(usize, Face)>> = vec![];
    let mut lists: Vec<Option<u64>> = vec![];
    let mut head = false;
    let opts = Options::ENABLE_TABLES | Options::ENABLE_TASKLISTS | Options::ENABLE_STRIKETHROUGH;
    for event in Parser::new_ext(input, opts) {
        match event {
            Event::Start(tag) => {
                let mut style = None;
                match tag {
                    Tag::Heading { level, .. } => {
                        out.paragraph();
                        style = Some(Face::Heading(level as u8));
                    }
                    Tag::BlockQuote(_) => {
                        out.paragraph();
                        out.push("▎ ");
                        style = Some(Face::Quote);
                    }
                    Tag::CodeBlock(_) => {
                        out.paragraph();
                        style = Some(Face::Code);
                    }
                    Tag::Strong => style = Some(Face::Strong),
                    Tag::Strikethrough => style = Some(Face::Strike),
                    Tag::Emphasis => style = Some(Face::Emphasis),
                    Tag::Link { .. } => style = Some(Face::Link),
                    Tag::Image { .. } => out.push("[그림 · "),
                    Tag::List(start) => {
                        out.line();
                        lists.push(start);
                    }
                    Tag::Item => {
                        out.line();
                        for _ in 1..lists.len().min(12) {
                            out.push("     ");
                        }
                        if let Some(Some(n)) = lists.last_mut() {
                            out.push(&format!("{}. ", *n));
                            *n = n.saturating_add(1);
                        } else {
                            out.push("•  ");
                        }
                    }
                    Tag::TableHead => {
                        out.paragraph();
                        head = true;
                    }
                    Tag::TableRow => out.line(),
                    Tag::TableCell if head => style = Some(Face::Strong),
                    _ => {}
                }
                stack.push(style.map(|f| (out.units, f)));
            }
            Event::End(tag) => {
                if let Some(Some((at, face))) = stack.pop() {
                    out.mark(at, face);
                }
                match tag {
                    TagEnd::Paragraph if lists.is_empty() => out.paragraph(),
                    TagEnd::Heading(_)
                    | TagEnd::CodeBlock
                    | TagEnd::BlockQuote(_)
                    | TagEnd::Table => out.paragraph(),
                    TagEnd::Item | TagEnd::TableRow => out.line(),
                    TagEnd::List(_) => {
                        lists.pop();
                        if lists.is_empty() {
                            out.paragraph();
                        }
                    }
                    TagEnd::TableHead => {
                        head = false;
                        out.line();
                    }
                    TagEnd::TableCell => out.push("\t"),
                    TagEnd::Image => out.push("]"),
                    _ => {}
                }
            }
            Event::Code(text) => {
                let start = out.units;
                out.push(&text);
                out.mark(start, Face::Code);
            }
            Event::Text(text) | Event::InlineMath(text) | Event::DisplayMath(text) => {
                out.push(&text)
            }
            Event::SoftBreak | Event::HardBreak => out.push("\n"),
            Event::Rule => {
                out.paragraph();
                let start = out.units;
                out.push("────────────────────────────");
                out.mark(start, Face::Rule);
                out.paragraph();
            }
            Event::TaskListMarker(done) => out.push(if done { "☑ " } else { "☐ " }),
            Event::FootnoteReference(tag) => {
                out.push("[");
                out.push(&tag);
                out.push("]");
            }
            Event::Html(_) | Event::InlineHtml(_) => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_uses_cocoa_ranges_and_never_fetches_links() {
        let doc = render("# 한글 🌱\n\n- [x] **확인**\n\n![현장](https://example.org/a.jpg)");
        let mark = doc.marks.iter().find(|m| m.face == Face::Strong).unwrap();
        let u: Vec<_> = doc.text.encode_utf16().collect();
        assert_eq!(String::from_utf16(&u[mark.span.clone()]).unwrap(), "확인");
        assert!(doc.text.contains("☑ 확인") && doc.text.contains("그림 · 현장"));
        assert!(!doc.text.contains("https"));
    }
}
