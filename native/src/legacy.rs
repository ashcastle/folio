//! Inspect a bounded byte copy on a GPUI background worker. Neither the
//! sandboxed Mac converter nor the local WordCraft engine gets a source path.
#[cfg(target_os = "macos")]
use crate::{document::Document, presentation_import};
use crate::{document::Kind, document_import};
use anyhow::{Context, Result};
use std::path::{Path, PathBuf};

#[cfg(target_os = "macos")]
#[derive(Clone)]
pub(crate) struct Import {
    pub source: PathBuf,
    pub warnings: Vec<String>,
}

/// Constructible only after both signature and active-content checks pass.
#[cfg(not(target_os = "macos"))]
pub(crate) struct WordSnapshot {
    path: PathBuf,
    bytes: Vec<u8>,
}

#[cfg(not(target_os = "macos"))]
impl WordSnapshot {
    pub fn path(&self) -> &Path {
        &self.path
    }
    pub fn len(&self) -> usize {
        self.bytes.len()
    }
    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }
}

pub(crate) struct Format {
    extension: &'static str,
    output: Kind,
}

impl Format {
    pub fn from_path(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?;
        let extension = ["doc", "rtf", "odt", "ppt", "odp"]
            .into_iter()
            .find(|candidate| ext.eq_ignore_ascii_case(candidate))?;
        let output = match extension {
            "ppt" | "odp" => Kind::Slides,
            _ => Kind::Word,
        };
        Some(Self { extension, output })
    }

    #[cfg(not(target_os = "macos"))]
    pub fn snapshot(self, path: &Path) -> Result<WordSnapshot> {
        anyhow::ensure!(
            self.output == Kind::Word,
            "PPT·ODP는 먼저 PPTX로 저장한 뒤 열어 주세요."
        );
        let path = path.canonicalize().context("원본 파일을 확인하세요.")?;
        anyhow::ensure!(
            Self::from_path(&path).is_some_and(|f| f.extension == self.extension),
            "바로가기 대신 원본 문서를 선택하세요."
        );
        let bytes = crate::document::read(&path, crate::MAX_DOCUMENT_BYTES)?;
        document_import::validate_input(&bytes, self.extension).map_err(anyhow::Error::msg)?;
        document_import::legacy::preflight(&bytes, self.extension).map_err(anyhow::Error::msg)?;
        Ok(WordSnapshot { path, bytes })
    }

    #[cfg(target_os = "macos")]
    pub fn import(self, source: PathBuf, input: &[u8]) -> Result<Document> {
        // Only the semaphore and timeout need an async driver. No additional
        // worker threads, network driver or global runtime are needed.
        let timer = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .context("문서 변환을 시작하지 못했습니다.")?;
        let (bytes, warnings) = if self.output == Kind::Slides {
            let bytes = timer
                .block_on(presentation_import::convert(input, self.extension))
                .map_err(anyhow::Error::msg)?;
            (bytes, Vec::new())
        } else {
            let result = timer
                .block_on(document_import::convert(input, self.extension))
                .map_err(anyhow::Error::msg)?;
            (result.bytes, result.warnings)
        };
        self.open_copy(source, bytes, warnings)
    }

    #[cfg(target_os = "macos")]
    fn open_copy(
        self,
        source: PathBuf,
        bytes: Vec<u8>,
        mut warnings: Vec<String>,
    ) -> Result<Document> {
        let mut doc = Document::decode(source.with_extension(self.output.ext()), bytes.into())?;
        // textutil already supplies a detailed warning. The local LibreOffice
        // converter leaves the user-facing fidelity notice to its caller.
        if warnings.is_empty() {
            warnings.push(if self.output == Kind::Slides {
                "원본은 유지됩니다. 새 PPTX로 저장하세요. 변환 시 배치·애니메이션·일부 개체와 차트의 포함 데이터가 달라지거나 제외될 수 있습니다.".into()
            } else {
                "변환된 문서의 표·그림·쪽 배치를 확인해 주세요. 복잡한 서식은 달라질 수 있습니다. 원본은 유지되며 새 DOCX 사본으로 저장합니다.".into()
            });
        }
        doc.path = None;
        doc.import = Some(Import { source, warnings });
        Ok(doc)
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use crate::native_conversion::{PROTECTED, libreoffice_available, native::run_textutil};
    use std::fs;

    #[test]
    fn sandboxed_word_imports_preserve_sources_and_save_as_new_documents() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let rtf = root.join("원본-0.RTF");
        let source = br"{\rtf1\ansi Folio \u-10916?\u-20992?}";
        fs::write(&rtf, source)?;
        let timer = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()?;
        for (i, extension) in ["RTF", "DOC", "odt", "doc"].into_iter().enumerate() {
            let input = root.join(format!("원본-{i}.{extension}"));
            match extension {
                "RTF" => {}
                "DOC" => fs::write(&input, source)?, // RTF in a .doc export
                _ => timer
                    .block_on(run_textutil(&rtf, &input, "rtf", extension))
                    .map_err(anyhow::Error::msg)?,
            }
            let original = fs::read(&input)?;
            let doc = Document::open(&input)?;
            assert_eq!(doc.kind, Kind::Word);
            assert_eq!(doc.title, format!("원본-{i}.docx"));
            assert!(doc.path.is_none() && doc.dirty());
            assert_eq!(doc.source_path(), Some(input.canonicalize()?.as_path()));
            let warnings = &doc.import.as_ref().unwrap().warnings;
            assert_eq!(warnings.len(), 1);
            assert!(warnings[0].contains("DOCX"));
            if !libreoffice_available() {
                assert!(warnings.iter().any(|s| s.contains("표·그림·머리말")));
            }
            let field = doc
                .fields
                .iter()
                .position(|f| f.value.contains("Folio 한글") && !f.read_only)
                .expect("Korean and ASCII text must survive conversion");
            assert!(doc.save(&input).is_err());
            let conflict = root.join(&doc.title);
            fs::write(&conflict, b"existing")?;
            assert!(doc.save(&conflict).is_err());
            assert_eq!(fs::read(conflict)?, b"existing");
            let output = root.join(format!("사본-{i}.docx"));
            let mut saved = doc.save(&output)?;
            assert_eq!(fs::read(&output)?.as_slice(), doc.original.as_ref());
            assert!(!saved.dirty() && saved.import.is_none());
            saved.update(field, "수정한 문서".into());
            saved.save(&output)?;
            assert_eq!(
                &*Document::open(&output)?.fields[field].value,
                "수정한 문서"
            );
            assert_eq!(fs::read(input)?, original);
        }
        Ok(())
    }

    #[test]
    fn writer_imports_warn_even_without_a_converter_message() -> Result<()> {
        let source = PathBuf::from("문서.odt");
        let doc = Format::from_path(&source).unwrap().open_copy(
            source,
            Document::blank(Kind::Word, 1)?.original.to_vec(),
            vec![],
        )?;
        let warnings = &doc.import.as_ref().unwrap().warnings;
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("표·그림·쪽 배치"));
        Ok(())
    }

    #[test]
    fn both_presentation_imports_require_save_as_even_before_an_edit() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let converted = Document::blank(Kind::Slides, 1)?;
        for extension in ["ppt", "ODP"] {
            let source = dir.path().join(format!("deck.{extension}"));
            let mut doc = Format::from_path(&source).unwrap().open_copy(
                source.clone(),
                converted.original.to_vec(),
                vec![],
            )?;
            assert_eq!(doc.title, "deck.pptx");
            assert_eq!(doc.kind, Kind::Slides);
            assert!(doc.path.is_none() && doc.dirty());
            assert!(doc.import.as_ref().unwrap().warnings[0].contains("애니메이션"));
            assert!(doc.save(&source).is_err() && !source.exists());
            let index = doc.fields.iter().position(|f| !f.read_only).unwrap();
            doc.update(index, "발표 자료".into());
            let output = dir.path().join(format!("copy-{extension}.pptx"));
            let saved = doc.save(&output)?;
            assert!(saved.import.is_none() && !saved.dirty());
            assert_eq!(&*Document::open(&output)?.fields[index].value, "발표 자료");
        }
        Ok(())
    }

    #[test]
    fn preflight_and_input_limits_apply_before_conversion() -> Result<()> {
        let dir = tempfile::tempdir()?;
        for extension in ["doc", "rtf", "odt", "ppt", "odp"] {
            let path = dir.path().join(format!("invalid.{extension}"));
            fs::write(&path, b"plain text")?;
            let error = Document::open(&path).err().unwrap().to_string();
            assert!(!error.contains("LibreOffice"));
            assert_eq!(fs::read(&path)?, b"plain text");
            if matches!(extension, "doc" | "rtf") {
                fs::write(&path, br"{\rtf1\ansi\formprot Protected}")?;
                assert_eq!(Document::open(&path).err().unwrap().to_string(), PROTECTED);
            }
            fs::File::create(&path)?.set_len(crate::MAX_DOCUMENT_BYTES as u64 + 1)?;
            assert!(
                Document::open(&path)
                    .err()
                    .unwrap()
                    .to_string()
                    .contains("32MB")
            );
        }
        Ok(())
    }
}
