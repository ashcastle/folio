//! Native GPUI spreadsheet. GridCraft owns typed cell entry, formula
//! dependencies, display formatting, undo, selection, tables and file I/O.
//! Commands come exclusively from this editor, never from workbook content.
use super::{History, file_name, read};
use crate::studio::api::*;
use anyhow::{Context, Result, bail, ensure};
use gridcraft_engine::core::{
    CellRef, MAX_CELL_CHARS, MAX_COLS, MAX_ROWS, RangeRef, col_to_letters,
};
use gridcraft_engine::{self as engine, DocState, Selection, Session, Trust, display, io};
use gridcraft_model::{self as model, Sheet, Workbook};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

mod canvas;
mod controls;
mod edit;
mod files;
mod input;
mod objects;
mod print_pdf;
mod ranges;
#[cfg(test)]
mod tests;

use canvas::Layout;
use controls::Panel;
use edit::Draft;
use input::Drag;

pub(super) fn open(path: Option<&Path>) -> Result<Box<dyn Editor>> {
    let tab = if let Some(p) = path {
        Tab::from_bytes(file_name(p)?.to_owned(), read(p)?)?
    } else {
        Tab::Active(Box::new(Grid::new()?))
    };
    Ok(Box::new(tab))
}

pub(super) fn print(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut tab = Tab::from_bytes("print.xlsx".to_owned(), bytes.to_vec())?;
    tab.ready()?.pdf("all")
}

enum Lock {
    Open(String, Vec<u8>),
    Modify(String, Box<Workbook>, Vec<String>),
}
enum Tab {
    Locked {
        data: Lock,
        prompt: bool,
        message: String,
    },
    Active(Box<Grid>),
}
impl Tab {
    fn ready(&mut self) -> Result<&mut Grid> {
        match self {
            Self::Active(g) => Ok(g),
            Self::Locked { .. } => bail!("먼저 통합 문서 암호를 입력하세요."),
        }
    }
}
impl Editor for Tab {
    fn extension(&self) -> &'static str {
        "xlsx"
    }
    fn can_replace_source(&self) -> bool {
        matches!(self,Self::Active(g) if g.replaceable)
    }
    fn revision(&self) -> u64 {
        match self {
            Self::Locked { .. } => 0,
            Self::Active(g) if g.draft.as_ref().is_some_and(|d| d.changed()) => {
                u64::MAX - g.input_serial
            }
            Self::Active(g) => g.history.revision(),
        }
    }
    fn can_undo(&self) -> bool {
        matches!(self,Self::Active(g) if g.draft.as_ref().is_some_and(|d|d.changed())||g.history.can_undo()&&!g.doc().undo.is_empty())
    }
    fn can_redo(&self) -> bool {
        matches!(self,Self::Active(g) if g.draft.is_none()&&g.history.can_redo()&&!g.doc().redo.is_empty())
    }
    fn take_focus(&mut self) -> Option<String> {
        match self {
            Self::Active(g) => g.focus.take(),
            Self::Locked { prompt, .. } => std::mem::take(prompt).then(|| "grid.password".into()),
        }
    }
    fn text_input(&self) -> Option<Rect> {
        match self {
            Self::Active(g) => g.caret,
            Self::Locked { .. } => None,
        }
    }
    fn copy(&mut self, cut: bool) -> Result<Option<String>> {
        self.ready()?.copy(cut)
    }
    fn paste(&mut self, text: &str) -> Result<()> {
        self.ready()?.paste(text)
    }
    fn event(&mut self, event: Event) -> Result<()> {
        match self {
            Self::Active(g) => g.event(event),
            Self::Locked { .. } => {
                if let Event::Value(id, secret) = event
                    && id == "grid.password"
                {
                    self.enter(&secret)?;
                }
                Ok(())
            }
        }
    }
    fn view(&mut self, size: Size) -> Result<View> {
        match self {
            Self::Active(g) => g.view(size),
            Self::Locked { message, .. } => {
                let mut scene = Scene::new(0xeaf0f4);
                scene.text([28., 38.], message.as_str(), 17., 0x20445a);
                scene.text(
                    [28., 76.],
                    "오른쪽에서 암호를 입력하고 Enter를 누르세요.",
                    14.,
                    0x50667c,
                );
                Ok(View {
                    scene,
                    status: message.clone(),
                    side: vec![
                        Control::section("통합 문서 열기"),
                        Control::field("grid.password", "암호", ""),
                    ],
                    ..View::default()
                })
            }
        }
    }
    fn autosave(&mut self, path: &Path) -> Result<bool> {
        let Self::Active(g) = self else {
            return Ok(false);
        };
        // A recovery snapshot must never write an unencrypted copy of a
        // password-protected workbook, or commit a partial IME/formula edit.
        if g.encrypted || g.draft.is_some() || g.drag.is_some() {
            return Ok(false);
        }
        g.write(path, "")?;
        Ok(true)
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        self.ready()?.write(path, format)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Object {
    kind: &'static str,
    id: u32,
}

struct Grid {
    session: Session,
    history: History,
    draft: Option<Draft>,
    input_serial: u64,
    drag: Option<Drag>,
    object: Option<Object>,
    caret: Option<Rect>,
    layout: Layout,
    cache: objects::Cache,
    stats: Option<(Vec<RangeRef>, String)>,
    format: engine::cf::CfCache,
    scroll: [f64; 2],
    zoom: f32,
    reveal: bool,
    tab_offset: usize,
    panel: Panel,
    focus: Option<String>,
    note: String,
    warnings: Vec<String>,
    encrypted: bool,
    replaceable: bool,
    name_filter: String,
    name_page: usize,
    query: String,
    replace: String,
    headers: bool,
    pivot: controls::Pivot,
    chart_title: String,
}

impl Grid {
    fn new() -> Result<Self> {
        let mut session = Session::new();
        session.new_workbook();
        Self::init(session, vec![], false, true)
    }
    fn init(
        mut session: Session,
        warnings: Vec<String>,
        encrypted: bool,
        replaceable: bool,
    ) -> Result<Self> {
        let doc = session.doc_mut()?;
        // Never enable macros on an imported document, on an untrusted paste,
        // or following an undo. No external paths are passed to the engine.
        doc.trust = Trust::FromFile;
        doc.scripts_trusted = false;
        let sheet = doc.wb.active().context("표시할 시트가 없습니다.")?;
        let zoom = f32::from(sheet.zoom.clamp(10, 400)) / 100.;
        let mut g = Self {
            session,
            history: History::default(),
            draft: None,
            input_serial: 0,
            drag: None,
            object: None,
            caret: None,
            layout: Layout::default(),
            cache: Default::default(),
            stats: None,
            format: engine::cf::CfCache::new(),
            scroll: [0.; 2],
            zoom,
            reveal: true,
            tab_offset: 0,
            panel: Panel::default(),
            focus: None,
            note: String::new(),
            warnings,
            encrypted,
            replaceable,
            name_filter: String::new(),
            name_page: 0,
            query: String::new(),
            replace: String::new(),
            headers: true,
            pivot: Default::default(),
            chart_title: String::new(),
        };
        g.reset_view();
        Ok(g)
    }
    fn doc(&self) -> &DocState {
        // The tab has exactly one document. No file/window commands can close it.
        self.session.active().expect("active spreadsheet")
    }
    fn book(&self) -> &Workbook {
        &self.doc().wb
    }
    fn sheet(&self) -> &Sheet {
        &self.book().sheets[self.doc().sheet_index()]
    }
    fn selection(&self) -> &Selection {
        &self.doc().selection
    }
    fn cell(&self) -> CellRef {
        self.selection().active
    }
    fn range(&self) -> RangeRef {
        self.selection().current()
    }
    // Stored names use A1 as the origin. defineName takes active-cell coordinates.
    fn name_reference(&self, formula: &str) -> String {
        use engine::formula::{adjust, parse_name, print};
        if let Ok(expr) = parse_name(formula)
            && adjust::has_relative_refs(&expr)
        {
            let at = self.selection().active;
            return print(&adjust::shift_relative_wrapping(
                expr,
                at.row as i64,
                at.col as i64,
            ));
        }
        formula.to_owned()
    }
    fn raw(&self) -> String {
        if display::formula_hidden(self.book(), self.sheet(), self.cell()) {
            return String::new();
        }
        display::edit_text(self.book(), self.sheet(), self.cell())
    }
    fn reset_view(&mut self) {
        let s = self.sheet();
        let top = s.view_top_left;
        let zoom = f32::from(s.zoom.clamp(10, 400)) / 100.;
        let pos = [s.col_left(top.col), s.row_top(top.row)];
        self.zoom = zoom;
        self.scroll = pos;
        self.reveal = true;
        self.tab_offset = self.doc().sheet_index().saturating_sub(1);
        self.object = None;
        self.pivot = Default::default();
    }
    fn refresh(&mut self) {
        self.format = engine::cf::CfCache::new();
        self.cache = Default::default();
        self.stats = None;
        self.layout.invalidate();
        self.reveal = true;
    }
    fn run(&mut self, command: &'static str, params: Value) -> Result<Value> {
        let _sandbox = io::ScriptSandbox::enter();
        let before = self.doc().revision;
        let sheet = self.sheet().uid.get();
        // The only identifiers passed here are constants in the native UI.
        // In-memory export and import do not need a script or file grant.
        let output = self.session.execute_headless(command, params);
        self.session.journal.clear();
        if self.doc().revision != before {
            match command {
                "edit.undo" => self.history.step(false),
                "edit.redo" => self.history.step(true),
                _ => self.history.change(),
            }
            self.refresh();
        }
        if self.sheet().uid.get() != sheet {
            self.reset_view();
            self.refresh()
        }
        Ok(output?)
    }
    fn history(&mut self, redo: bool) -> Result<()> {
        self.drag = None;
        self.object = None;
        if self.draft.take().is_some_and(|d| d.changed()) {
            return Ok(());
        }
        if redo && !self.doc().redo.is_empty() {
            self.run("edit.redo", json!({}))?;
        }
        if !redo && !self.doc().undo.is_empty() {
            self.run("edit.undo", json!({}))?;
        }
        Ok(())
    }
    fn event(&mut self, event: Event) -> Result<()> {
        if !matches!(event, Event::Visible(_) | Event::Tick | Event::Pointer(_)) {
            self.note.clear()
        }
        match event {
            Event::Undo => self.history(false)?,
            Event::Redo => self.history(true)?,
            Event::Action(id) => {
                self.commit()?;
                self.action(&id)?;
            }
            Event::Value(id, value) if id == "input" => self.type_text(&value)?,
            Event::Value(id, value) if id == "cell" => {
                self.set_cell(&value)?;
                self.draft = None;
            }
            Event::Value(id, value) => {
                self.commit()?;
                self.value(&id, &value)?;
            }
            Event::Files(id, paths) => {
                self.commit()?;
                self.files(&id, paths)?;
            }
            Event::Pointer(p) => self.pointer(p)?,
            Event::Key(key) => self.key(key)?,
            Event::Visible(false) => {
                self.drag = None;
            }
            Event::Visible(true) | Event::Tick => {}
        }
        Ok(())
    }
    fn view(&mut self, size: Size) -> Result<View> {
        self.arrange(size);
        let scene = self.paint()?;
        let (toolbar, side, status) = self.controls();
        Ok(View {
            toolbar,
            side,
            status,
            scene,
            repaint_ms: None,
        })
    }
}
