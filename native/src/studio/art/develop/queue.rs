//! Encode a snapshot on a background worker. An anonymous temporary file
//! stays private until Save. Closing the channel cancels before the next
//! decode or encode and drops partial bytes, even when the tab closes.
use super::*;
use std::{fs::File, io::Seek, sync::mpsc};

pub(super) enum Message {
    Progress(usize, usize),
    Done(Result<(File, usize, usize)>),
}
#[derive(Default)]
pub(super) enum Queue {
    #[default]
    Idle,
    Running(mpsc::Receiver<Message>, String),
    Ready(File, String, bool),
    Notice(String),
}
impl Queue {
    pub fn locked(&self) -> bool {
        matches!(self, Self::Running(..) | Self::Ready(..))
    }

    // GPUI stages an export before publishing it to its final destination.
    // A successful write alone therefore cannot authorize dropping this ZIP.
    pub fn event(&mut self, event: Event) -> Result<()> {
        match event {
            Event::Tick | Event::Visible(true) => self.poll(),
            Event::Action(id) if id == "batch-cancel" => self.cancel(),
            Event::Action(id) if id == "batch-reset" || id == "batch-keep" => {
                if let Self::Ready(_, _, confirm) = self {
                    *confirm = id == "batch-reset";
                }
            }
            Event::Action(id) if id == "batch-discard" => {
                if matches!(self, Self::Ready(_, _, true)) {
                    *self = Self::Idle;
                }
            }
            Event::Key(k) if k.key == "escape" && !k.ctrl && !k.alt => {
                if let Self::Ready(_, _, confirm) = self {
                    *confirm = false;
                } else {
                    self.cancel();
                }
            }
            Event::Pointer(_) | Event::Key(_) | Event::Visible(false) => {}
            _ => bail!("변환을 중단하거나 결과를 닫은 뒤 편집하세요."),
        }
        Ok(())
    }

    pub fn start(&mut self, album: &Album, batch: bool) -> Result<()> {
        ensure!(!self.locked(), "현재 변환 작업을 먼저 마치세요.");
        ensure!(
            album.photos.iter().any(|p| !batch || !p.skipped()),
            "내보낼 사진을 선택하세요."
        );
        let snapshot = album.clone();
        let (tx, rx) = mpsc::channel();
        std::thread::Builder::new()
            .name("photo-zip".into())
            .spawn(move || {
                let result = (|| {
                    let file = tempfile::tempfile()?;
                    let zip = archive::Writer::new(file.try_clone()?);
                    let (done, errors) = snapshot.export_batch(batch, None, zip, |n, total| {
                        tx.send(Message::Progress(n, total))
                            .map_err(|_| anyhow::anyhow!("변환을 중단했습니다."))
                    })?;
                    Ok((file, done, errors))
                })();
                let _ = tx.send(Message::Done(result));
            })?;
        *self = Self::Running(rx, "변환 준비 중".into());
        Ok(())
    }
    pub fn cancel(&mut self) {
        if matches!(self, Self::Running(..)) {
            *self = Self::Notice("변환을 중단했습니다.".into());
        }
    }
    pub fn poll(&mut self) {
        let Self::Running(rx, status) = self else {
            return;
        };
        loop {
            match rx.try_recv() {
                Ok(Message::Progress(n, total)) => {
                    *status = format!("{n} / {total}개 변환 중 · Esc 중단")
                }
                Ok(Message::Done(result)) => {
                    *self = match result {
                        Ok((file, n, 0)) => Self::Ready(file, format!("{n}개 변환 완료"), false),
                        Ok((file, n, e)) => Self::Ready(
                            file,
                            format!("{n}개 완료 · {e}개 실패 · errors.txt 참조"),
                            false,
                        ),
                        Err(e) => Self::Notice(e.to_string()),
                    };
                    return;
                }
                Err(mpsc::TryRecvError::Empty) => return,
                Err(_) => {
                    *self = Self::Notice("변환 작업이 중단되었습니다.".into());
                    return;
                }
            }
        }
    }
    pub fn controls(&self, view: &mut View) {
        match self {
            Self::Idle | Self::Notice(_) => {
                if let Self::Notice(s) = self {
                    view.side.push(Control::note(s));
                }
                view.toolbar.push(Control::button("batch-run", "일괄 변환"));
            }
            Self::Running(_, status) => {
                view.repaint_ms = Some(80);
                view.status.clone_from(status);
                view.toolbar
                    .push(Control::button("batch-cancel", "변환 중단"));
            }
            Self::Ready(_, status, confirm) => {
                view.status.clone_from(status);
                view.toolbar
                    .push(Control::export("zip", "ZIP으로 저장", "zip"));
                if *confirm {
                    view.toolbar.extend([
                        Control::button("batch-keep", "취소"),
                        Control::button("batch-discard", "결과 버리기 확인"),
                    ]);
                } else {
                    view.toolbar
                        .push(Control::button("batch-reset", "결과 닫기"));
                }
            }
        }
    }

    pub fn progress(&self, view: &mut View, size: Size) {
        self.controls(view);
        let detail = match self {
            Self::Running(..) => "작업을 중단하려면 Esc 또는 ‘변환 중단’을 누르세요.",
            Self::Ready(_, _, true) => "결과를 버리면 저장하지 않은 ZIP은 사라집니다.",
            _ => "ZIP을 저장한 뒤 ‘결과 닫기’를 눌러 편집을 계속하세요.",
        };
        let x = (size.w * 0.5 - 178.).max(12.);
        view.scene.text([x, size.h * 0.41], &view.status, 18., INK);
        view.scene
            .text([x, size.h * 0.41 + 38.], detail, 14., ACCENT);
        view.side.extend([
            Control::section("일괄 변환"),
            Control::note(&view.status),
            Control::note(detail),
        ]);
    }

    pub fn save(&mut self, path: &Path) -> Result<bool> {
        ensure!(
            !matches!(self, Self::Running(..)),
            "변환을 마친 다음 저장하세요."
        );
        if let Self::Notice(message) = self {
            bail!("{message}");
        }
        if let Self::Ready(file, _, confirm) = self {
            *confirm = false;
            file.rewind()?;
            std::io::copy(file, &mut File::create(path)?)?;
            return Ok(true);
        }
        Ok(false)
    }
}

impl Album {
    pub(super) fn export_batch(
        &self,
        batch: bool,
        current: Option<&(String, DynamicImage)>,
        mut zip: archive::Writer,
        mut progress: impl FnMut(usize, usize) -> Result<()>,
    ) -> Result<(usize, usize)> {
        let album = self;
        ensure!(!album.photos.is_empty(), "내보낼 사진을 먼저 추가하세요.");
        let included = album
            .photos
            .iter()
            .filter(|p| !batch || !p.skipped())
            .count();
        ensure!(included > 0, "내보낼 사진을 선택하세요.");

        let settings = &album.batch;
        let mut outputs = vec![];
        if batch {
            for &edge in &settings.sizes {
                let mut output = settings.clone();
                output.sizes.clear();
                output.width = edge;
                output.height = edge;
                let folder = if settings.sizes.len() == 1 {
                    String::new()
                } else if edge == 0 {
                    "원본/".into()
                } else {
                    format!("{edge}px/")
                };
                outputs.push((folder, output));
            }
        }
        if outputs.is_empty() {
            outputs.push((String::new(), settings.clone()));
        }
        let mut failed = vec![];
        let extension = if settings.format == "tiff16" {
            "tiff"
        } else {
            &settings.format
        };
        let total = included * outputs.len();
        let mut done = 0;
        for (index, photo) in album.photos.iter().enumerate() {
            if batch && photo.skipped() {
                continue;
            }
            progress(done, total)?;
            let source;
            let pixels = if let Some((key, current)) = current
                && key == &photo.key
            {
                current
            } else {
                source = match photo.decode() {
                    Ok(image) => image,
                    Err(e) if batch => {
                        failed.extend(
                            outputs
                                .iter()
                                .map(|(folder, _)| format!("{folder}{} · {e}", photo.name)),
                        );
                        done += outputs.len();
                        continue;
                    }
                    Err(e) => return Err(e),
                };
                &source
            };

            let stem = Path::new(&photo.name)
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy();
            let prefix = if settings.prefix.is_empty() {
                String::new()
            } else {
                archive::safe_name(&settings.prefix)
            };
            let mut leaf = format!("{}{:03}_{}", prefix, index + 1, archive::safe_name(&stem));
            // Leave room for the extension in a single portable ZIP name,
            // including long Korean file names measured as UTF-8 bytes.
            leaf.truncate(leaf.floor_char_boundary(248));
            if batch && settings.sidecars {
                zip.put(&format!("XMP/{leaf}.xmp"), photo.xmp().as_bytes(), false)?;
            }
            for (folder, output) in &outputs {
                progress(done, total)?;
                done += 1;
                let name = format!("{folder}{leaf}.{extension}");
                match photo.encoded(
                    pixels,
                    batch.then_some(output),
                    &settings.format,
                    settings.quality,
                ) {
                    Ok(data) => zip.put(&name, &data, false)?,
                    Err(e) if batch => failed.push(format!("{name} · {e}")),
                    Err(e) => return Err(e),
                }
            }
        }
        if let Some(error) = failed.first() {
            ensure!(failed.len() < included * outputs.len(), "{error}");
            zip.put("errors.txt", failed.join("\n").as_bytes(), false)?;
        }
        zip.finish()?;
        Ok((total - failed.len(), failed.len()))
    }
}
