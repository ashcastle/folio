//! Drafts belong to native tabs. The immutable source is written once and locked
//! while the tab is live. Only the changed fields are periodically replaced.
//! Opening a draft never resolves a previous user path or grants overwrite access.
mod project;
use crate::{
    document::{self, Document, MAX_BYTES, MAX_FIELDS},
    history,
};
use anyhow::{Context as _, Result, ensure};
use gpui::{App, BackgroundExecutor, Context, PromptButton, PromptLevel, Task, Window};
pub use project::Project;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufRead, BufReader, BufWriter, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tempfile::{Builder, NamedTempFile};

const HEADER_LIMIT: usize = 4096;
const JOURNAL_LIMIT: usize = 2 * MAX_BYTES;
const BAD: &str = "복구 사본이 손상되었거나 형식이 다릅니다.";

pub(crate) fn enabled() -> bool {
    // Visual checks never read the developer's documents or create real drafts.
    #[cfg(feature = "visual-tests")]
    {
        std::env::var_os("FOLIO_CHECK_RECOVERY").is_some()
            && std::env::var_os("HOME")
                .map(PathBuf::from)
                .is_some_and(|home| {
                    home.starts_with(std::env::temp_dir())
                        && home
                            .file_name()
                            .is_some_and(|s| s.to_string_lossy().starts_with("folio-recovery-"))
                })
    }
    #[cfg(not(feature = "visual-tests"))]
    {
        !cfg!(test)
    }
}

fn directory() -> Result<PathBuf> {
    let path = history::directory()
        .context("사용자 폴더를 찾을 수 없습니다.")?
        .join("Recovery-v1");
    Ok(path)
}

#[derive(Serialize, Deserialize)]
struct Header {
    name: String,
    source: [u8; 32],
}

fn header(input: &mut impl BufRead) -> Result<Header> {
    let mut line = Vec::new();
    input
        .take(HEADER_LIMIT as u64)
        .read_until(b'\n', &mut line)?;
    ensure!(line.last() == Some(&b'\n'), BAD);
    let meta: Header = serde_json::from_slice(&line)?;
    ensure!(
        meta.name.len() <= 1024
            && !meta.name.contains(['/', '\\', '\0'])
            && !meta.name.chars().any(char::is_control),
        BAD
    );
    Ok(meta)
}

fn locked_source(journal: &Path) -> Result<File> {
    let path = journal.with_extension("source");
    ensure!(path.symlink_metadata()?.is_file(), BAD);
    let file = File::options().read(true).write(true).open(path)?;
    file.try_lock()
        .context("다른 창에서 이 복구 사본을 사용 중입니다.")?;
    Ok(file)
}

// Keep the lock for the full lifetime of the editor, including a restored tab.
pub(crate) struct Lease {
    journal: PathBuf,
    source: [u8; 32],
    _lock: File,
}
impl Lease {
    fn create(root: &Path, bytes: &[u8]) -> Result<Self> {
        ensure!(bytes.len() <= MAX_BYTES, BAD);
        let mut dir = fs::DirBuilder::new();
        dir.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            dir.mode(0o700);
        }
        dir.create(root)?;
        ensure!(root.symlink_metadata()?.is_dir(), BAD);
        let mut temp = Builder::new()
            .prefix("tab-")
            .rand_bytes(16)
            .suffix(".source")
            .tempfile_in(root)?;
        temp.as_file().try_lock()?;
        temp.write_all(bytes)?;
        temp.as_file().sync_data()?;
        let (file, path) = temp.keep()?;
        Ok(Self {
            journal: path.with_extension("edits"),
            source: Sha256::digest(bytes).into(),
            _lock: file,
        })
    }

    fn prepare(&self, snapshot: &Snapshot) -> Result<NamedTempFile> {
        let mut temp = NamedTempFile::new_in(self.journal.parent().unwrap())?;
        let meta = Header {
            name: snapshot.name.clone(),
            source: self.source,
        };
        let mut out = BufWriter::new(temp.as_file_mut());
        serde_json::to_writer(&mut out, &meta)?;
        out.write_all(b"\n")?;
        let edits: Vec<_> = snapshot
            .fields
            .iter()
            .map(|(i, value)| (*i, value.as_ref()))
            .collect();
        serde_json::to_writer(&mut out, &edits)?;
        out.flush()?;
        drop(out);
        ensure!(
            temp.as_file().metadata()?.len() <= JOURNAL_LIMIT as u64,
            BAD
        );
        temp.as_file().sync_data()?;
        Ok(temp)
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        // Also discard an unpublished base when a tab closed mid-write.
        if matches!(self.journal.try_exists(), Ok(false)) {
            let _ = fs::remove_file(self.journal.with_extension("source"));
        }
    }
}

#[derive(Clone)]
pub struct Candidate {
    journal: PathBuf,
    pub name: String,
}

pub enum Choice {
    Later,
    Deleted,
    Open(Box<Document>, Lease),
    Project(Project),
}

impl Candidate {
    fn list(root: &Path) -> Result<Vec<Self>> {
        ensure!(root.symlink_metadata()?.is_dir(), BAD);
        let mut items = vec![];
        for item in fs::read_dir(root)?.flatten() {
            let journal = item.path();
            if journal.extension().is_some_and(|s| s == "project") {
                if let Ok(project) = Project::restore(&journal) {
                    items.push((
                        project.path.metadata()?.modified()?,
                        Self {
                            journal,
                            name: project.name.clone(),
                        },
                    ));
                }
                continue;
            }
            if journal.extension().is_none_or(|s| s != "edits")
                || !item.file_type().is_ok_and(|t| t.is_file())
            {
                continue;
            }
            let Ok(_guard) = locked_source(&journal) else {
                continue;
            };
            let Ok(file) = File::open(&journal) else {
                continue;
            };
            if let Ok(meta) = header(&mut BufReader::new(file)) {
                items.push((
                    item.metadata()?.modified()?,
                    Self {
                        journal,
                        name: meta.name,
                    },
                ));
            }
        }
        items.sort_unstable_by_key(|(time, _)| std::cmp::Reverse(*time));
        Ok(items.into_iter().map(|(_, entry)| entry).collect())
    }

    fn open(&self) -> Result<Choice> {
        if self.journal.extension().is_some_and(|s| s == "project") {
            let project = Project::restore(&self.journal)?;
            ensure!(project.name == self.name, BAD);
            return Ok(Choice::Project(project));
        }
        let mut file = locked_source(&self.journal)?;
        let bytes = document::read(&self.journal, JOURNAL_LIMIT)?;
        let mut input = bytes.as_slice();
        let meta = header(&mut input)?;
        ensure!(meta.name == self.name, BAD);
        let mut original = Vec::new();
        (&mut file)
            .take(MAX_BYTES as u64 + 1)
            .read_to_end(&mut original)?;
        ensure!(
            original.len() <= MAX_BYTES
                && <[u8; 32]>::from(Sha256::digest(&original)) == meta.source,
            BAD
        );
        let edits: Vec<(usize, String)> = serde_json::from_slice(input)?;
        ensure!(
            (1..=MAX_FIELDS).contains(&edits.len()) && edits.windows(2).all(|p| p[0].0 < p[1].0),
            BAD
        );
        let mut doc = Document::decode(meta.name.into(), original.into())?;
        for (index, value) in edits {
            ensure!(doc.fields.get(index).is_some_and(|f| !f.read_only), BAD);
            doc.update(index, value);
        }
        ensure!(doc.dirty(), BAD);
        doc.path = None;
        if !doc.title.starts_with("복구본 ") {
            doc.title.insert_str(0, "복구본 ");
        }
        Ok(Choice::Open(
            Box::new(doc),
            Lease {
                journal: self.journal.clone(),
                source: meta.source,
                _lock: file,
            },
        ))
    }

    fn discard(&self) -> Result<Choice> {
        if self.journal.extension().is_some_and(|s| s == "project") {
            let project = Project::restore(&self.journal)?;
            ensure!(project.name == self.name, BAD);
            project.clear()?;
            return Ok(Choice::Deleted);
        }
        let _lock = locked_source(&self.journal)?;
        fs::remove_file(&self.journal)?;
        fs::remove_file(self.journal.with_extension("source"))?;
        Ok(Choice::Deleted)
    }

    pub fn choose(&self, w: &mut Window, cx: &mut App) -> Task<Result<Choice>> {
        let buttons = [
            PromptButton::ok("복구본 열기"),
            PromptButton::cancel("취소"),
            PromptButton::new("복구본 삭제"),
        ];
        let question = format!("‘{}’의 복구 사본을 열까요?", self.name);
        let detail = "복구본은 새 이름으로 저장됩니다. 삭제하면 저장하지 않은 변경 사항을 되돌릴 수 없습니다.";
        let answer = w.prompt(PromptLevel::Info, &question, Some(detail), &buttons, cx);
        let item = self.clone();
        cx.background_executor().spawn(async move {
            match answer.await {
                Ok(0) => item.open(),
                Ok(2) => item.discard(),
                _ => Ok(Choice::Later),
            }
        })
    }
}

pub fn discover<T: 'static>(cx: &mut Context<T>, get: fn(&mut T) -> &mut history::History) {
    if !enabled() {
        return;
    }
    let scan = cx.background_executor().spawn(async {
        directory()
            .and_then(|root| Candidate::list(&root))
            .unwrap_or_default()
    });
    cx.spawn(async move |this, cx| {
        let entries = scan.await;
        if !entries.is_empty() {
            let _ = this.update(cx, |desk, cx| {
                get(desk).drafts = entries;
                cx.notify();
            });
        }
    })
    .detach();
}

struct Snapshot {
    name: String,
    fields: Vec<(usize, Arc<str>)>,
}

impl Snapshot {
    fn capture(doc: &Document) -> Option<Self> {
        let fields: Vec<_> = doc.edits().map(|(i, value)| (i, value.clone())).collect();
        if fields.is_empty() {
            return None;
        }
        let mut name = doc.title.replace(['/', '\\', '\r', '\n', '\t'], "_");
        if name.len() > 1024
            || name.chars().any(char::is_control)
            || document::Kind::from_path(Path::new(&name)).ok() != Some(doc.kind)
        {
            name = format!("문서.{}", doc.kind.ext());
        }
        Some(Self { name, fields })
    }
}

#[derive(Default)]
struct State {
    lease: Option<Arc<Lease>>,
    pending: Option<Snapshot>,
    running: bool,
    retired: bool,
}

struct Page {
    original: Arc<[u8]>,
    state: Mutex<State>,
}

impl Page {
    fn new(doc: &Document, lease: Option<Lease>) -> Self {
        Self {
            original: doc.original.clone(),
            state: Mutex::new(State {
                lease: lease.map(Arc::new),
                ..State::default()
            }),
        }
    }

    fn flush(&self, root: &Path) -> Result<()> {
        let (lease, snapshot) = {
            let mut state = self.state.lock().unwrap();
            let Some(snapshot) = state.pending.take() else {
                return Ok(());
            };
            (state.lease.clone(), snapshot)
        };
        let lease = match lease {
            Some(lease) => lease,
            None => Arc::new(Lease::create(root, &self.original)?),
        };
        let temp = lease.prepare(&snapshot)?;
        // Serialization and all large writes happen outside the lock.
        // A save, undo or explicit discard racing this worker always wins.
        let mut state = self.state.lock().unwrap();
        if !state.retired {
            temp.persist(&lease.journal)?;
            state.lease = Some(lease);
        }
        Ok(())
    }

    fn clear(&self) {
        let mut state = self.state.lock().unwrap();
        state.retired = true;
        state.pending = None;
        if let Some(lease) = state.lease.take() {
            let _ = fs::remove_file(&lease.journal);
        }
    }
}

pub struct Draft {
    executor: BackgroundExecutor,
    page: Option<Arc<Page>>,
}

impl Draft {
    pub fn new(cx: &App) -> Self {
        Self {
            executor: cx.background_executor().clone(),
            page: None,
        }
    }
    pub fn attach(&mut self, doc: &Document, lease: Lease) {
        self.page = Some(Arc::new(Page::new(doc, Some(lease))));
    }
    pub fn clear(&mut self) {
        if let Some(page) = self.page.take() {
            page.clear()
        }
    }
    pub fn record(&mut self, doc: &Document) {
        if !doc.dirty() {
            self.clear();
            return;
        }
        if !enabled() {
            return;
        }
        if self
            .page
            .as_ref()
            .is_some_and(|p| !Arc::ptr_eq(&p.original, &doc.original))
        {
            self.clear();
        }
        let Some(snapshot) = Snapshot::capture(doc) else {
            self.clear();
            return;
        };
        let page = self
            .page
            .get_or_insert_with(|| Arc::new(Page::new(doc, None)))
            .clone();
        {
            let mut state = page.state.lock().unwrap();
            state.pending = Some(snapshot);
            if state.running {
                return;
            }
            state.running = true;
        }
        let executor = self.executor.clone();
        self.executor
            .spawn(async move {
                let Ok(root) = directory() else {
                    let mut state = page.state.lock().unwrap();
                    state.pending = None;
                    state.running = false;
                    return;
                };
                loop {
                    executor.timer(Duration::from_millis(1500)).await;
                    if let Err(err) = page.flush(&root) {
                        eprintln!("Folio 복구 사본을 기록할 수 없습니다. {err}");
                    }
                    let mut state = page.state.lock().unwrap();
                    if state.pending.is_none() {
                        state.running = false;
                        break;
                    }
                }
            })
            .detach();
    }
}

#[cfg(all(test, feature = "visual-tests"))]
pub(crate) fn test_entry(root: &Path, doc: &Document) -> Candidate {
    let page = Page::new(doc, None);
    page.state.lock().unwrap().pending = Snapshot::capture(doc);
    page.flush(root).unwrap();
    drop(page);
    Candidate::list(root).unwrap().pop().unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::Kind;

    fn checkpoint(doc: &Document, root: &Path) -> Result<Page> {
        let page = Page::new(doc, None);
        page.state.lock().unwrap().pending = Snapshot::capture(doc);
        page.flush(root)?;
        Ok(page)
    }

    #[test]
    fn live_tabs_are_exclusive_and_recovery_cannot_overwrite_the_original() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("autosave");
        let original = dir.path().join("한글 원본.md");
        fs::write(&original, "첫 줄\r\n마지막")?;
        let mut doc = Document::open(&original)?;
        doc.update(0, "첫 줄\n한글 수정본".into());
        let page = checkpoint(&doc, &root)?;
        assert!(Candidate::list(&root)?.is_empty());
        let before = page.state.lock().unwrap().lease.clone().unwrap();
        doc.update(0, "새 값\n한글".into());
        page.state.lock().unwrap().pending = Snapshot::capture(&doc);
        page.flush(&root)?;
        assert!(Arc::ptr_eq(
            &before,
            page.state.lock().unwrap().lease.as_ref().unwrap()
        ));
        drop(before);
        drop(page);
        fs::write(&original, "다른 앱에서 수정")?;
        let mut list = Candidate::list(&root)?;
        assert_eq!(list.len(), 1);
        let draft = list.remove(0);
        assert_eq!(draft.name, "한글 원본.md");
        let Choice::Open(copy, lease) = draft.open()? else {
            panic!()
        };
        assert!(copy.path.is_none() && copy.dirty());
        assert_eq!(copy.title, "복구본 한글 원본.md");
        assert_eq!(copy.bytes()?, doc.bytes()?);
        assert!(draft.open().is_err() && draft.discard().is_err());
        assert_eq!(fs::read_to_string(original)?, "다른 앱에서 수정");
        let restored = Page::new(&copy, Some(lease));
        restored.clear();
        assert_eq!(fs::read_dir(root)?.count(), 0);
        Ok(())
    }

    #[test]
    fn unsaved_packages_and_an_unencodable_edit_survive_a_restart() -> Result<()> {
        for kind in [
            Kind::Word,
            Kind::Hwpx,
            Kind::Slides,
            Kind::Sheet,
            Kind::Text,
        ] {
            let dir = tempfile::tempdir()?;
            let root = dir.path();
            let mut doc = if kind == Kind::Text {
                Document::decode("한글.txt".into(), Arc::from([0xc7, 0xd1, 0xb1, 0xdb]))?
            } else {
                Document::blank(kind, 2)?
            };
            let first = doc.fields.iter().position(|f| !f.read_only).unwrap();
            let value = "한글 수정 📝";
            doc.update(first, value.into());
            if kind == Kind::Text {
                assert!(doc.bytes().is_err())
            }
            drop(checkpoint(&doc, root)?);
            let draft = Candidate::list(root)?.pop().unwrap();
            let Choice::Open(copy, lease) = draft.open()? else {
                panic!()
            };
            assert_eq!(copy.kind, kind);
            assert_eq!(copy.original, doc.original);
            assert_eq!(copy.fields[first].value.as_ref(), value);
            drop(lease);
            draft.discard()?;
            assert_eq!(fs::read_dir(root)?.count(), 0);
        }
        Ok(())
    }

    #[test]
    fn cancelled_edits_do_not_reappear_and_corrupt_sources_are_rejected() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let mut doc = Document::blank(Kind::Markdown, 1)?;
        assert!(Snapshot::capture(&doc).is_none());
        doc.update(0, "도중에 닫기".into());
        let page = Page::new(&doc, None);
        page.state.lock().unwrap().pending = Snapshot::capture(&doc);
        page.clear();
        page.flush(root)?;
        assert_eq!(fs::read_dir(root)?.count(), 0);
        drop(checkpoint(&doc, root)?);
        let draft = Candidate::list(root)?.pop().unwrap();
        fs::write(draft.journal.with_extension("source"), "modified")?;
        assert!(draft.open().is_err());
        draft.discard()?;
        assert!(Candidate::list(root)?.is_empty());
        Ok(())
    }
}
