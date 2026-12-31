use super::*;
use image::{DynamicImage, ImageFormat};

/// Only paths selected by the host enter here. PDF links, launch actions and
/// attachment file names are never treated as paths.
pub(super) fn read(path: &Path) -> Result<(String, Arc<Vec<u8>>)> {
    let file = fs::File::open(path)?;
    let stat = file.metadata()?;
    ensure!(
        stat.is_file() && stat.len() <= MAX_INPUT,
        "768MB 이하의 일반 파일을 선택하세요."
    );
    let mut bytes = Vec::with_capacity(stat.len() as usize);
    file.take(MAX_INPUT + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= MAX_INPUT, "파일이 너무 큽니다.");
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    Ok((name, Arc::new(bytes)))
}

impl Pdf {
    pub(super) fn pages(&self) -> Result<Vec<usize>> {
        let text = self.pages.trim();
        if text.is_empty() {
            return Ok(vec![self.page]);
        }
        let labels = self
            .doc()
            .info
            .pages
            .iter()
            .map(|p| p.label.clone())
            .collect::<Vec<_>>();
        let pages =
            print::select_pages(self.count(), Some(text), &labels, print::Subset::All, false)
                .context("예시와 같이 쪽 범위를 입력하세요. 1-3, 5")?;
        ensure!(!pages.is_empty(), "쪽 범위가 비었습니다.");
        Ok(pages)
    }

    fn merge(&mut self, paths: Vec<PathBuf>) -> Result<()> {
        ensure!(paths.len() <= 128, "한 번에 128개까지 추가할 수 있습니다.");
        let mut total = 0u64;
        let mut edits = vec![];
        let first = self.page + 1;
        let mut at = first;
        for p in paths {
            total = total.saturating_add(fs::metadata(&p)?.len());
            ensure!(total <= MAX_INPUT, "파일 합계가 768MB를 넘습니다.");
            let (name, bytes) = read(&p)?;
            // Only native file conversion. Never invoke a service or external
            // application to handle an Office document from a PDF import.
            let (count, bytes) = self.session.insert_source_inline(self.id, &name, &bytes)?;
            edits.push(Edit::InsertPagesFrom {
                name,
                bytes,
                pages: None,
                at,
                field_conflicts: engine::FieldConflicts::Rename,
            });
            at += count;
        }
        self.apply(Edit::Batch {
            label: "파일 병합".into(),
            edits,
        })?;
        self.goto(first);
        self.message = format!("{}쪽을 추가했습니다.", at - first);
        Ok(())
    }
    pub(super) fn files(&mut self, id: &str, paths: Vec<PathBuf>) -> Result<()> {
        let Some(first) = paths.first() else {
            return Ok(());
        };
        match id {
            "merge" | "drop" => self.merge(paths),
            "stamp-import" => {
                ensure!(self.doc().editable(), "도장을 찍을 수 없는 문서입니다.");
                let total = self
                    .stamps
                    .iter()
                    .map(|f| f.bytes.len() as u64)
                    .sum::<u64>();
                ensure!(
                    self.stamps.len() < 20
                        && first.metadata()?.len() <= (32u64 << 20).saturating_sub(total),
                    "이 탭의 인감은 최대 20개, 합계 32MB입니다."
                );
                let (name, bytes) = read(first)?;
                let (w, h) =
                    engine::image_dimensions(&bytes).context("인감 이미지 파일을 선택하세요.")?;
                ensure!(
                    u64::from(w) * u64::from(h) <= 16_777_216,
                    "인감 이미지가 너무 큽니다."
                );
                let i = self.stamps.len();
                self.stamps.push(engine::MarkFile {
                    name,
                    bytes,
                    page: 0,
                });
                self.action(&format!("seal:{i}"))
            }
            "image-replace" => {
                let (name, bytes) = read(first)?;
                match self.selected {
                    Some(Selection::Picture(_, _, false)) => {
                        self.image_edit(engine::ImageEdit::Replace { name, bytes })
                    }
                    Some(Selection::Object(index))
                        if matches!(self.object(index), Some(AddedContent::Image(_))) =>
                    {
                        self.apply(Edit::ReplaceImage {
                            page: self.page,
                            index,
                            name,
                            bytes,
                        })?;
                        self.selected = Some(Selection::Object(index));
                        Ok(())
                    }
                    _ => bail!("교체할 이미지를 선택하세요."),
                }
            }
            "image" => {
                let (name, bytes) = read(first)?;
                self.apply(Edit::AddImage {
                    page: self.page,
                    rect: None,
                    name,
                    bytes,
                })?;
                self.last_object();
                self.tool = Tool::Edit;
                Ok(())
            }
            "compare" => {
                self.doc().check_copying()?;
                let (name, bytes) = read(first)?;
                let other = self.session.open(name, None, bytes, None)?;
                if let Err(e) = self
                    .session
                    .get(other)
                    .context("비교 문서가 없습니다.")?
                    .check_copying()
                {
                    self.session.close(other);
                    return Err(e.into());
                }
                self.close_comparison();
                self.compare = Some(other);
                self.panel = controls::Panel::Compare;
                self.compare_page()
            }
            _ => bail!("가져오기 형식을 확인하세요."),
        }
    }
    pub(super) fn close_comparison(&mut self) {
        if let Some(id) = self.compare.take() {
            self.session.close(id)
        }
        self.differences.clear();
    }
    pub(super) fn compare_page(&mut self) -> Result<()> {
        let old = self.compare.context("비교할 PDF를 선택하세요.")?;
        self.differences.clear();
        let n = self
            .session
            .get(old)
            .context("비교 파일이 없습니다.")?
            .info
            .pages
            .len();
        if self.page >= n {
            self.message = "비교 문서에 이 쪽이 없습니다.".into();
            return Ok(());
        }
        let pages = [self.page];
        let visual = self
            .session
            .compare_visual_pages(old, self.id, 72., &pages)?;
        let text = self.session.compare_pages(old, self.id, &pages)?;
        if let Some(diff) = visual.first() {
            let regions: Vec<_> = diff.regions.iter().map(|&b| self.user_bounds(b)).collect();
            self.differences = regions;
            let score = diff
                .similarity
                .map(|v| format!(" · 유사도 {:.1}%", v * 100.))
                .unwrap_or_default();
            self.message = format!(
                "{}쪽 • 글 차이 {}건 · 이미지 차이 {}곳{score}",
                self.page + 1,
                text.changes.len(),
                self.differences.len()
            );
        }
        Ok(())
    }
    /// Export the same text-widget appearances as Save, including unsaved
    /// Korean form edits. Signed and protected documents always keep the
    /// original engine session and its permissions.
    fn with_appearances<T>(&self, export: impl FnOnce(&Session, DocId) -> Result<T>) -> Result<T> {
        let doc = self.doc();
        let bytes = self.field_appearances(doc.bytes.clone())?;
        if Arc::ptr_eq(&bytes, &doc.bytes) {
            return export(&self.session, self.id);
        }
        let mut prepared = session();
        let id = prepared.open("export.pdf", None, bytes, None)?;
        export(&prepared, id)
    }
    pub(super) fn print_bytes(&self) -> Result<Vec<u8>> {
        ensure!(self.doc().allows_printing(), "인쇄가 제한된 문서입니다.");
        let settings = print::Settings {
            pages: (0..self.count()).collect(),
            paper: (A4[0], A4[1]),
            content: if self.doc().comments_hidden() {
                print::Content::Document
            } else {
                print::Content::DocumentAndMarkups
            },
            ..Default::default()
        };
        self.with_appearances(|session, id| Ok(session.print_pdf(id, &settings)?))
    }
    pub(super) fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        match format {
            "" | "pdf" => {
                let bytes = self.field_appearances(self.session.save_bytes(self.id)?)?;
                self.session.check_save(self.id, &bytes)?;
                fs::write(path, &*bytes)?;
            }
            "print" => fs::write(path, self.print_bytes()?)?,
            "extract" => {
                let pages = self.pages()?;
                let bytes =
                    self.with_appearances(|session, id| Ok(session.extract(id, &pages)?))?;
                fs::write(path, &*bytes)?;
            }
            "report" => {
                self.doc().check_copying()?;
                let old = self.compare.context("비교할 PDF를 먼저 선택하세요.")?;
                fs::write(path, &*self.session.compare_report(old, self.id)?)?;
            }
            "reduced" => {
                let bytes = self.with_appearances(|session, id| {
                    let before = session.get(id).context("문서가 없습니다.")?.bytes.len();
                    let (bytes, _, _) = session.reduced_bytes(id)?;
                    // The engine validates the copy only when it gets smaller.
                    ensure!(
                        bytes.len() < before,
                        "더 이상 파일 크기를 줄일 수 없습니다."
                    );
                    Ok(bytes)
                })?;
                fs::write(path, &*bytes)?;
            }
            "xfdf" => {
                self.doc().check_copying()?;
                fs::write(
                    path,
                    self.session
                        .export_data(self.id, engine::DataFormat::Xfdf, true, true)?,
                )?;
            }
            "image-save" => {
                self.doc().check_copying()?;
                let Some(Selection::Picture(index, _, false)) = self.selected else {
                    bail!("저장할 이미지를 선택하세요.")
                };
                let (w, h, rgba) = self
                    .doc()
                    .page_image_rgba(self.page, index)
                    .map_err(anyhow::Error::msg)?;
                image::RgbaImage::from_raw(w, h, rgba)
                    .context("이미지 변환 오류")?
                    .save_with_format(path, ImageFormat::Png)?;
            }
            "png" | "jpg" => {
                self.doc().check_copying()?;
                let scale = self.export_dpi as f32 / 72.;
                let info = self.info();
                let px = info.width * info.height * scale * scale;
                ensure!(
                    px <= 35e6 && info.width.max(info.height) * scale <= pdfcraft_render::MAX_SIDE,
                    "해상도가 너무 높습니다. 내보낼 DPI를 낮추세요."
                );
                let image = self.raster(RenderRequest {
                    page: self.page,
                    scale,
                    ..Default::default()
                })?;
                if format == "jpg" {
                    DynamicImage::ImageRgba8((*image).clone())
                        .into_rgb8()
                        .save_with_format(path, ImageFormat::Jpeg)?;
                } else {
                    image.save_with_format(path, ImageFormat::Png)?;
                }
            }
            "txt" => {
                use std::io::Write;
                self.doc().check_copying()?;
                let mut out = std::io::BufWriter::new(fs::File::create(path)?);
                for p in 0..self.count() {
                    if p > 0 {
                        out.write_all(b"\n\x0c\n")?
                    }
                    out.write_all(self.page_text(p)?.plain_text().as_bytes())?;
                }
                out.flush()?;
            }
            _ => bail!("알 수 없는 PDF 내보내기 형식입니다."),
        }
        Ok(())
    }
}
