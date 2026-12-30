//! Editors work with Unicode and LF. Keep the file's encoding and line
//! endings beside the saved revision so a background save can restore them.
use super::{Field, MAX_TEXT};
use anyhow::{Context, Result, bail, ensure};
use encoding_rs::{EUC_KR, EncoderResult, Encoding, UTF_8, UTF_16BE, UTF_16LE};
use std::{borrow::Cow, sync::Arc};

#[derive(Clone, Copy, PartialEq)]
enum Ending {
    Lf,
    CrLf,
    Cr,
}

impl Ending {
    fn separator(self) -> &'static str {
        match self {
            Self::Lf => "\n",
            Self::CrLf => "\r\n",
            Self::Cr => "\r",
        }
    }
}

#[derive(Clone)]
pub(super) struct Format {
    encoding: &'static Encoding,
    utf8_bom: bool,
    // One entry for a uniform file, otherwise one per original line break.
    endings: Arc<[Ending]>,
}

impl Format {
    pub fn decode(bytes: &[u8]) -> Result<(Self, Arc<str>)> {
        ensure!(
            bytes.len() <= MAX_TEXT,
            "텍스트 파일은 8MB까지 열 수 있습니다."
        );
        let (mut encoding, bom) = Encoding::for_bom(bytes).unwrap_or((UTF_8, 0));
        let mut text = encoding.decode_without_bom_handling_and_without_replacement(&bytes[bom..]);
        // A BOM is authoritative. Only a BOM-less non-UTF-8 file is a
        // candidate for the Korean Windows code page (WHATWG EUC-KR).
        if text.is_none() && bom == 0 {
            encoding = EUC_KR;
            text = encoding.decode_without_bom_handling_and_without_replacement(bytes);
        }
        let text = text.context("UTF-8, BOM이 있는 UTF-16 또는 CP949/EUC-KR 문서를 선택하세요.")?;
        ensure!(
            !text.contains('\0'),
            "바이너리 파일은 텍스트로 열 수 없습니다."
        );
        let (value, endings) = normalize(&text);
        Ok((
            Self {
                encoding,
                utf8_bom: encoding == UTF_8 && bom != 0,
                endings,
            },
            value,
        ))
    }

    pub fn keep_encoding(&mut self, previous: &Self) {
        // An ASCII-only revision is valid as both CP949 and UTF-8. Preserve
        // the initial choice for the next edit in the same tab.
        if previous.encoding == EUC_KR && self.encoding == UTF_8 {
            self.encoding = EUC_KR;
        }
    }

    pub fn encode(&self, field: &Field) -> Result<Vec<u8>> {
        let text = self.restore_endings(field);
        let bytes = if self.encoding == EUC_KR {
            let mut encoder = EUC_KR.new_encoder();
            let capacity = encoder
                .max_buffer_length_from_utf8_without_replacement(text.len())
                .unwrap_or(MAX_TEXT + 1)
                .min(MAX_TEXT + 1);
            let mut bytes = Vec::with_capacity(capacity);
            let (result, _) =
                encoder.encode_from_utf8_to_vec_without_replacement(&text, &mut bytes, true);
            match result {
                EncoderResult::InputEmpty => bytes,
                EncoderResult::OutputFull => bail!("텍스트 문서는 8MB까지 저장할 수 있습니다."),
                EncoderResult::Unmappable(ch) => bail!(
                    "‘{ch}’ 문자를 CP949/EUC-KR로 저장할 수 없습니다. 원본은 유지했습니다. 새 UTF-8 문서에 복사해 주세요."
                ),
            }
        } else if self.encoding == UTF_16LE || self.encoding == UTF_16BE {
            let units = 1 + text.encode_utf16().count();
            ensure!(
                units <= MAX_TEXT / 2,
                "텍스트 문서는 8MB까지 저장할 수 있습니다."
            );
            let convert = if self.encoding == UTF_16LE {
                u16::to_le_bytes
            } else {
                u16::to_be_bytes
            };
            let mut bytes = Vec::with_capacity(units * 2);
            for unit in std::iter::once(0xfeff).chain(text.encode_utf16()) {
                bytes.extend_from_slice(&convert(unit));
            }
            bytes
        } else if self.utf8_bom {
            let mut bytes = Vec::with_capacity(3 + text.len());
            bytes.extend_from_slice(b"\xef\xbb\xbf");
            bytes.extend_from_slice(text.as_bytes());
            bytes
        } else {
            text.into_owned().into_bytes()
        };
        ensure!(
            bytes.len() <= MAX_TEXT,
            "텍스트 문서는 8MB까지 저장할 수 있습니다."
        );
        Ok(bytes)
    }

    fn restore_endings<'a>(&self, field: &'a Field) -> Cow<'a, str> {
        let value = field.value.as_ref();
        if let [ending] = self.endings.as_ref() {
            return if *ending == Ending::Lf {
                Cow::Borrowed(value)
            } else {
                Cow::Owned(value.replace('\n', ending.separator()))
            };
        }
        // Keep the endings of unaffected trailing lines aligned after an
        // insertion/deletion. New lines inherit the nearest preceding style.
        let count = value.matches('\n').count();
        let tail = field
            .original
            .rsplit('\n')
            .skip(1)
            .zip(value.rsplit('\n').skip(1))
            .take_while(|(a, b)| a == b)
            .count();
        let mut text = String::with_capacity(value.len());
        for (i, line) in value.split('\n').enumerate() {
            if i > 0 {
                let index = if i > count - tail {
                    self.endings.len() - (count - i) - 1
                } else {
                    i.min(self.endings.len() - tail).saturating_sub(1)
                };
                text.push_str(self.endings[index].separator());
            }
            text.push_str(line);
        }
        Cow::Owned(text)
    }
}

fn normalize(mut text: &str) -> (Arc<str>, Arc<[Ending]>) {
    if !text.contains('\r') {
        return (text.into(), Arc::from([Ending::Lf]));
    }
    let mut value = String::with_capacity(text.len());
    let mut endings = Vec::new();
    while let Some(at) = text.find(['\r', '\n']) {
        value.push_str(&text[..at]);
        value.push('\n');
        text = &text[at..];
        let ending = if text.starts_with("\r\n") {
            Ending::CrLf
        } else if text.starts_with('\r') {
            Ending::Cr
        } else {
            Ending::Lf
        };
        endings.push(ending);
        text = &text[ending.separator().len()..];
    }
    value.push_str(text);
    if endings.iter().all(|&e| e == endings[0]) {
        endings.truncate(1);
    }
    (value.into(), endings.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::Document;
    use std::fs;

    #[test]
    fn cp949_and_extended_hangul_survive_a_real_save_in_every_plain_format() -> Result<()> {
        let dir = tempfile::tempdir()?;
        // 94 EE encodes "뷁" in the Windows extension to EUC-KR.
        let original = b"\xc7\xd1\xb1\xdb,\x94\xee\r\nA\tB\nC\rD";
        let edited = b"\xbc\xf6\xc1\xa4,\x94\xee\r\nA\tB\nC\rD";
        for ext in ["txt", "md", "markdown", "CSV", "tsv"] {
            let path = dir.path().join(format!("견적.{ext}"));
            fs::write(&path, original)?;
            let mut doc = Document::open(&path)?;
            assert_eq!(doc.fields[0].value.as_ref(), "한글,뷁\nA\tB\nC\nD");
            assert_eq!(doc.bytes()?.as_ref(), original);
            doc.update(0, "수정,뷁\nA\tB\nC\nD".into());
            doc.save(&path)?;
            assert_eq!(fs::read(&path)?, edited);
            assert_eq!(Document::open(&path)?.fields[0].value, doc.fields[0].value);
        }
        Ok(())
    }

    #[test]
    fn cp949_never_writes_substitutions_or_changes_encoding_after_an_ascii_edit() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("기록.md");
        let copy = dir.path().join("복사본.md");
        let original = b"\xc7\xd1\xb1\xdb\r\n";
        fs::write(&path, original)?;
        let mut doc = Document::open(&path)?;
        doc.update(0, "한글😊\n".into());
        assert!(doc.bytes().unwrap_err().to_string().contains("😊"));
        assert!(doc.save(&path).is_err());
        assert!(doc.save(&copy).is_err());
        assert!(doc.dirty() && !copy.exists());
        assert_eq!(fs::read(&path)?, original);
        doc.update(0, "ASCII\n".into());
        let mut saved = doc.save(&copy)?;
        assert_eq!(fs::read(&copy)?, b"ASCII\r\n");
        saved.update(0, "수정\n".into());
        saved.save(&copy)?;
        assert_eq!(fs::read(&copy)?, b"\xbc\xf6\xc1\xa4\r\n");
        assert_eq!(fs::read(&path)?, original);
        Ok(())
    }

    #[test]
    fn utf16_keeps_bom_byte_order_surrogate_pairs_and_cr_only_lines() -> Result<()> {
        let dir = tempfile::tempdir()?;
        for (bom, original, edited) in [
            (
                b"\xff\xfe",
                b"\x5c\xd5\r\0\x3d\xd8\0\xde",
                b"\x00\xae\r\0\x3d\xd8\0\xde",
            ),
            (
                b"\xfe\xff",
                b"\xd5\x5c\0\r\xd8\x3d\xde\0",
                b"\xae\x00\0\r\xd8\x3d\xde\0",
            ),
        ] {
            let path = dir.path().join("검토.tsv");
            fs::write(&path, [bom.as_slice(), original.as_slice()].concat())?;
            let mut doc = Document::open(&path)?;
            assert_eq!(doc.fields[0].value.as_ref(), "한\n😀");
            doc.update(0, "글\n😀".into());
            doc.save(&path)?;
            assert_eq!(
                fs::read(&path)?,
                [bom.as_slice(), edited.as_slice()].concat()
            );
            assert_eq!(Document::open(&path)?.fields[0].value, doc.fields[0].value);
        }
        Ok(())
    }

    #[test]
    fn mixed_endings_follow_unchanged_lines_across_insertions_and_deletions() -> Result<()> {
        let source = "a\r\nb\nc\rd";
        let mut doc = Document::decode("mixed.txt".into(), source.as_bytes().into())?;
        for (change, result) in [
            ("a\nb\nnew\nc\nd", "a\r\nb\nnew\nc\rd"),
            ("a\nc\nd", "a\r\nc\rd"),
            ("b\nc\nd", "b\nc\rd"),
            ("a\nb\nc\nd\n", "a\r\nb\nc\rd\r"),
            ("a\nb\nc\nd", source),
        ] {
            doc.update(0, change.into());
            assert_eq!(doc.bytes()?.as_ref(), result.as_bytes());
        }
        assert!(!doc.dirty());
        Ok(())
    }

    #[test]
    fn malformed_or_oversized_text_is_never_truncated_or_lossily_decoded() -> Result<()> {
        for bytes in [
            &b"\xff\xfe\x41"[..],
            b"\xfe\xff\xd8\0",
            b"\xff\xfe\0\0",
            b"\xef\xbb\xbf\xc7\xd1",
            b"\xc7",
            b"abc\0def",
        ] {
            assert!(Format::decode(bytes).is_err());
        }
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("oversized.txt");
        fs::File::create(&path)?.set_len(MAX_TEXT as u64 + 1)?;
        assert!(Document::open(&path).is_err());
        fs::write(&path, b"\xff\xfe")?;
        let mut doc = Document::open(&path)?;
        doc.update(0, "a".repeat(MAX_TEXT / 2));
        assert!(doc.save(&path).is_err());
        assert_eq!(fs::read(&path)?, b"\xff\xfe");
        Ok(())
    }
}
