//! The document owns saved bytes and an edit journal. GPUI and AppKit never
//! have to serialize a document just to switch or close a tab.
use crate::{hangul, package};
use anyhow::{Context, Result, bail, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
};
use tempfile::NamedTempFile;

pub const MAX_BYTES: usize = 96 * 1024 * 1024;
const MAX_TEXT: usize = 8 * 1024 * 1024;
pub const MAX_FIELDS: usize = 100_000;
pub const EXTENSIONS: &[&str] = &[
    "md", "markdown", "txt", "csv", "tsv", "hwp", "hwpx", "docx", "xlsx", "pptx", "pdf",
];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Text,
    Markdown,
    Csv,
    Tsv,
    Hwp,
    Hwpx,
    Word,
    Sheet,
    Slides,
    Pdf,
}

impl Kind {
    pub fn from_path(path: &Path) -> Result<Self> {
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        Ok(match ext.as_str() {
            "txt" => Self::Text,
            "md" | "markdown" => Self::Markdown,
            "csv" => Self::Csv,
            "tsv" => Self::Tsv,
            "hwp" => Self::Hwp,
            "hwpx" => Self::Hwpx,
            "docx" => Self::Word,
            "xlsx" => Self::Sheet,
            "pptx" => Self::Slides,
            "pdf" => Self::Pdf,
            _ => bail!(
                "지원하는 형식 중 하나를 선택하세요. ({})",
                EXTENSIONS.join(", ")
            ),
        })
    }
    pub fn plain(self) -> bool {
        matches!(self, Self::Text | Self::Markdown | Self::Csv | Self::Tsv)
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Text => "텍스트",
            Self::Markdown => "Markdown",
            Self::Csv => "CSV",
            Self::Tsv => "TSV",
            Self::Hwp => "한글",
            Self::Hwpx => "한글 문서",
            Self::Word => "워드",
            Self::Sheet => "스프레드시트",
            Self::Slides => "프레젠테이션",
            Self::Pdf => "PDF",
        }
    }
    pub fn ext(self) -> &'static str {
        match self {
            Self::Text => "txt",
            Self::Markdown => "md",
            Self::Csv => "csv",
            Self::Tsv => "tsv",
            Self::Hwp => "hwp",
            Self::Hwpx => "hwpx",
            Self::Word => "docx",
            Self::Sheet => "xlsx",
            Self::Slides => "pptx",
            Self::Pdf => "pdf",
        }
    }
}

// Each field is a paragraph, cell, or plain text buffer. Keep a cheap snapshot
// for background save / preview, and keep its identity independent of its name.
#[derive(Clone)]
pub struct Field {
    pub label: String,
    pub original: Arc<str>,
    pub value: Arc<str>,
    pub read_only: bool,
}
impl Field {
    pub fn new(label: impl Into<String>, value: impl Into<Arc<str>>, read_only: bool) -> Self {
        let value = value.into();
        Self {
            label: label.into(),
            original: value.clone(),
            value,
            read_only,
        }
    }
    pub fn changed(&self) -> bool {
        !Arc::ptr_eq(&self.original, &self.value) && self.original != self.value
    }
}

#[derive(Clone)]
enum Source {
    Plain { bom: bool, eol: &'static str },
    Package(Arc<package::Package>),
    Hangul(Arc<Vec<hangul::Address>>),
    Pdf,
}

#[derive(Clone)]
pub struct Document {
    pub path: Option<PathBuf>,
    pub title: String,
    pub kind: Kind,
    pub fields: Vec<Field>,
    pub original: Arc<[u8]>,
    source: Source,
    changed: usize,
}

fn read(path: &Path) -> Result<Vec<u8>> {
    let meta = path.symlink_metadata()?;
    ensure!(meta.is_file(), "일반 파일만 열 수 있습니다.");
    ensure!(meta.len() <= MAX_BYTES as u64, "96MB까지 열 수 있습니다.");
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    File::open(path)?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= MAX_BYTES, "파일 크기가 제한을 넘었습니다.");
    Ok(bytes)
}
impl Document {
    pub fn blank(kind: Kind, number: usize) -> Self {
        debug_assert!(kind.plain());
        Self {
            path: None,
            title: format!("제목 없음 {number}.{}", kind.ext()),
            kind,
            fields: vec![Field::new("본문", "", false)],
            original: Arc::from([]),
            source: Source::Plain {
                bom: false,
                eol: "\n",
            },
            changed: 0,
        }
    }
    pub fn open(path: &Path) -> Result<Self> {
        let path = path.canonicalize().context("파일을 찾을 수 없습니다.")?;
        let bytes = read(&path)?;
        Self::decode(path, bytes.into())
    }
    pub fn decode(path: PathBuf, bytes: Arc<[u8]>) -> Result<Self> {
        ensure!(bytes.len() <= MAX_BYTES, "96MB까지 열 수 있습니다.");
        let kind = Kind::from_path(&path)?;
        let title = path
            .file_name()
            .context("파일 이름이 없습니다.")?
            .to_string_lossy()
            .to_string();
        let (source, fields) = if kind.plain() {
            ensure!(
                bytes.len() <= MAX_TEXT,
                "텍스트 파일은 8MB까지 열 수 있습니다."
            );
            let text = std::str::from_utf8(&bytes).context("UTF-8 텍스트 파일을 선택하세요.")?;
            ensure!(
                !text.contains('\0'),
                "바이너리 파일은 텍스트로 열 수 없습니다."
            );
            let bom = text.starts_with('\u{feff}');
            let text = text.strip_prefix('\u{feff}').unwrap_or(text);
            let eol = if text.contains("\r\n") {
                "\r\n"
            } else if text.contains('\r') && !text.contains('\n') {
                "\r"
            } else {
                "\n"
            };
            let value = text.replace("\r\n", "\n").replace('\r', "\n");
            (
                Source::Plain { bom, eol },
                vec![Field::new("본문", value, false)],
            )
        } else if kind == Kind::Pdf {
            ensure!(bytes.starts_with(b"%PDF-"), "PDF 형식을 확인하세요.");
            (Source::Pdf, vec![])
        } else if kind == Kind::Hwp {
            let (points, fields) = hangul::open(&bytes)?;
            (Source::Hangul(Arc::new(points)), fields)
        } else {
            let (parts, fields) = package::open(kind, &bytes)?;
            (Source::Package(Arc::new(parts)), fields)
        };
        ensure!(
            fields.len() <= MAX_FIELDS,
            "문서에 편집할 항목이 너무 많습니다."
        );
        Ok(Self {
            path: Some(path),
            title,
            kind,
            fields,
            source,
            original: bytes,
            changed: 0,
        })
    }
    pub fn update(&mut self, index: usize, value: String) {
        let Some(field) = self.fields.get_mut(index) else {
            return;
        };
        if field.read_only || *field.value == value {
            return;
        }
        self.changed -= usize::from(field.changed());
        field.value = if *field.original == value {
            field.original.clone()
        } else {
            value.into()
        };
        self.changed += usize::from(field.changed());
    }
    pub fn dirty(&self) -> bool {
        self.changed != 0
    }
    pub fn bytes(&self) -> Result<Arc<[u8]>> {
        if !self.dirty() {
            return Ok(self.original.clone());
        }
        for field in self.fields.iter().filter(|f| f.changed()) {
            ensure!(!field.read_only, "읽기 전용 항목입니다.");
            ensure!(!field.value.contains('\0'), "널 문자는 저장할 수 없습니다.");
            if !self.kind.plain() {
                ensure!(
                    field
                        .value
                        .chars()
                        .all(|ch| ch >= ' ' && !matches!(ch, '\u{fffe}' | '\u{ffff}')
                            || ch == '\n' && self.kind == Kind::Sheet),
                    "{} 항목의 줄바꿈이나 특수 문자를 확인하세요.",
                    field.label
                );
            }
        }
        let data = match &self.source {
            Source::Plain { bom, eol } => {
                let mut text = if *bom {
                    String::from("\u{feff}")
                } else {
                    String::new()
                };
                text.push_str(&self.fields[0].value.replace('\n', eol));
                ensure!(
                    text.len() <= MAX_TEXT,
                    "텍스트 문서는 8MB까지 저장할 수 있습니다."
                );
                text.into_bytes()
            }
            Source::Package(package) => package.encode(&self.original, &self.fields)?,
            Source::Hangul(points) => hangul::encode(&self.original, points, &self.fields)?,
            Source::Pdf => bail!("PDF는 읽기 전용입니다."),
        };
        ensure!(data.len() <= MAX_BYTES, "저장할 파일이 96MB보다 큽니다.");
        Ok(data.into())
    }
    pub fn save(&self, path: &Path) -> Result<Self> {
        let kind = Kind::from_path(path)?;
        ensure!(
            kind == self.kind || (self.kind.plain() && kind.plain()),
            "원래 문서 형식으로 저장하세요."
        );
        let parent = path
            .parent()
            .context("저장 폴더를 선택하세요.")?
            .canonicalize()?;
        let path = parent.join(path.file_name().context("파일 이름을 확인하세요.")?);
        let original = self.path.as_ref() == Some(&path);
        // The HWP writer is a full serialization. Only create a separate file.
        ensure!(
            !(original && self.kind == Kind::Hwp),
            "한글 바이너리 문서는 새 이름으로 저장하세요."
        );
        let bytes = self.bytes()?;
        let decoded =
            Self::decode(path.clone(), bytes.clone()).context("저장본을 다시 열 수 없습니다.")?;
        ensure!(
            decoded.fields.len() == self.fields.len()
                && decoded
                    .fields
                    .iter()
                    .zip(&self.fields)
                    .all(|(a, b)| a.value == b.value),
            "저장 결과가 편집 내용과 다릅니다. 원본은 유지했습니다."
        );
        let mut tmp = NamedTempFile::new_in(&parent)?;
        tmp.write_all(&bytes)?;
        if original {
            let meta = path.symlink_metadata()?;
            ensure!(meta.is_file(), "원본 경로가 바뀌었습니다.");
            #[cfg(unix)]
            {
                use std::os::unix::fs::{MetadataExt, PermissionsExt};
                ensure!(
                    meta.nlink() == 1,
                    "하드 링크가 있는 파일은 새 이름으로 저장하세요."
                );
                ensure!(
                    meta.mode() & 0o222 != 0,
                    "읽기 전용 파일은 새 이름으로 저장하세요."
                );
                tmp.as_file()
                    .set_permissions(fs::Permissions::from_mode(meta.mode() & 0o777))?;
            }
        }
        tmp.as_file().sync_all()?;
        if original {
            let now = read(&path).context("원본을 확인할 수 없습니다.")?;
            ensure!(
                Sha256::digest(&now) == Sha256::digest(&self.original),
                "다른 앱에서 원본을 변경했습니다. 다른 이름으로 저장하세요."
            );
            tmp.persist(&path)?;
        } else {
            tmp.persist_noclobber(&path)
                .context("같은 이름이 있거나 쓰기 권한이 없습니다. 다른 이름으로 저장하세요.")?;
        }
        Ok(decoded)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn korean_undo_and_save_keep_bom_and_eols() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("회의록.md");
        fs::write(&path, "\u{feff}# 안건\r\n견적\r\n")?;
        let mut doc = Document::open(&path)?;
        doc.update(0, "# 안건\n매출 현황\n".into());
        assert!(doc.dirty());
        doc.update(0, "# 안건\n견적\n".into());
        assert!(!doc.dirty());
        doc.update(0, "# 안건\n견적 ✅\n".into());
        let saved = doc.save(&path)?;
        assert!(!saved.dirty());
        assert_eq!(fs::read_to_string(&path)?, "\u{feff}# 안건\r\n견적 ✅\r\n");
        Ok(())
    }
    #[test]
    fn preserve_changed_source_and_unrelated_destination() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("메모.txt");
        fs::write(&path, "가")?;
        let mut doc = Document::open(&path)?;
        doc.update(0, "나".into());
        fs::write(&path, "다")?;
        assert!(doc.save(&path).is_err());
        assert_eq!(fs::read_to_string(&path)?, "다");
        let other = dir.path().join("기존.txt");
        fs::write(&other, "보존")?;
        assert!(doc.save(&other).is_err());
        assert_eq!(fs::read_to_string(other)?, "보존");
        Ok(())
    }
}
