//! One serial owner for each model. Opening files, rendering large previews,
//! saving and snapshotting must never run on the GUI thread. No engine state
//! or GPU handle crosses threads, only immutable frames and input messages.
use super::{
    api::*,
    exchange::{self, CopyTo},
    pixels,
};
use crate::{
    home, recovery,
    storage::{self, Fingerprint},
};
use anyhow::{Context, Result, ensure};
use gpui::RenderImage;
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, Weak, mpsc},
    thread,
    time::{Duration, Instant},
};

pub enum Source {
    New,
    #[cfg(not(target_os = "macos"))]
    Legacy(crate::legacy::WordSnapshot),
    File(PathBuf),
    Copy(tempfile::TempPath),
    Recovery(recovery::Project),
}

pub struct Save {
    pub path: PathBuf,
    pub format: String,
    pub extension: String,
}
pub enum Request {
    Input(u64, Event),
    Resize(Size),
    Save(Save),
    PasteImage(u64, Vec<u8>),
    Copy(CopyTo, async_channel::Sender<Result<tempfile::TempPath>>),
    Print(async_channel::Sender<Result<Vec<u8>>>),
    Discard(Option<Arc<PathBuf>>),
}

// A GPUI close is queued behind any render already in progress. A second
// tab can reach the kernel before the first one has offered its cache.
// Bridge that gap without blocking GPUI or keeping any document alive.
struct Releasing(Mutex<Weak<PathBuf>>);
static RELEASING: Releasing = Releasing(Mutex::new(Weak::new()));

impl Releasing {
    fn mark(&self, path: &Path) -> Arc<PathBuf> {
        let ticket = Arc::new(path.to_owned());
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Arc::downgrade(&ticket);
        ticket
    }

    fn wait(&self, path: &Path, mut cancelled: impl FnMut() -> bool) -> Result<()> {
        let pending = self.0.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if pending.upgrade().as_deref().is_none_or(|p| p != path) {
            return Ok(());
        }
        let start = Instant::now();
        // A missed handoff is safe. Never wait indefinitely for an editor
        // that might still be processing an expensive operation.
        while pending.strong_count() != 0 && start.elapsed() < Duration::from_secs(3) {
            ensure!(!cancelled(), "3D 설계 열기 취소");
            thread::sleep(Duration::from_millis(8));
        }
        if std::env::var_os("FOLIO_PROFILE").is_some() {
            eprintln!(
                "Folio 3D previous tab released after {:?}, pending {}.",
                start.elapsed(),
                pending.strong_count()
            );
        }
        Ok(())
    }
}

impl Request {
    pub fn discard(solid: Option<&Path>) -> Self {
        Self::Discard(solid.map(|path| RELEASING.mark(path)))
    }
}
pub struct Frame {
    pub hover: bool,
    pub view: View,
    pub images: Vec<Arc<RenderImage>>,
}
pub struct State {
    pub frame: Option<Frame>,
    pub file: Option<PathBuf>,
    pub target: Option<PathBuf>,
    pub extension: &'static str,
    pub dirty: bool,
    pub export_warning: Option<&'static str>,
    pub undo: bool,
    pub redo: bool,
    pub processed: u64,
    pub message: Option<String>,
    pub clipboard: Option<String>,
    pub focus: Option<String>,
    pub caret: Option<Rect>,
    pub saved: Option<Result<PathBuf>>,
}
pub enum Reply {
    Preview(Frame, Option<f32>),
    Progress(String, Option<f32>),
    Changed(State),
}
pub type Replies = async_channel::Receiver<Result<Reply>>;
pub type Sender = mpsc::Sender<Request>;

pub fn start(id: &'static str, source: Source, size: Size) -> Result<(Sender, Replies)> {
    let (send, input) = mpsc::channel();
    // A slow or hidden window can't accumulate large rendered images.
    let (output, recv) = async_channel::bounded(2);
    thread::Builder::new()
        .name(format!("folio-{id}"))
        .stack_size(16 * 1024 * 1024)
        .spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let mut session = Session::open(id, source, size, &output)?;
                session.run(size, input, &output)
            }))
            .unwrap_or_else(|_| {
                Err(anyhow::anyhow!(
                    "작업을 중단했습니다. 복구 사본이 있으면 시작 화면에서 다시 열 수 있습니다."
                ))
            });
            if let Err(error) = result {
                let _ = output.send_blocking(Err(error));
            }
        })?;
    Ok((send, recv))
}

struct Target {
    path: PathBuf,
    fingerprint: Fingerprint,
}
struct Session {
    id: &'static str,
    editor: Box<dyn Editor>,
    // Drop after the editor, whose kernel publishes any pending cache.
    releasing: Option<Arc<PathBuf>>,
    file: Option<PathBuf>,
    target: Option<Target>,
    saved: Option<u64>,
    draft: Option<recovery::Project>,
    snapshot: Option<u64>,
    due: Option<Instant>,
    images: pixels::Cache,
    processed: u64,
}
fn has_extension(path: &Path, ext: &str) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case(ext))
}

impl Session {
    fn open(
        id: &'static str,
        source: Source,
        size: Size,
        output: &async_channel::Sender<Result<Reply>>,
    ) -> Result<Self> {
        ensure!(!output.is_closed(), "열기 취소");
        #[cfg(not(target_os = "macos"))]
        let mut legacy = None;
        let mut copy = None;
        let (file, draft) = match source {
            Source::Copy(path) => {
                copy = Some(path);
                (None, None)
            }
            #[cfg(not(target_os = "macos"))]
            Source::Legacy(bytes) => {
                let path = bytes.path().to_path_buf();
                legacy = Some(bytes);
                (Some(path), None)
            }
            Source::New => (None, None),
            Source::File(path) => (
                Some(path.canonicalize().context("파일의 위치를 확인하세요.")?),
                None,
            ),
            Source::Recovery(draft) => {
                ensure!(draft.id == id, "도구와 복구 형식이 다릅니다.");
                (None, Some(draft))
            }
        };
        let input = draft
            .as_ref()
            .map(|d| d.path.as_path())
            .or(file.as_deref())
            .or(copy.as_deref());
        let before = input.map(Path::symlink_metadata).transpose()?;
        ensure!(
            before.as_ref().is_none_or(|m| m.is_file()),
            "일반 파일을 선택하세요."
        );
        let open = || -> Result<Box<dyn Editor>> {
            if let ("solid", Some(path)) = (id, input) {
                RELEASING.wait(path, || output.is_closed())?;
                return super::solid::open_watched(path, size, |view, status, progress| {
                    if output.is_closed() {
                        return false;
                    }
                    if let Some(view) = view {
                        let images = pixels::Cache::default().prepare(&view.scene);
                        let _ = output.try_send(Ok(Reply::Preview(
                            Frame {
                                view,
                                images,
                                hover: false,
                            },
                            progress,
                        )));
                    } else if !status.is_empty() {
                        let _ = output.try_send(Ok(Reply::Progress(status, progress)));
                    }
                    true
                });
            }
            super::open(id, input, draft.is_some())
        };
        #[cfg(target_os = "macos")]
        let editor = open()?;
        #[cfg(not(target_os = "macos"))]
        let editor = if let Some(bytes) = legacy {
            super::office::legacy(bytes)?
        } else {
            open()?
        };
        // A tab closed during a synchronous import has no consumer. Skip the
        // source fingerprint and first render, even for codecs with no abort API.
        ensure!(!output.is_closed(), "열기 취소");
        let target = if let Some(path) = file
            .as_ref()
            .filter(|p| has_extension(p, editor.extension()) && editor.can_replace_source())
        {
            Some(Target {
                path: path.clone(),
                fingerprint: Fingerprint::read(path)?,
            })
        } else {
            None
        };
        if let Some((path, meta)) = input.zip(before.as_ref()) {
            storage::check_entry(path, meta)?;
        }
        ensure!(!output.is_closed(), "열기 취소");
        let saved = (draft.is_none() && copy.is_none()).then(|| editor.revision());
        let snapshot = draft.as_ref().map(|_| editor.revision());
        Ok(Self {
            id,
            editor,
            releasing: None,
            file,
            target,
            saved,
            draft,
            snapshot,
            due: None,
            images: Default::default(),
            processed: 0,
        })
    }
    fn dirty(&self) -> bool {
        self.saved != Some(self.editor.revision())
    }
    fn clear(&mut self) -> Result<()> {
        self.due = None;
        self.snapshot = None;
        if let Some(draft) = self.draft.take() {
            draft.clear()?;
        }
        Ok(())
    }
    fn schedule(&mut self) -> Result<()> {
        if !self.dirty() {
            return self.clear();
        }
        if self.snapshot == Some(self.editor.revision()) || !recovery::enabled() {
            self.due = None;
            return Ok(());
        }
        // Coalesce repeated edits and cap the delay even during a long session.
        let seconds = if matches!(
            self.id,
            "photo" | "light" | "batch" | "texture" | "material"
        ) {
            10
        } else {
            2
        };
        self.due
            .get_or_insert_with(|| Instant::now() + Duration::from_secs(seconds));
        Ok(())
    }
    fn autosave(&mut self) -> Result<()> {
        self.due = Some(Instant::now() + Duration::from_secs(15));
        let ext = self.editor.extension();
        if self.draft.is_none() {
            let name = self
                .file
                .as_deref()
                .and_then(Path::file_name)
                .and_then(|n| n.to_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("{}.{}", home::title(self.id), ext));
            self.draft = Some(recovery::Project::create(self.id, &name, ext)?);
        }
        if self
            .draft
            .as_ref()
            .unwrap()
            .snapshot(self.editor.as_mut())?
        {
            self.snapshot = Some(self.editor.revision());
            self.due = None;
        } else {
            self.due = Some(Instant::now() + Duration::from_secs(2));
        }
        Ok(())
    }

    fn save(&mut self, request: Save) -> Result<PathBuf> {
        let Save {
            path,
            format,
            extension,
        } = request;
        ensure!(
            has_extension(&path, &extension),
            ".{extension} 형식으로 저장하세요."
        );
        let parent = path
            .parent()
            .context("저장 폴더를 선택하세요.")?
            .canonicalize()?;
        let path = parent.join(path.file_name().context("이름을 입력하세요.")?);
        let project = format.is_empty();
        ensure!(
            !project || extension == self.editor.extension(),
            "프로젝트 확장자를 확인하세요."
        );
        let original = self.target.as_ref().filter(|t| project && t.path == path);
        // A new export, import or restored tab cannot replace an existing file.
        if original.is_none() {
            ensure!(
                !path.try_exists()?,
                "이미 있는 파일입니다. 다른 이름으로 저장하세요."
            );
        }
        let temp = tempfile::Builder::new()
            .prefix(".folio-")
            .suffix(&format!(".{extension}"))
            .tempfile_in(parent)?
            .into_temp_path();
        if project {
            ensure!(
                self.editor
                    .stage_project(&temp, ProjectWrite::Save(&path))?,
                "작업을 저장할 수 없습니다."
            );
        } else {
            self.editor.write(&temp, &format)?;
        }
        let meta = temp.symlink_metadata()?;
        ensure!(
            meta.is_file() && meta.len() > 0,
            "저장할 데이터가 없습니다."
        );
        let next = project.then(|| Fingerprint::read(&temp)).transpose()?;
        storage::commit(temp, &path, original.map(|o| o.fingerprint))?;
        if let Some(fingerprint) = next {
            self.target = Some(Target {
                path: path.clone(),
                fingerprint,
            });
            self.file = Some(path.clone());
            self.saved = Some(self.editor.revision());
        } else {
            self.editor.export_published(&format);
        }
        Ok(path)
    }

    fn frame(&mut self, size: Size) -> Result<Frame> {
        let view = self.editor.view(size)?;
        let images = self.images.prepare(&view.scene);
        Ok(Frame {
            view,
            images,
            hover: self.editor.wants_hover(),
        })
    }

    fn run(
        &mut self,
        mut size: Size,
        input: mpsc::Receiver<Request>,
        output: &async_channel::Sender<Result<Reply>>,
    ) -> Result<()> {
        let mut first = true;
        loop {
            let mut message = None;
            let mut saved = None;
            let mut clipboard = None;
            let mut draw = first;
            if let Some(due) = self.due
                && due <= Instant::now()
            {
                if let Err(e) = self.autosave() {
                    message = Some(format!("복구 사본을 만들 수 없습니다. {e}"));
                } else {
                    continue;
                }
            } else if !first {
                let request = match self.due {
                    None => input.recv().ok(),
                    Some(when) => {
                        match input.recv_timeout(when.saturating_duration_since(Instant::now())) {
                            Ok(request) => Some(request),
                            Err(mpsc::RecvTimeoutError::Timeout) => continue,
                            Err(mpsc::RecvTimeoutError::Disconnected) => None,
                        }
                    }
                };
                let Some(mut request) = request else {
                    break;
                };
                // Preserve all pen samples and ordering, but present at most one
                // frame per batch. Never let a subsequent event overtake a save.
                for batch in 0..64 {
                    match request {
                        Request::Print(send) => {
                            let result = (|| {
                                let temp = tempfile::Builder::new()
                                    .suffix(".pdf")
                                    .tempfile()?
                                    .into_temp_path();
                                let format = if self.editor.extension() == "pdf" {
                                    "print"
                                } else {
                                    "pdf"
                                };
                                self.editor.write(&temp, format)?;
                                let bytes = crate::document::read(&temp, 256 * 1024 * 1024)?;
                                ensure!(
                                    bytes.starts_with(b"%PDF-"),
                                    "이 도구는 인쇄용 PDF를 지원하지 않습니다."
                                );
                                Ok(bytes)
                            })();
                            let _ = send.try_send(result);
                        }
                        Request::Copy(target, reply) => {
                            let result = if Some(target) == CopyTo::for_tool(self.id) {
                                target.render(&mut *self.editor)
                            } else {
                                Err(anyhow::anyhow!("다른 도구로 보낼 수 없는 형식입니다."))
                            };
                            let _ = reply.try_send(result);
                        }
                        Request::PasteImage(serial, bytes) => {
                            self.processed = self.processed.max(serial);
                            draw = true;
                            if let Err(e) =
                                exchange::paste_bitmap(self.id, &mut *self.editor, bytes)
                            {
                                message = Some(format!("그림을 붙여넣지 못했습니다. {e:#}"));
                            }
                        }
                        Request::Discard(ticket) => {
                            self.releasing = ticket;
                            self.clear()?;
                            return Ok(());
                        }
                        Request::Resize(next) => {
                            draw |= size != next;
                            size = next;
                        }
                        Request::Input(serial, event) => {
                            self.processed = self.processed.max(serial);
                            draw |= !matches!(event, Event::Visible(false));
                            let result = match &event {
                                Event::Action(id)
                                    if matches!(
                                        id.as_str(),
                                        "clipboard.copy" | "clipboard.cut"
                                    ) =>
                                {
                                    self.editor
                                        .copy(id == "clipboard.cut")
                                        .map(|value| clipboard = value)
                                }
                                Event::Value(id, text) if id == "clipboard.paste" => {
                                    self.editor.paste(text)
                                }
                                _ => self.editor.event(event),
                            };
                            if let Err(e) = result {
                                message = Some(format!("{e:#}"));
                            }
                        }
                        Request::Save(req) => {
                            saved = Some(self.save(req));
                            draw = true;
                            break;
                        }
                    }
                    if batch == 63 {
                        break;
                    }
                    let Ok(next) = input.try_recv() else {
                        break;
                    };
                    request = next;
                }
                if let Err(e) = self.schedule() {
                    message = Some(format!("복구 사본을 정리할 수 없습니다. {e}"));
                }
            }
            let frame = if draw {
                match self.frame(size) {
                    Ok(frame) => Some(frame),
                    Err(e) if first => return Err(e),
                    Err(e) => {
                        message = Some(format!("{e:#}"));
                        None
                    }
                }
            } else {
                None
            };
            first = false;
            let result = State {
                frame,
                file: self.file.clone(),
                target: self.target.as_ref().map(|t| t.path.clone()),
                extension: self.editor.extension(),
                dirty: self.dirty(),
                export_warning: self.editor.export_warning(),
                undo: self.editor.can_undo(),
                redo: self.editor.can_redo(),
                processed: self.processed,
                message,
                saved,
                clipboard,
                focus: self.editor.take_focus(),
                caret: self.editor.text_input(),
            };
            if output.send_blocking(Ok(Reply::Changed(result))).is_err() {
                if let Some(Request::Discard(ticket)) = input
                    .try_iter()
                    .find(|request| matches!(request, Request::Discard(_)))
                {
                    self.releasing = ticket;
                    self.clear()?;
                }
                break;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_queued_close_only_holds_the_same_design_and_can_be_cancelled() -> Result<()> {
        let releasing = Releasing(Mutex::new(Weak::new()));
        let path = Path::new("조립품.solidcraft");
        let pending = releasing.mark(path);
        releasing.wait(Path::new("도면.solidcraft"), || panic!("unrelated"))?;
        assert!(releasing.wait(path, || true).is_err());
        let mut ticket = Some(pending);
        releasing.wait(path, || {
            assert!(ticket.take().is_some());
            false
        })?;
        assert!(ticket.is_none());
        releasing.wait(path, || panic!("stale close"))?;
        Ok(())
    }

    fn save(path: &Path, format: &str) -> Save {
        Save {
            path: path.to_owned(),
            format: format.to_owned(),
            extension: path.extension().unwrap().to_str().unwrap().to_owned(),
        }
    }

    #[test]
    fn a_saved_batch_keeps_its_zip_until_publication_succeeds() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("input.png");
        image::RgbaImage::from_pixel(20, 15, image::Rgba([32, 64, 185, 255])).save(&path)?;
        let size = Size {
            w: 640.,
            h: 480.,
            scale: 1.,
        };
        let (output, _receiver) = async_channel::bounded(2);
        let mut a = Session::open("batch", Source::New, size, &output)?;
        a.editor.event(Event::Files("import".into(), vec![path]))?;
        let project = dir.path().join("작업.fbatch");
        a.save(save(&project, ""))?;
        assert!(!a.dirty() && a.editor.export_warning().is_none());
        a.editor.event(Event::Action("batch-run".into()))?;
        assert!(a.editor.export_warning().is_some());
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while a.editor.view(size)?.repaint_ms.is_some() {
            ensure!(std::time::Instant::now() < deadline, "batch did not finish");
            std::thread::sleep(std::time::Duration::from_millis(5));
            a.editor.event(Event::Tick)?;
        }
        assert!(!a.dirty() && a.editor.export_warning().is_some());
        a.save(save(&project, ""))?;
        let zip = dir.path().join("작업.zip");
        std::fs::write(&zip, "existing")?;
        assert!(a.save(save(&zip, "zip")).is_err());
        assert_eq!(std::fs::read(&zip)?, b"existing");
        assert!(a.editor.export_warning().is_some());
        let output = dir.path().join("복사본.zip");
        a.save(save(&output, "zip"))?;
        assert!(!zip::ZipArchive::new(std::fs::File::open(output)?)?.is_empty());
        assert!(!a.dirty() && a.editor.export_warning().is_none());
        assert_eq!(a.file, Some(project.canonicalize()?));
        Ok(())
    }

    #[test]
    fn sending_a_copy_detaches_it_from_the_source_and_releases_the_intermediate_file() -> Result<()>
    {
        let dir = tempfile::tempdir()?;
        let original = dir.path().join("원본.ofani");
        let size = Size {
            w: 640.,
            h: 480.,
            scale: 1.,
        };
        let (output, _receiver) = async_channel::bounded(2);
        let mut a = Session::open("ani", Source::New, size, &output)?;
        a.editor.event(Event::Action("ellipse".into()))?;
        a.save(save(&original, ""))?;
        let bytes = std::fs::read(&original)?;
        let revision = a.editor.revision();
        let photo = CopyTo::for_tool(a.id).unwrap();
        let temp = photo.render(&mut *a.editor)?;
        let path = temp.to_path_buf();
        assert!(std::fs::read(&path)?.starts_with(b"\x89PNG"));
        assert!(!a.dirty());
        assert_eq!(a.editor.revision(), revision);
        let mut b = Session::open(photo.editor(), Source::Copy(temp), size, &output)?;
        assert!(!path.exists() && b.dirty() && b.target.is_none() && b.file.is_none());
        assert_eq!(b.id, "photo");
        let material = CopyTo::for_tool(b.id).unwrap();
        let temp = material.render(&mut *b.editor)?;
        let c = Session::open(material.editor(), Source::Copy(temp), size, &output)?;
        assert!(c.dirty() && c.target.is_none() && c.file.is_none());
        assert_eq!(c.id, "material");
        let photo_file = dir.path().join(format!("사본.{}", b.editor.extension()));
        b.save(save(&photo_file, ""))?;
        assert!(!b.dirty() && photo_file.is_file());
        assert_eq!(std::fs::read(original)?, bytes);
        assert!(c.dirty() && !a.dirty());
        Ok(())
    }

    #[test]
    fn project_exports_keep_save_point_and_external_writes_cannot_be_overwritten() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let project = dir.path().join("편집.ofani");
        let export = dir.path().join("미리보기.png");
        let size = Size {
            w: 800.,
            h: 600.,
            scale: 1.,
        };
        let (output, _receiver) = async_channel::bounded(2);
        let mut a = Session::open("ani", Source::New, size, &output)?;
        a.editor.event(Event::Action("ellipse".into()))?;
        assert!(a.dirty());
        a.save(save(&project, ""))?;
        assert!(!a.dirty());
        let mut b = Session::open("ani", Source::File(project.clone()), size, &output)?;
        a.editor.event(Event::Action("rect".into()))?;
        a.save(save(&export, "png"))?;
        assert!(a.dirty() && std::fs::read(&export)?.starts_with(b"\x89PNG"));
        assert!(a.save(save(&export, "png")).is_err());
        assert!(a.save(save(&project, "png")).is_err());
        a.save(save(&project, ""))?;
        let bytes = std::fs::read(&project)?;
        b.editor.event(Event::Action("star".into()))?;
        assert!(b.save(save(&project, "")).is_err());
        assert!(b.dirty() && !a.dirty());
        assert_eq!(bytes, std::fs::read(&project)?);
        let other = dir.path().join("다른 작업.ofani");
        b.save(save(&other, ""))?;
        assert!(!b.dirty());
        assert_ne!(bytes, std::fs::read(other)?);
        assert_eq!(std::fs::read_dir(dir.path())?.count(), 3);
        Ok(())
    }
}
