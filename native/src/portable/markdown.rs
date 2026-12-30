//! The same offline Markdown parser feeds both the macOS attributed text
//! view and this GPUI preview. Nested emphasis can overlap headings and links.
use super::buffer::utf8_offset;
use super::pages::Styles;
use crate::markup::{self, Face};
use gpui::{
    FontStyle, FontWeight, HighlightStyle, SharedString, StyledText, UnderlineStyle,
    combine_highlights, px, rgb,
};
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
}
