use super::*;
use wordcraft_doc::{Document, StoryRef, props::Underline};
use wordcraft_engine::{Selection, Session, io};

fn configure_fonts() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        if let Some(bytes) = crate::tools::read_font(&crate::tools::font_path()) {
            wordcraft_fonts::FontDb::global().add_font(bytes);
        }
    });
}

#[cfg(target_os = "macos")]
pub(super) fn print(name: &str, bytes: &[u8]) -> Result<Vec<u8>> {
    configure_fonts();
    let doc = io::open_bytes(name, bytes).map_err(anyhow::Error::msg)?;
    io::save_bytes("print.pdf", &doc).map_err(anyhow::Error::msg)
}

pub(super) fn open(path: Option<&Path>) -> Result<Box<dyn Editor>> {
    if let Some(path) = path {
        return from_bytes(file_name(path)?, &read(path)?);
    }
    configure_fonts();
    Ok(Box::new(Word::new(Document::new())))
}

pub(super) fn from_bytes(name: &str, bytes: &[u8]) -> Result<Box<dyn Editor>> {
    configure_fonts();
    let doc = io::open_bytes(name, bytes).map_err(anyhow::Error::msg)?;
    Ok(Box::new(Word::new(doc)))
}

struct Word {
    session: Session,
    history: History,
    page: usize,
    zoom: f32,
    scale: f32,
    origin: Point,
    offset: Point,
    scroll_limit: Point,
    reveal: bool,
    selecting: bool,
    caret: Option<Rect>,
    cache: Raster,
    query: String,
    replace: String,
    focus: Option<String>,
}
impl Word {
    fn new(doc: Document) -> Self {
        Self {
            session: Session::new(doc),
            history: History::default(),
            page: 0,
            zoom: 1.,
            scale: 1.,
            origin: [0.; 2],
            offset: [0.; 2],
            scroll_limit: [0.; 2],
            reveal: true,
            selecting: false,
            caret: None,
            query: String::new(),
            replace: String::new(),
            focus: None,
            cache: Raster::default(),
        }
    }

    fn run(&mut self, id: &str, params: Value) -> Result<()> {
        let s = &mut self.session;
        let before = (s.rev(), s.undo_mark());
        s.run(id, &params).map_err(|e| anyhow::anyhow!("{e}"))?;
        if before.1 != s.undo_mark() {
            self.history.change();
        } else if before.0 != s.rev() {
            self.history.amend();
        }
        self.reveal = true;
        Ok(())
    }

    fn turn(&mut self, page: usize, bottom: bool) {
        let layout = self.session.layout();
        let next = page.min(layout.pages.len().saturating_sub(1));
        if self.page != next {
            self.offset = [0., if bottom { f32::MAX } else { 0. }];
            self.page = next;
            self.reveal = false;
            self.session.set_page_hint(next);
        }
    }

    fn zoom(&mut self, k: f32) {
        self.zoom = (self.zoom * k).clamp(0.45, 4.);
        self.reveal = true;
    }

    fn pointer(&mut self, p: Pointer) -> Result<()> {
        match p.phase {
            Phase::Wheel if p.ctrl => self.zoom((p.delta[1] * 0.004).exp()),
            Phase::Wheel => {
                if p.delta[1] < 0. && self.offset[1] >= self.scroll_limit[1] {
                    self.turn(self.page + 1, false);
                } else if p.delta[1] > 0. && self.offset[1] <= 0. {
                    self.turn(self.page.saturating_sub(1), true);
                } else {
                    for i in 0..2 {
                        self.offset[i] =
                            (self.offset[i] - p.delta[i]).clamp(0., self.scroll_limit[i]);
                    }
                }
            }
            Phase::Up => self.selecting = false,
            Phase::Down | Phase::Move
                if p.button == Button::Left && (p.phase == Phase::Down || self.selecting) =>
            {
                let x = (p.at[0] - self.origin[0]) / self.scale;
                let y = (p.at[1] - self.origin[1]) / self.scale;
                let layout = self.session.layout();
                if let Some(pos) = layout.hit(self.page, x, y, StoryRef::Body) {
                    let sel = if p.shift || self.selecting {
                        Selection {
                            anchor: self.session.sel.anchor.clone(),
                            focus: pos,
                        }
                    } else {
                        Selection::caret(pos)
                    };
                    if self.session.sel != sel {
                        self.session.set_selection(sel);
                    }
                    self.session.set_page_hint(self.page);
                    self.selecting = true;
                    self.reveal = true;
                    if p.clicks >= 3 {
                        self.run("select.paragraph", json!({}))?;
                    } else if p.clicks == 2 {
                        self.run("select.word", json!({}))?;
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn undo(&mut self, redo: bool) {
        let changed = if redo {
            self.session.redo()
        } else {
            self.session.undo()
        };
        if changed {
            self.history.step(redo);
            self.reveal = true;
        }
    }

    fn action(&mut self, id: &str) -> Result<()> {
        match id {
            "next" => self.turn(self.page + 1, false),
            "prev" => self.turn(self.page.saturating_sub(1), false),
            "fit" | "zoom.reset" => {
                self.zoom = 1.;
                self.offset = [0., 0.];
            }
            "zoom.in" => self.zoom(1.15),
            "zoom.out" => self.zoom(1. / 1.15),
            "undo" => self.undo(false),
            "redo" => self.undo(true),
            "find" => self.focus = Some("search".into()),
            "findNext" | "findPrev" | "replace" | "replaceAll" => {
                ensure!(!self.query.is_empty(), "찾을 내용을 입력하세요.");
                let action = if id == "findPrev" { "findPrevious" } else { id };
                self.run(
                    &format!("edit.{action}"),
                    json!({"text":self.query,"with":self.replace,"special":false}),
                )?;
            }
            "insert.table" => self.run(id, json!({"rows":3,"cols":3}))?,
            "format.bold"
            | "format.italic"
            | "format.underline"
            | "format.strikethrough"
            | "format.clear"
            | "para.normal"
            | "para.heading1"
            | "para.heading2"
            | "para.alignLeft"
            | "para.alignCenter"
            | "para.alignRight"
            | "para.justify"
            | "para.bullets"
            | "para.numbering"
            | "para.indent"
            | "para.outdent"
            | "table.insertRowBelow"
            | "table.insertColumnRight"
            | "table.deleteRow"
            | "table.deleteColumn"
            | "table.deleteTable"
            | "insert.pageBreak"
            | "insert.horizontalLine"
            | "insert.pageNumber"
            | "review.trackChanges"
            | "review.accept"
            | "review.reject"
            | "review.nextChange"
            | "select.all" => self.run(id, json!({}))?,
            _ => {}
        }
        Ok(())
    }

    fn key(&mut self, key: Key) -> Result<()> {
        let wide = key.ctrl || key.alt;
        let command = match key.key.as_str() {
            "a" if key.ctrl => "select.all",
            "b" if key.ctrl => "format.bold",
            "i" if key.ctrl => "format.italic",
            "u" if key.ctrl => "format.underline",
            "f" if key.ctrl => return self.action("find"),
            "backspace" if wide => "text.deleteWordBack",
            "delete" if wide => "text.deleteWordForward",
            "backspace" => "text.backspace",
            "delete" => "text.delete",
            "enter" if key.ctrl => "insert.pageBreak",
            "enter" if key.shift => "text.lineBreak",
            "enter" => "text.newParagraph",
            "tab" if key.shift => "text.backTab",
            "tab" => "text.tab",
            "left" if wide => "caret.wordLeft",
            "right" if wide => "caret.wordRight",
            "left" => "caret.left",
            "right" => "caret.right",
            "up" if wide => "caret.paraUp",
            "down" if wide => "caret.paraDown",
            "up" => "caret.up",
            "down" => "caret.down",
            "home" if wide => "caret.docStart",
            "end" if wide => "caret.docEnd",
            "home" => "caret.home",
            "end" => "caret.end",
            "pageup" => "caret.pageUp",
            "pagedown" => "caret.pageDown",
            "escape" => "select.collapse",
            _ => return Ok(()),
        };
        self.run(command, json!({"extend":key.shift}))
    }

    fn set(&mut self, id: &str, text: String) -> Result<()> {
        match id {
            "input" if !text.is_empty() => self.run(
                "text.insert",
                json!({"text":text,"paragraphs":text.contains('\n')}),
            )?,
            "size" => {
                let n = text.parse::<f32>()?;
                ensure!((1.0..=999.).contains(&n), "글자 크기를 확인하세요.");
                self.run("format.size", json!({"size":n}))?;
            }
            "font" => self.run("format.font", json!({"name":text,"eastAsia":text}))?,
            "color" => self.run(
                "format.color",
                json!({"color":text.trim_start_matches('#')}),
            )?,
            "page" => self.turn(text.parse::<usize>()?.saturating_sub(1), false),
            "search" => {
                self.query = text;
                if !self.query.is_empty() {
                    self.run("edit.find", json!({"text":self.query,"special":false}))?;
                }
            }
            "replacement" => self.replace = text,
            "comment" if !text.is_empty() => self.run("review.newComment", json!({"text":text}))?,
            _ => {}
        }
        Ok(())
    }

    fn controls(&self, scene: Scene, total: usize) -> View {
        use Control as C;
        let props = self.session.typing_props();
        let mut side = vec![
            C::section("글자"),
            C::field(
                "font",
                "글꼴",
                props.font.as_deref().unwrap_or("Folio Sans"),
            ),
            C::field("size", "크기 (pt)", props.size.unwrap_or(11.)),
            C::field("color", "색상 (HEX)", ""),
            C::button("format.strikethrough", "취소선"),
            C::button("format.clear", "서식 지우기"),
            C::section("문단"),
            C::button("para.heading1", "제목 1"),
            C::button("para.heading2", "제목 2"),
            C::button("para.normal", "본문"),
            C::button("para.justify", "양쪽 정렬"),
            C::button("para.bullets", "글머리 기호"),
            C::button("para.numbering", "번호 매기기"),
            C::button("para.indent", "들여쓰기"),
            C::button("para.outdent", "내어쓰기"),
            C::section("삽입"),
            C::button("insert.table", "표 3 × 3"),
            C::files("picture", "그림 넣기…", false),
            C::button("insert.pageBreak", "쪽 나누기"),
            C::button("insert.horizontalLine", "구분선"),
            C::button("insert.pageNumber", "쪽 번호"),
        ];
        if !self.session.sel.focus.path.parent().is_empty() {
            side.extend([
                C::section("표"),
                C::button("table.insertRowBelow", "아래에 행 추가"),
                C::button("table.insertColumnRight", "오른쪽에 열 추가"),
                C::button("table.deleteRow", "행 삭제"),
                C::button("table.deleteColumn", "열 삭제"),
                C::button("table.deleteTable", "표 삭제"),
            ]);
        }
        side.extend([
            C::section("찾기와 바꾸기"),
            C::field("search", "찾을 내용", &self.query),
            C::field("replacement", "바꿀 내용", &self.replace),
            C::button("findNext", "다음 찾기"),
            C::button("findPrev", "이전 찾기"),
            C::button("replace", "바꾸기"),
            C::button("replaceAll", "모두 바꾸기"),
            C::section("검토"),
            C::choice(
                "review.trackChanges",
                "변경 내용 추적",
                self.session.doc.settings.track_changes,
            ),
            C::button("review.nextChange", "다음 변경"),
            C::button("review.accept", "변경 적용"),
            C::button("review.reject", "변경 거절"),
            C::field("comment", "새 메모", ""),
            C::section("쪽"),
            C::field("page", "이동", self.page + 1),
            C::section("내보내기"),
            C::export("pdf", "PDF", "pdf"),
            C::export("odt", "OpenDocument", "odt"),
            C::export("rtf", "RTF", "rtf"),
            C::export("txt", "일반 텍스트", "txt"),
        ]);
        View {
            toolbar: vec![
                C::choice("format.bold", "굵게", props.bold.unwrap_or_default()),
                C::choice("format.italic", "기울임", props.italic.unwrap_or_default()),
                C::choice(
                    "format.underline",
                    "밑줄",
                    props.underline.unwrap_or_default() != Underline::None,
                ),
                C::Separator,
                C::button("para.alignLeft", "왼쪽"),
                C::button("para.alignCenter", "가운데"),
                C::button("para.alignRight", "오른쪽"),
                C::Separator,
                C::button("prev", "이전 쪽"),
                C::button("next", "다음 쪽"),
                C::button("fit", "쪽 너비"),
                C::button("find", "찾기"),
            ],
            side,
            scene,
            status: format!(
                "{} / {total}쪽    ·    {:.0}%    ·    DOCX",
                self.page + 1,
                self.zoom * 100.
            ),
            ..View::default()
        }
    }
}
impl Editor for Word {
    fn extension(&self) -> &'static str {
        "docx"
    }
    fn revision(&self) -> u64 {
        self.history.revision()
    }
    fn can_undo(&self) -> bool {
        self.session.can_undo()
    }
    fn can_redo(&self) -> bool {
        self.session.can_redo()
    }
    fn take_focus(&mut self) -> Option<String> {
        self.focus.take()
    }
    fn text_input(&self) -> Option<Rect> {
        self.caret
    }
    fn event(&mut self, event: Event) -> Result<()> {
        match event {
            Event::Value(id, text) => self.set(&id, text)?,
            Event::Action(id) => self.action(&id)?,
            Event::Key(key) => self.key(key)?,
            Event::Pointer(p) => self.pointer(p)?,
            Event::Undo => self.undo(false),
            Event::Redo => self.undo(true),
            Event::Files(_, paths) => {
                for path in paths {
                    let bytes = crate::document::read(&path, 32 * 1024 * 1024)?;
                    self.run(
                        "insert.picture",
                        json!({"data":gridcraft_engine::io::base64_encode(&bytes)}),
                    )?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    fn copy(&mut self, cut: bool) -> Result<Option<String>> {
        let text = self.session.selected_clipboard_text();
        if text.is_empty() {
            return Ok(None);
        }
        if cut {
            self.run("edit.cut", json!({}))?;
        }
        Ok(Some(text))
    }
    fn paste(&mut self, text: &str) -> Result<()> {
        if !text.is_empty() {
            self.run("edit.pasteText", json!({"text":text}))?;
        }
        Ok(())
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        let suffix = if format.is_empty() { "docx" } else { format };
        ensure!(
            matches!(suffix, "docx" | "pdf" | "odt" | "rtf" | "txt"),
            "지원하지 않는 문서 형식입니다."
        );
        let bytes = io::save_bytes(&format!("folio.{suffix}"), &self.session.doc)
            .map_err(anyhow::Error::msg)?;
        std::fs::write(path, bytes)?;
        if format.is_empty() {
            self.session.close_typing();
        }
        Ok(())
    }
    fn view(&mut self, size: Size) -> Result<View> {
        let layout = self.session.layout();
        let cursor = layout.caret_on(&self.session.sel.focus, self.page);
        if self.reveal
            && let Some(c) = cursor
        {
            self.page = c.page;
        }
        self.page = self.page.min(layout.pages.len().saturating_sub(1));
        let page = layout
            .pages
            .get(self.page)
            .context("문서 페이지를 열 수 없습니다.")?;
        let zoom = ((size.w - 48.) / page.w).clamp(0.1, 1.35) * self.zoom;
        let scale = raster_scale(page.w, page.h, zoom, size.scale)?;
        self.scale = zoom;
        let stamp = (self.session.rev(), self.page, scale.to_bits(), 0);
        let image = self.cache.get(stamp, || {
            let rgba =
                wordcraft_render::render_page(&self.session.doc, page, scale, &Default::default());
            image::RgbaImage::from_raw(rgba.width, rgba.height, rgba.to_straight())
                .context("문서 화면을 그릴 수 없습니다.")
        })?;
        let (width, height) = (page.w * zoom, page.h * zoom);
        let left = ((size.w - width) * 0.5).max(24.);
        self.scroll_limit = [
            (width + 48. - size.w).max(0.),
            (height + 48. - size.h).max(0.),
        ];
        if self.reveal
            && let Some(c) = cursor
        {
            for (i, point, space) in [(0, c.x, size.w), (1, c.top, size.h)] {
                let z = 24. + point * zoom;
                let pad = space.min(120.) * 0.4;
                self.offset[i] = self.offset[i].clamp(z - space + pad, z - pad);
            }
        }
        self.reveal = false;
        for i in 0..2 {
            self.offset[i] = self.offset[i].clamp(0., self.scroll_limit[i]);
        }
        let [x, y] = [left - self.offset[0], 24. - self.offset[1]];
        self.origin = [x, y];
        let mut scene = Scene::new(0xe5ebf3);
        scene.rect([x + 1., y + 2., width + 1., height + 1.], 0xcdd9e6);
        scene.image([x, y, width, height], image);
        if !self.session.sel.is_collapsed() {
            let sel = &self.session.sel;
            for (i, r) in
                layout.selection_rects(&self.session.doc, &sel.anchor, &sel.focus, self.page)
            {
                if i == self.page {
                    scene.tint(
                        [x + r.x * zoom, y + r.y * zoom, r.w * zoom, r.h * zoom],
                        0x257af0,
                        0.24,
                    );
                }
            }
        }
        let insertion = cursor.filter(|c| c.page == self.page).map(|c| {
            [
                x + c.x * zoom,
                y + c.top * zoom,
                (c.width * zoom).max(1.4),
                (c.height * zoom).max(1.4),
            ]
        });
        if let Some(r) = insertion
            && self.session.sel.is_collapsed()
        {
            scene.rect(r, 0x154f9f);
        }
        self.caret = Some(insertion.unwrap_or([x + 24., y + 24., 1., 16.]));
        Ok(self.controls(scene, layout.pages.len()))
    }
}
