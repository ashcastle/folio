//! Native document model for the GPUI PDF tab. All parsing, rendering, editing,
//! printing and recovery stay on the tab worker. No document actions are run.
use crate::studio::api::*;
use anyhow::{Context, Result, bail, ensure};
use engine::{
    AddedContent, AddedText, DocId, Document, Edit, FieldValue, FormFieldKind, Markup,
    NewAnnotation, NewField, Session, Shape, Style, field_flags, print,
};
use pdfcraft_engine as engine;
use pdfcraft_render::{OpenError, PageInfo, PageRenderer, PageText, RenderRequest, RequestKind};
use std::{
    fs,
    io::Read,
    ops::Range,
    path::{Path, PathBuf},
    sync::Arc,
};

mod controls;
mod edit;
mod fields;
mod files;
mod input;
mod render;
#[cfg(test)]
mod tests;

const A4: [f64; 2] = [595.28, 841.89];
const KOREAN_FACE: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/.deps/folio-font/GothicA1-Regular.ttf"
));
const MAX_INPUT: u64 = 768 << 20;
const MAX_TEXT: usize = 131_072;
const MARGIN: f32 = 16.;

pub(super) fn open(path: Option<&Path>) -> Result<Box<dyn Editor>> {
    Ok(Box::new(Tab::open(path)?))
}

pub(super) fn print(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut session = session();
    let id = session.open("print.pdf", None, Arc::new(bytes.to_vec()), None)?;
    Pdf::new(session, id)?.print_bytes()
}

fn session() -> Session {
    // Set before parsing. Even document-open and XFA events stay disabled.
    let mut session = Session::new();
    session.set_javascript(false);
    session
}

struct Locked {
    name: String,
    bytes: Arc<Vec<u8>>,
    ask: bool,
    wrong: bool,
}

enum Tab {
    Locked(Locked),
    Open(Box<Pdf>),
}

impl Tab {
    fn open(path: Option<&Path>) -> Result<Self> {
        let mut session = session();
        let id = if let Some(path) = path {
            let (name, bytes) = files::read(path)?;
            match session.open(&name, None, bytes.clone(), None) {
                Ok(id) => id,
                Err(OpenError::NeedsPassword | OpenError::WrongPassword) => {
                    return Ok(Self::Locked(Locked {
                        name,
                        bytes,
                        ask: true,
                        wrong: false,
                    }));
                }
                Err(e) => return Err(e).context("PDF를 열 수 없습니다."),
            }
        } else {
            let bytes = session.create_blank(A4[0], A4[1], 1)?;
            session.open_new("새 문서.pdf", bytes)?
        };
        Ok(Self::Open(Box::new(Pdf::new(session, id)?)))
    }
    fn ready(&mut self) -> Result<&mut Pdf> {
        match self {
            Self::Open(p) => Ok(p),
            Self::Locked(_) => bail!("먼저 문서 암호를 입력하세요."),
        }
    }
}

impl Editor for Tab {
    fn extension(&self) -> &'static str {
        "pdf"
    }
    fn can_replace_source(&self) -> bool {
        matches!(self,Self::Open(pdf) if pdf.doc().editable() && !pdf.doc().is_signed() && !pdf.doc().info.encrypted)
    }
    fn revision(&self) -> u64 {
        match self {
            Self::Locked(_) => 0,
            Self::Open(p) => p.revision,
        }
    }
    fn can_undo(&self) -> bool {
        matches!(self,Self::Open(p) if p.doc().can_undo().is_some())
    }
    fn can_redo(&self) -> bool {
        matches!(self,Self::Open(p) if p.doc().can_redo().is_some())
    }

    fn event(&mut self, event: Event) -> Result<()> {
        match self {
            Self::Locked(l) => {
                if let Event::Value(id, password) = event
                    && id == "pdf.password"
                {
                    let mut ses = session();
                    match ses.open(&l.name, None, l.bytes.clone(), Some(&password)) {
                        Ok(id) => *self = Self::Open(Box::new(Pdf::new(ses, id)?)),
                        Err(OpenError::NeedsPassword | OpenError::WrongPassword) => {
                            l.wrong = true;
                            l.ask = true;
                        }
                        Err(e) => return Err(e).context("PDF를 열 수 없습니다."),
                    }
                }
                Ok(())
            }
            Self::Open(p) => p.event(event),
        }
    }
    fn take_focus(&mut self) -> Option<String> {
        match self {
            Self::Locked(l) => std::mem::take(&mut l.ask).then(|| "pdf.password".to_owned()),
            Self::Open(p) => p.focus.take(),
        }
    }
    fn view(&mut self, size: Size) -> Result<View> {
        match self {
            Self::Open(p) => p.view(size),
            Self::Locked(l) => {
                let message = if l.wrong {
                    "암호를 확인한 후 다시 입력하세요."
                } else {
                    "암호로 보호된 문서입니다."
                };
                let mut scene = Scene::new(0xe7ebf2);
                scene.text([24., 32.], message, 17., 0x27354d);
                scene.text(
                    [24., 68.],
                    "오른쪽에서 암호를 입력하고 Enter를 누르세요.",
                    14.,
                    0x526681,
                );
                Ok(View {
                    scene,
                    side: vec![
                        Control::section("문서 열기"),
                        Control::note(message),
                        Control::field("pdf.password", "암호", ""),
                    ],
                    status: message.into(),
                    ..View::default()
                })
            }
        }
    }
    fn copy(&mut self, cut: bool) -> Result<Option<String>> {
        self.ready()?.copy(cut)
    }
    fn paste(&mut self, text: &str) -> Result<()> {
        self.ready()?.paste(text)
    }
    fn autosave(&mut self, path: &Path) -> Result<bool> {
        if !matches!(self,Self::Open(p) if p.drag.is_none()) {
            return Ok(false);
        }
        self.write(path, "")?;
        Ok(true)
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        self.ready()?.write(path, format)
    }
}

#[derive(Default, Clone, Copy, PartialEq, Eq, Debug)]
enum Tool {
    #[default]
    Select,
    Hand,
    Text,
    Edit,
    Note,
    Highlight,
    Underline,
    Strike,
    Ink,
    Rectangle,
    Oval,
    Arrow,
    Stamp,
    Field,
    Check,
}
#[derive(Clone, Copy, PartialEq)]
enum Stamp {
    Stock(engine::StampKind),
    Custom(usize),
}

#[derive(Default, Clone, Copy, PartialEq, Debug)]
enum Zoom {
    #[default]
    Page,
    Width,
    Custom(f32),
}

#[derive(Clone, Debug)]
enum Selection {
    Text(Range<usize>),
    Comment(usize),
    Object(usize),
    Picture(usize, Rect, bool),
    Line(usize, String, Rect),
    Field(usize, usize),
    Insert(Rect),
}
#[derive(Debug)]
enum Drag {
    Pan(Point),
    Select(usize),
    Draw(Vec<Point>),
    Move(Point, Point),
}

#[derive(Default)]
struct Search {
    query: String,
    case: bool,
    whole: bool,
    hits: Vec<(usize, Range<usize>)>,
    current: Option<usize>,
    scan: Option<usize>,
    skipped: usize,
}

struct Pdf {
    session: Session,
    id: DocId,
    page: usize,
    revision: u64,
    next_revision: u64,
    undo: Vec<(u64, usize)>,
    redo: Vec<(u64, usize)>,
    viewport: render::Viewport,
    cache: render::Cache,
    zoom: Zoom,
    scroll: Point,
    wheel: f32,
    tool: Tool,
    selected: Option<Selection>,
    picture: Option<engine::ObjectClipboard>,
    // User-supplied seals are private to this document tab. Only a placed
    // annotation is embedded when saving, never the entire collection.
    stamps: Vec<engine::MarkFile>,
    stamp: Stamp,
    drag: Option<Drag>,
    search: Search,
    focus: Option<String>,
    color: Color,
    marker: Color,
    weight: f64,
    size: f64,
    author: String,
    pages: String,
    compare: Option<DocId>,
    differences: Vec<Rect>,
    message: String,
    forms: bool,
    panel: controls::Panel,
    export_dpi: u32,
}

impl Pdf {
    fn new(session: Session, id: DocId) -> Result<Self> {
        let doc = session.get(id).context("문서를 찾을 수 없습니다.")?;
        ensure!(!doc.info.pages.is_empty(), "빈 PDF입니다.");
        let page = doc
            .info
            .open_dest
            .as_ref()
            .map(|(p, _)| *p)
            .unwrap_or(0)
            .min(doc.info.pages.len() - 1);
        let message = if doc.info.has_javascript {
            "문서 안의 스크립트는 실행하지 않습니다.".into()
        } else if doc.is_signed() {
            "서명된 문서입니다. 변경사항은 새 파일에 저장하세요.".into()
        } else if !doc.editable() {
            "읽기 전용 문서".into()
        } else {
            String::new()
        };
        Ok(Self {
            session,
            id,
            page,
            revision: 0,
            next_revision: 1,
            undo: vec![],
            redo: vec![],
            viewport: Default::default(),
            cache: Default::default(),
            zoom: Zoom::Page,
            scroll: [0.; 2],
            wheel: 0.,
            tool: Tool::Select,
            selected: None,
            picture: None,
            stamps: vec![],
            stamp: Stamp::Stock(engine::StampKind::Approved),
            drag: None,
            search: Default::default(),
            focus: None,
            color: 0x264572,
            marker: 0xffda42,
            weight: 2.,
            size: 16.,
            author: String::new(),
            pages: String::new(),
            compare: None,
            differences: vec![],
            message,
            forms: true,
            panel: Default::default(),
            export_dpi: 144,
        })
    }
    fn doc(&self) -> &Document {
        // The active id is retained for the lifetime of the editor. Only a
        // secondary comparison document can be closed independently.
        self.session.get(self.id).expect("active PDF")
    }
    fn info(&self) -> &PageInfo {
        &self.doc().info.pages[self.page]
    }
    fn count(&self) -> usize {
        self.doc().info.pages.len()
    }
    fn goto(&mut self, to: usize) {
        self.page = to.min(self.count() - 1);
        self.scroll = [0.; 2];
        self.drag = None;
        self.selected = None;
        self.differences.clear();
        self.layout();
    }
    fn next_page(&mut self, delta: isize) {
        let page = self.page.saturating_add_signed(delta).min(self.count() - 1);
        if page != self.page {
            self.goto(page)
        }
    }
    fn invalidate(&mut self) {
        self.cache = Default::default();
        self.selected = None;
        self.drag = None;
        self.differences.clear();
        self.page = self.page.min(self.count() - 1);
        self.layout();
        self.search.restart();
    }
    fn apply(&mut self, edit: Edit) -> Result<()> {
        let before = self.doc().edit_generation();
        self.session.apply(self.id, edit)?;
        if before != self.doc().edit_generation() {
            self.changed();
        }
        Ok(())
    }
    fn changed(&mut self) {
        self.undo.push((self.revision, self.page));
        self.redo.clear();
        self.revision = self.next_revision;
        self.next_revision += 1;
        self.invalidate();
    }
    fn history(&mut self, redo: bool) -> Result<()> {
        let current = (self.revision, self.page);
        let dest = if redo && self.doc().can_redo().is_some() {
            self.session.redo(self.id)?;
            self.undo.push(current);
            self.redo.pop()
        } else if !redo && self.doc().can_undo().is_some() {
            self.session.undo(self.id)?;
            self.redo.push(current);
            self.undo.pop()
        } else {
            return Ok(());
        };
        (self.revision, self.page) = dest.unwrap_or_else(|| {
            self.next_revision += 1;
            (self.next_revision - 1, self.page)
        });
        self.invalidate();
        Ok(())
    }
    fn event(&mut self, event: Event) -> Result<()> {
        if !matches!(event, Event::Tick | Event::Pointer(_) | Event::Visible(_)) {
            self.message.clear();
        }
        match event {
            Event::Action(id) => self.action(&id)?,
            Event::Value(id, value) => self.value(&id, &value)?,
            Event::Files(id, paths) => self.files(&id, paths)?,
            Event::Pointer(p) => self.pointer(p)?,
            Event::Key(key) => self.key(key)?,
            Event::Tick => self.search_more()?,
            Event::Visible(false) => self.drag = None,
            Event::Visible(true) => {}
            Event::Undo => self.history(false)?,
            Event::Redo => self.history(true)?,
        }
        Ok(())
    }
}
