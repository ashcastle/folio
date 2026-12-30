//! The document owns saved bytes and an edit journal. GPUI and AppKit never
//! have to serialize a document just to switch or close a tab.
use crate::{hangul, package};
use anyhow::{Context, Result, bail, ensure};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{File, Metadata},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
};
use tempfile::NamedTempFile;

mod text;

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
    Plain(text::Format),
    Package(Arc<package::Package>),
    Hangul(Arc<Vec<hangul::Address>>),
    Pdf,
}

#[derive(Clone)]
pub struct Document {
    pub path: Option<PathBuf>,
    #[cfg(macos_ui)]
    pub(crate) import: Option<crate::legacy::Import>,
    pub title: String,
    pub kind: Kind,
    pub fields: Vec<Field>,
    pub original: Arc<[u8]>,
    source: Source,
    changed: BTreeSet<usize>,
}

pub(crate) fn read(path: &Path, limit: usize) -> Result<Vec<u8>> {
    let meta = path.symlink_metadata()?;
    ensure!(meta.is_file(), "일반 파일만 열 수 있습니다.");
    ensure!(
        meta.len() <= limit as u64,
        "{}MB까지 열 수 있습니다.",
        limit / (1024 * 1024)
    );
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    File::open(path)?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= limit, "파일 크기가 제한을 넘었습니다.");
    Ok(bytes)
}

// Stream the last revision check instead of allocating another complete
// document. Compare the directory entry again after reading the open file.
// Another application may have replaced it while the save was in progress.
fn check_source(path: &Path, before: &Metadata, snapshot: &[u8]) -> Result<File> {
    const CHANGED: &str = "다른 앱에서 원본을 변경했습니다. 다른 이름으로 저장하세요.";
    ensure!(before.len() == snapshot.len() as u64, CHANGED);
    let source = File::open(path).context("원본을 확인할 수 없습니다.")?;
    #[cfg(unix)]
    source
        .try_lock()
        .context("다른 작업에서 이 파일을 저장하고 있습니다.")?;
    let mut remaining = (&source).take(before.len() + 1);
    let mut digest = Sha256::new();
    let mut block = vec![0; 64 * 1024];
    loop {
        let len = remaining.read(&mut block)?;
        if len == 0 {
            break;
        }
        digest.update(&block[..len]);
    }
    ensure!(digest.finalize() == Sha256::digest(snapshot), CHANGED);
    let after = path.symlink_metadata()?;
    ensure!(
        after.is_file()
            && after.len() == before.len()
            && after.modified().ok() == before.modified().ok()
            && after.permissions() == before.permissions(),
        CHANGED
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(
            after.dev() == before.dev() && after.ino() == before.ino() && after.nlink() == 1,
            CHANGED
        );
    }
    Ok(source)
}
impl Document {
    pub fn blank(kind: Kind, number: usize) -> Result<Self> {
        // Decode through the same path as a file from disk. Even a never-edited
        // tab must contain a complete document that can be saved and reopened.
        let bytes = match kind {
            Kind::Hwp | Kind::Hwpx => hangul::blank(kind)?,
            Kind::Word | Kind::Slides | Kind::Sheet => package::blank(kind)?,
            Kind::Pdf => bail!("PDF는 읽기 전용입니다."),
            _ => Arc::from([]),
        };
        let title = format!("제목 없음 {number}.{}", kind.ext());
        let mut doc = Self::decode(title.into(), bytes)?;
        ensure!(
            doc.fields.iter().any(|f| !f.read_only),
            "새 문서에 입력할 수 있는 항목이 없습니다."
        );
        doc.path = None;
        Ok(doc)
    }
    pub fn open(path: &Path) -> Result<Self> {
        let path = path.canonicalize().context("파일을 찾을 수 없습니다.")?;
        #[cfg(macos_ui)]
        if let Some(format) = crate::legacy::Format::from_path(&path) {
            let bytes = read(&path, crate::MAX_DOCUMENT_BYTES)?;
            return format.import(path, &bytes);
        }
        let limit = if Kind::from_path(&path)?.plain() {
            MAX_TEXT
        } else {
            MAX_BYTES
        };
        let bytes = read(&path, limit)?;
        Self::decode(path, bytes.into())
    }
    /// An import can be selected again from Recents, but its source is never
    /// a save destination. Only a successful Save As sets `path`.
    #[cfg(macos_ui)]
    pub(crate) fn source_path(&self) -> Option<&Path> {
        self.path
            .as_deref()
            .or_else(|| self.import.as_ref().map(|info| info.source.as_path()))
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
            let (format, value) = text::Format::decode(&bytes)?;
            (
                Source::Plain(format),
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
            #[cfg(macos_ui)]
            import: None,
            title,
            kind,
            fields,
            source,
            original: bytes,
            changed: BTreeSet::new(),
        })
    }
    pub fn update(&mut self, index: usize, value: String) {
        let Some(field) = self.fields.get_mut(index) else {
            return;
        };
        if field.read_only || *field.value == value {
            return;
        }
        field.value = if *field.original == value {
            self.changed.remove(&index);
            field.original.clone()
        } else {
            self.changed.insert(index);
            value.into()
        };
    }
    /// A recovery snapshot only needs to clone the changed Arc values.
    pub(crate) fn edits(&self) -> impl Iterator<Item = (usize, &Arc<str>)> {
        self.changed.iter().map(|&i| (i, &self.fields[i].value))
    }
    pub fn dirty(&self) -> bool {
        #[cfg(macos_ui)]
        if self.import.is_some() {
            return true;
        }
        !self.changed.is_empty()
    }
    pub fn bytes(&self) -> Result<Arc<[u8]>> {
        if self.changed.is_empty() {
            return Ok(self.original.clone());
        }
        for (index, value) in self.edits() {
            let field = &self.fields[index];
            ensure!(!field.read_only, "읽기 전용 항목입니다.");
            ensure!(!value.contains('\0'), "널 문자는 저장할 수 없습니다.");
            if !self.kind.plain() {
                ensure!(
                    value
                        .chars()
                        .all(|ch| ch >= ' ' && !matches!(ch, '\u{fffe}' | '\u{ffff}')
                            || ch == '\n'),
                    "{} 항목의 특수 문자를 확인하세요.",
                    field.label
                );
            }
        }
        let data = match &self.source {
            Source::Plain(format) => format.encode(&self.fields[0])?,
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
        let mut decoded =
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
        if let (Source::Plain(previous), Source::Plain(saved)) = (&self.source, &mut decoded.source)
        {
            saved.keep_encoding(previous);
        }
        let mut tmp = NamedTempFile::new_in(&parent)?;
        tmp.write_all(&bytes)?;
        let previous = if original {
            let meta = path.symlink_metadata()?;
            ensure!(meta.is_file(), "원본 경로가 바뀌었습니다.");
            ensure!(
                !meta.permissions().readonly(),
                "읽기 전용 파일은 새 이름으로 저장하세요."
            );
            #[cfg(unix)]
            {
                use std::os::unix::fs::{MetadataExt, PermissionsExt};
                ensure!(
                    meta.nlink() == 1,
                    "하드 링크가 있는 파일은 새 이름으로 저장하세요."
                );
                tmp.as_file()
                    .set_permissions(std::fs::Permissions::from_mode(meta.mode() & 0o777))?;
            }
            Some(meta)
        } else {
            None
        };
        tmp.as_file().sync_all()?;
        if let Some(previous) = previous {
            // Keep the final check and replacement together even when two
            // editor windows finish preparing snapshots at the same time.
            static COMMIT: std::sync::Mutex<()> = std::sync::Mutex::new(());
            let _commit = COMMIT.lock().unwrap_or_else(|e| e.into_inner());
            let _guard = check_source(&path, &previous, &self.original)?;
            // Release the source handle before replacing the file on Windows.
            // Unix keeps its advisory lock until the replacement completes.
            #[cfg(not(unix))]
            drop(_guard);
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
    use std::fs;

    #[test]
    fn recovery_edits_are_ordered_sparse_and_independent_of_later_edits() -> Result<()> {
        let mut doc = Document::blank(Kind::Sheet, 1)?;
        let last = doc.fields.len() - 1;
        assert!(last > 1);
        doc.update(last, "마지막".into());
        doc.update(0, "처음".into());
        doc.update(0, "수정".into());
        doc.update(1, "취소".into());
        doc.update(1, String::new());
        doc.update(last + 1, "무시".into());
        let snapshot: Vec<_> = doc.edits().map(|(i, value)| (i, value.clone())).collect();
        assert_eq!(snapshot, [(0, "수정".into()), (last, "마지막".into())]);
        assert!(Arc::ptr_eq(&snapshot[0].1, &doc.fields[0].value));
        doc.update(0, String::new());
        doc.update(last, String::new());
        assert!(!doc.dirty());
        assert_eq!(doc.edits().count(), 0);
        assert!(Arc::ptr_eq(&doc.bytes()?, &doc.original));
        assert_eq!(&*snapshot[0].1, "수정");
        Ok(())
    }

    #[test]
    fn native_new_documents_save_and_reopen_as_their_real_formats() -> Result<()> {
        let dir = tempfile::tempdir()?;
        for kind in [Kind::Word, Kind::Sheet, Kind::Slides, Kind::Hwp, Kind::Hwpx] {
            let mut doc = Document::blank(kind, 7)?;
            assert!(doc.path.is_none() && !doc.dirty());
            assert_eq!(doc.title, format!("제목 없음 7.{}", kind.ext()));
            let pristine = dir.path().join(&doc.title);
            doc.save(&pristine)?;
            assert_eq!(&*doc.original, &fs::read(&pristine)?);
            assert!(doc.fields.iter().all(|f| f.value.is_empty()));
            for (revision, text) in [
                "제목 <한글> & 입력",
                "첫 줄\n\n마지막 줄\n",
                "첫 줄\n두 번째",
                "다시 한 줄",
            ]
            .iter()
            .enumerate()
            {
                let path = dir.path().join(format!("편집-{revision}.{}", kind.ext()));
                doc.update(0, text.to_string());
                if kind == Kind::Slides {
                    doc.update(1, "본문 & 메모".into());
                }
                assert!(doc.dirty(), "{kind:?}");
                doc.save(&path)?;
                doc = Document::open(&path)?;
                assert_eq!(doc.kind, kind);
                assert!(!doc.dirty() && !doc.fields[0].read_only);
                assert_eq!(doc.fields[0].value.as_ref(), *text);
                if kind == Kind::Slides {
                    assert_eq!(doc.fields[1].value.as_ref(), "본문 & 메모");
                }
                if matches!(kind, Kind::Hwp | Kind::Hwpx) {
                    assert!(hangul::preview(&doc.original)?.starts_with(b"%PDF"));
                }
            }
            assert_eq!(Document::open(&pristine)?.fields[0].value.as_ref(), "");
        }
        assert!(Document::blank(Kind::Pdf, 1).is_err());
        Ok(())
    }

    #[test]
    fn concurrent_writers_only_replace_the_matching_revision() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("공동 문서.md");
        fs::write(&path, "기준")?;
        let doc = Document::open(&path)?;
        let gate = Arc::new(std::sync::Barrier::new(6));
        let writers: Vec<_> = (0..6)
            .map(|i| {
                let mut edit = doc.clone();
                let path = path.clone();
                let gate = gate.clone();
                std::thread::spawn(move || {
                    let text = format!("{i}번 변경");
                    edit.update(0, text.clone());
                    gate.wait();
                    edit.save(&path).ok().map(|_| text)
                })
            })
            .collect();
        let saved: Vec<_> = writers
            .into_iter()
            .filter_map(|w| w.join().unwrap())
            .collect();
        assert_eq!(saved, [fs::read_to_string(&path)?]);
        Ok(())
    }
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
    fn readonly_sources_can_only_be_saved_to_a_new_path() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("읽기 전용.txt");
        let copy = dir.path().join("편집 사본.txt");
        fs::write(&path, "기준")?;
        let mut doc = Document::open(&path)?;
        let writable = fs::metadata(&path)?.permissions();
        let mut protected = writable.clone();
        protected.set_readonly(true);
        fs::set_permissions(&path, protected)?;
        doc.update(0, "추가".into());
        let original = doc.save(&path);
        let other = doc.save(&copy);
        fs::set_permissions(&path, writable)?;
        assert!(original.is_err());
        assert_eq!(fs::read_to_string(&path)?, "기준");
        assert_eq!(other?.fields[0].value.as_ref(), "추가");
        assert_eq!(Document::open(&copy)?.fields[0].value.as_ref(), "추가");
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn preserve_links_locked_sources_and_atomically_replaced_paths() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("기준.txt");
        let alias = dir.path().join("사본.txt");
        fs::write(&path, "원본")?;
        let mut doc = Document::open(&path)?;
        doc.update(0, "수정".into());
        fs::hard_link(&path, &alias)?;
        assert!(doc.save(&path).is_err());
        fs::remove_file(&alias)?;
        let guard = File::open(&path)?;
        guard.try_lock()?;
        assert!(doc.save(&path).is_err());
        drop(guard);
        let before = path.symlink_metadata()?;
        fs::write(&alias, "원본")?;
        fs::rename(&alias, &path)?;
        assert!(check_source(&path, &before, &doc.original).is_err());
        fs::rename(&path, &alias)?;
        std::os::unix::fs::symlink(&alias, &path)?;
        assert!(doc.save(&path).is_err());
        assert_eq!(fs::read_to_string(&alias)?, "원본");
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
