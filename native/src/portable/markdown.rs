//! The same offline Markdown parser feeds both the macOS attributed text
//! view and this GPUI preview. Nested emphasis can overlap headings and links.
use super::buffer::{Buffer, Selection, utf8_offset, utf16_range};
use super::pages::Styles;
use crate::markup::{self, Face};
use gpui::{
    FontStyle, FontWeight, HighlightStyle, SharedString, StyledText, UnderlineStyle,
    combine_highlights, px, rgb,
};
use std::ops::Range;
use std::sync::Arc;

#[derive(Default)]
pub struct Preview {
    pub(super) text: Arc<str>,
    pub(super) highlights: Styles,
}

impl Preview {
    pub fn parse(source: &str) -> Self {
        let layout = markup::render(source);
        let spans = layout.marks.into_iter().map(|mark| {
            let mut style = HighlightStyle::default();
            match mark.face {
                Face::Heading(level) => {
                    style.font_weight = Some(FontWeight::BOLD);
                    style.color = Some(rgb(if level <= 2 { 0x134a92 } else { 0x253f65 }).into());
                }
                Face::Strong => style.font_weight = Some(FontWeight::BOLD),
                Face::Strike => {
                    style.strikethrough = Some(gpui::StrikethroughStyle {
                        thickness: px(1.),
                        ..Default::default()
                    })
                }
                Face::Code => {
                    style.background_color = Some(rgb(0xeaf1fc).into());
                    style.color = Some(rgb(0x833458).into());
                }
                Face::Emphasis => style.font_style = Some(FontStyle::Italic),
                Face::Link => {
                    style.color = Some(rgb(0x1859aa).into());
                    style.underline = Some(UnderlineStyle {
                        thickness: px(1.),
                        ..Default::default()
                    });
                }
                Face::Quote | Face::Rule => style.color = Some(rgb(0x59728c).into()),
            }
            (mark.span, style)
        });
        // GPUI needs sorted, non-overlapping byte ranges. Merge the UTF-16
        // spans first and advance only over text we haven't measured yet.
        let mut units = 0;
        let mut byte = 0;
        let mut advance = |target| {
            byte += utf8_offset(&layout.text[byte..], target - units);
            units = target;
            byte
        };
        let highlights = combine_highlights(spans, [])
            .map(|(span, style)| (advance(span.start)..advance(span.end), style))
            .collect();
        Self {
            text: layout.text.into(),
            highlights,
        }
    }

    pub fn styled(&self) -> StyledText {
        StyledText::new(SharedString::from(&self.text))
            .with_highlights(self.highlights.iter().cloned())
    }
}

fn lines(text: &str, selection: Range<usize>) -> Range<usize> {
    let start = text[..selection.start].rfind('\n').map_or(0, |i| i + 1);
    let end = if text[selection.clone()].ends_with('\n') {
        selection.end - 1
    } else {
        text[selection.end..]
            .find('\n')
            .map_or(text.len(), |n| selection.end + n)
    };
    start..end
}

fn prefix(line: &str, marker: &str) -> Option<usize> {
    match marker {
        "1. " => {
            let (digits, _) = line.split_once(". ")?;
            (!digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
                .then_some(digits.len() + 2)
        }
        "- [ ] " => ["- [ ] ", "- [x] ", "- [X] "]
            .iter()
            .find(|p| line.starts_with(**p))
            .map(|p| p.len()),
        _ => line.starts_with(marker).then_some(marker.len()),
    }
}

fn block(source: &str, marker: &str) -> String {
    let multiline = source.contains('\n');
    let remove = source
        .split('\n')
        .filter(|l| !l.trim().is_empty())
        .all(|l| prefix(l.trim_start(), marker).is_some())
        && !source.trim().is_empty();
    let mut result = String::new();
    let mut number = 0;
    for (i, line) in source.split('\n').enumerate() {
        if i > 0 {
            result.push('\n')
        }
        let body = line.trim_start();
        result.push_str(&line[..line.len() - body.len()]);
        if body.is_empty() && multiline {
            continue;
        }
        if !remove && marker == "- [ ] " && prefix(body, marker).is_some() {
            result.push_str(body);
            continue;
        }
        let skip = if marker == "> " {
            prefix(body, marker)
        } else if marker.starts_with('#') {
            prefix(body, "## ").or_else(|| prefix(body, "# "))
        } else {
            prefix(body, "- [ ] ")
                .or_else(|| prefix(body, "- "))
                .or_else(|| prefix(body, "1. "))
        };
        if !remove {
            if marker == "1. " {
                number += 1;
                result.push_str(&format!("{number}. "))
            } else {
                result.push_str(marker)
            }
        }
        result.push_str(&body[skip.unwrap_or_default()..]);
    }
    result
}

// Return a single source edit and the byte range to select inside its output.
fn edit(
    text: &str,
    mut range: Range<usize>,
    marker: &str,
) -> Option<(Range<usize>, String, Range<usize>)> {
    let selected = &text[range.clone()];
    if matches!(marker, "#" | "##" | "- " | "1. " | "> " | "- [ ] ") {
        let marker = match marker {
            "#" => "# ",
            "##" => "## ",
            m => m,
        };
        let whole = lines(text, range.clone());
        let source = &text[whole.clone()];
        let value = block(source, marker);
        let selection = if range.is_empty() {
            let pos =
                value.floor_char_boundary(value.len().saturating_sub(whole.end - range.start));
            pos..pos
        } else {
            0..value.len()
        };
        return Some((whole, value, selection));
    }
    let before = &text[..range.start];
    let after = &text[range.end..];
    if matches!(marker, "|" | "---") {
        // Insert after the selection without losing existing content.
        range.start = range.end;
        let left = &text[..range.start];
        let gap = if left.is_empty() || left.ends_with("\n\n") {
            ""
        } else if left.ends_with('\n') {
            "\n"
        } else {
            "\n\n"
        };
        let mut value = gap.to_owned();
        let selection = if marker == "|" {
            value.push_str("| 항목 | 내용 |\n| --- | --- |\n|  |  |\n");
            gap.len() + 2..gap.len() + 2 + "항목".len()
        } else {
            value.push_str("---\n\n");
            value.len()..value.len()
        };
        return Some((range, value, selection));
    }
    let (left, right, hint) = match marker {
        "**" => ("**", "**", "굵게"),
        "*" => ("*", "*", "기울임"),
        "~~" => ("~~", "~~", "취소선"),
        "`" => ("`", "`", "코드"),
        "```" => ("```\n", "\n```", "코드"),
        "[]()" => ("[", "](https://)", "링크"),
        "![]()" => ("![", "](https://)", "이미지 설명"),
        _ => return None,
    };
    let link = left.ends_with('[');
    if link
        && before.ends_with("](")
        && after.starts_with(')')
        && !selected.contains(['\n', ')'])
        && let Some((prefix, label)) = before[..before.len() - 2].rsplit_once(left)
        && !label.contains(['\n', ']', '['])
        && !(marker == "[]()" && prefix.ends_with('!'))
    {
        return Some((
            prefix.len()..range.end + 1,
            label.to_owned(),
            0..label.len(),
        ));
    }
    if link
        && let Some((label, url)) = selected
            .strip_prefix(left)
            .and_then(|s| s.strip_suffix(')'))
            .and_then(|s| s.split_once("]("))
        && !url.contains(['\n', ')'])
    {
        return Some((range, label.to_owned(), 0..label.len()));
    }
    let suffix = if link && after.starts_with("](") && !selected.contains(']') {
        after
            .split_once(')')
            .filter(|(url, _)| !url.contains(['\n', '(']))
            .map_or(right, |(s, _)| &after[..s.len() + 1])
    } else {
        right
    };
    if matches!(marker, "**" | "*" | "~~" | "`") && selected.contains('\n') {
        let mut value = String::new();
        for (i, line) in selected.split('\n').enumerate() {
            if i > 0 {
                value.push('\n')
            }
            if line.trim().is_empty() {
                value.push_str(line);
                continue;
            }
            let start = line.len() - line.trim_start().len();
            let end = line.trim_end().len();
            value.push_str(&line[..start]);
            value.push_str(&edit(line, start..end, marker)?.1);
            value.push_str(&line[end..]);
        }
        let end = value.len();
        return Some((range, value, 0..end));
    }
    let italic_in_bold = marker == "*" && before.ends_with("**") && !before.ends_with("***");
    if before.ends_with(left)
        && after.starts_with(suffix)
        && !italic_in_bold
        && !(marker == "[]()" && before.ends_with("!["))
    {
        return Some((
            range.start - left.len()..range.end + suffix.len(),
            selected.to_owned(),
            0..selected.len(),
        ));
    }
    if let Some(inner) = selected
        .strip_prefix(left)
        .and_then(|s| s.strip_suffix(right))
        && !(marker == "*" && selected.starts_with("**") && !selected.starts_with("***"))
    {
        return Some((range, inner.to_owned(), 0..inner.len()));
    }
    let inner = if selected.is_empty() { hint } else { selected };
    let mut value = String::new();
    if marker == "```" && !before.is_empty() && !before.ends_with('\n') {
        value.push('\n')
    }
    value.push_str(left);
    let start = value.len();
    value.push_str(inner);
    let mut selection = start..value.len();
    if link && !selected.is_empty() {
        selection = value.len() + 2..value.len() + 2 + "https://".len()
    }
    value.push_str(right);
    if marker == "```" && !after.is_empty() && !after.starts_with('\n') {
        value.push('\n')
    }
    Some((range, value, selection))
}

pub(super) fn format(buffer: &mut Buffer, marker: &str) -> bool {
    let Some((range, value, selection)) = edit(buffer.text(), buffer.selection.range(), marker)
    else {
        return false;
    };
    let start = range.start;
    buffer.replace(Some(utf16_range(buffer.text(), range)), &value, false, None);
    buffer.selection = Selection {
        anchor: start + selection.start,
        head: start + selection.end,
    };
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn korean_and_emoji_have_safe_nonoverlapping_preview_ranges() {
        let preview = Preview::parse("# 🏠 **견적서**\n\n[**내용**](https://example.org) · `셀`");
        assert!(!preview.text.contains("https"));
        let mut end = 0;
        let mut nested = false;
        for (range, style) in preview.highlights.iter() {
            assert!(range.start >= end);
            if &preview.text[range.clone()] == "내용" {
                nested = style.font_weight == Some(FontWeight::BOLD) && style.underline.is_some();
            }
            end = range.end;
        }
        assert!(nested);
    }

    #[test]
    fn multiline_toggle_and_undo_restore_unicode_selection() -> anyhow::Result<()> {
        let mut b = Buffer::new(crate::document::Document::blank(
            crate::document::Kind::Markdown,
            1,
        )?);
        b.doc.update(0, "한🌱\n두\n끝".into());
        b.selection.head = "한🌱\n두\n".len();
        assert!(format(&mut b, "1. "));
        assert_eq!(b.text(), "1. 한🌱\n2. 두\n끝");
        assert!(format(&mut b, "1. "));
        assert_eq!(b.text(), "한🌱\n두\n끝");
        b.history(false);
        b.history(false);
        assert_eq!(&b.text()[b.selection.range()], "한🌱\n두\n");
        assert!(format(&mut b, "**"));
        assert_eq!(b.text(), "**한🌱**\n**두**\n끝");
        assert!(format(&mut b, "**"));
        assert_eq!(b.text(), "한🌱\n두\n끝");
        Ok(())
    }
    #[test]
    fn block_commands_toggle_and_insertions_preserve_text() {
        for marker in ["#", "##", "- ", "1. ", "> ", "- [ ] "] {
            let (_, value, selection) = edit("가\n나", 0..7, marker).unwrap();
            let (_, inner, _) = edit(&value, selection, marker).unwrap();
            assert_eq!(inner, "가\n나");
        }
        for marker in ["|", "---"] {
            let (range, value, selection) = edit("한", 0..3, marker).unwrap();
            assert_eq!(range, 3..3);
            assert!(value.contains(marker));
            assert!(value.get(selection).is_some());
        }
    }

    #[test]
    fn wrappers_select_editable_text_and_toggle() {
        for marker in ["**", "*", "~~", "`", "```", "[]()", "![]()"] {
            let (_, value, selection) = edit("한🌱", 0.."한🌱".len(), marker).unwrap();
            assert!(!selection.is_empty());
            let (range, inner, _) = edit(&value, selection, marker).unwrap();
            assert_eq!(range, 0..value.len());
            assert_eq!(inner, "한🌱");
            let (_, value, selection) = edit("", 0..0, marker).unwrap();
            assert!(!value[selection].is_empty());
        }
        let preview = Preview::parse("~~한🌱~~");
        assert!(
            preview
                .highlights
                .iter()
                .any(|(r, s)| s.strikethrough.is_some() && &preview.text[r.clone()] == "한🌱")
        );
    }
}
