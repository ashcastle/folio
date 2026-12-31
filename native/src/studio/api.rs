//! Tool models live on a serial worker per tab. The desktop draws these controls,
//! text and primitives with GPUI, and owns file dialogs and atomic replacement.
use anyhow::Result;
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

pub type Point = [f32; 2];
pub type Rect = [f32; 4]; // x, y, width, height, in logical canvas pixels
pub type Color = u32; // 0xRRGGBB
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Size {
    pub w: f32,
    pub h: f32,
    pub scale: f32,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Button {
    Left,
    Right,
    Middle,
    None,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Phase {
    Down,
    Move,
    Up,
    Wheel,
}
#[derive(Clone, Copy, Debug)]
pub struct Pointer {
    pub phase: Phase,
    pub button: Button,
    pub at: Point,
    pub delta: Point, // pixels since last move, or wheel distance
    pub clicks: usize,
    pub ctrl: bool, // includes Command on macOS
    pub shift: bool,
    pub alt: bool,
}
#[derive(Clone, Debug)]
pub struct Key {
    pub key: String,
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
}
#[derive(Clone, Debug)]
pub enum Event {
    Action(String),
    Value(String, String),
    Files(String, Vec<PathBuf>),
    Pointer(Pointer),
    Key(Key),
    Undo,
    Redo,
    Tick,
    Visible(bool),
}
/// Both paths are logical names. Only the host publishes the staged bytes.
pub enum ProjectWrite<'a> {
    Save(&'a Path),
    Recovery(&'a Path),
}

pub trait Editor {
    /// Extension of a lossless editable project, without a leading period.
    fn extension(&self) -> &'static str;
    /// Unique edit revision, restored by undo. Navigation and selection are not edits.
    fn revision(&self) -> u64;
    fn event(&mut self, event: Event) -> Result<()>;
    fn view(&mut self, size: Size) -> Result<View>;
    /// Request unpressed mouse motion only for tools drawing a cursor or live preview.
    fn wants_hover(&self) -> bool {
        false
    }
    /// Write to a temporary file with the requested suffix. Empty format is a normal
    /// project save. A nonempty format is the id from Control::export.
    fn write(&mut self, path: &Path, format: &str) -> Result<()>;
    /// Work outside the project history can be lost even in a saved tab.
    fn export_warning(&self) -> Option<&'static str> {
        None
    }
    /// Called only after the host has committed the staged file to disk.
    fn export_published(&mut self, _format: &str) {}
    /// Editors that embed a file name must see the intended destination,
    /// while writing only the temporary file supplied by the host.
    fn stage_project(&mut self, temp: &Path, target: ProjectWrite<'_>) -> Result<bool> {
        match target {
            ProjectWrite::Recovery(_) => self.autosave(temp),
            ProjectWrite::Save(_) => {
                self.write(temp, "")?;
                Ok(true)
            }
        }
    }
    /// Clipboard access remains on the UI thread and requires a user action.
    fn copy(&mut self, _cut: bool) -> Result<Option<String>> {
        Ok(None)
    }
    fn paste(&mut self, _text: &str) -> Result<()> {
        Ok(())
    }
    /// Canvas-local insertion point, when the engine accepts committed IME text.
    /// Intermediate composition remains on the UI thread.
    fn text_input(&self) -> Option<Rect> {
        None
    }
    /// Optionally start editing an existing field after a canvas action.
    fn take_focus(&mut self) -> Option<String> {
        None
    }
    /// Destructive conversions and import-only formats must always Save As.
    fn can_replace_source(&self) -> bool {
        true
    }
    /// Recovery uses a private directory, with a new temporary filename for
    /// every snapshot. Return false to defer the snapshot (e.g. mid-drag).
    fn autosave(&mut self, path: &Path) -> Result<bool> {
        self.write(path, "")?;
        Ok(true)
    }
    fn can_undo(&self) -> bool {
        false
    }
    fn can_redo(&self) -> bool {
        false
    }
}
#[derive(Debug, Clone, Default)]
pub struct View {
    pub toolbar: Vec<Control>,
    pub side: Vec<Control>,
    pub scene: Scene,
    pub status: String,
    pub repaint_ms: Option<u64>,
}
#[derive(Debug, Clone)]
pub enum Control {
    Button {
        id: String,
        label: String,
        active: bool,
        /// Opens an inspector group. The button must remain labelled and
        /// restore the inspector when it was manually hidden.
        panel: bool,
    },
    Field {
        id: String,
        label: String,
        value: String,
    },
    Files {
        id: String,
        label: String,
        multiple: bool,
    },
    Export {
        id: String,
        label: String,
        ext: String,
    },
    Section(String),
    Note(String),
    Separator,
}
impl Control {
    pub fn button(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self::choice(id, label, false)
    }
    pub fn choice(id: impl Into<String>, label: impl Into<String>, active: bool) -> Self {
        Self::Button {
            id: id.into(),
            label: label.into(),
            active,
            panel: false,
        }
    }
    pub fn panel(id: impl Into<String>, label: impl Into<String>, active: bool) -> Self {
        Self::Button {
            id: id.into(),
            label: label.into(),
            active,
            panel: true,
        }
    }
    pub fn field(id: impl Into<String>, label: impl Into<String>, value: impl ToString) -> Self {
        Self::Field {
            id: id.into(),
            label: label.into(),
            value: value.to_string(),
        }
    }
    pub fn files(id: impl Into<String>, label: impl Into<String>, multiple: bool) -> Self {
        Self::Files {
            id: id.into(),
            label: label.into(),
            multiple,
        }
    }
    pub fn export(id: impl Into<String>, label: impl Into<String>, ext: impl Into<String>) -> Self {
        Self::Export {
            id: id.into(),
            label: label.into(),
            ext: ext.into(),
        }
    }
    pub fn section(label: impl Into<String>) -> Self {
        Self::Section(label.into())
    }
    pub fn note(text: impl Into<String>) -> Self {
        Self::Note(text.into())
    }
}
#[derive(Debug, Clone, Default)]
pub struct Scene {
    pub background: Color,
    pub marks: Vec<Mark>,
}
#[derive(Debug, Clone)]
pub enum Mark {
    Rect(Rect, Color),
    Tint(Rect, Color, f32),
    Path(Vec<Point>, f32, Color),
    Polygon(Vec<Point>, Color),
    Circle(Point, f32, Color),
    Text(Point, String, f32, Color),
    StyledText(Point, String, f32, Color, bool, bool, Rect),
    Image(Rect, Arc<image::RgbaImage>),
}
impl Scene {
    pub fn new(background: Color) -> Self {
        Self {
            background,
            marks: Vec::new(),
        }
    }
    pub fn rect(&mut self, r: Rect, c: Color) {
        self.marks.push(Mark::Rect(r, c))
    }
    pub fn tint(&mut self, r: Rect, c: Color, opacity: f32) {
        self.marks.push(Mark::Tint(r, c, opacity.clamp(0., 1.)));
    }
    pub fn outline(&mut self, [x, y, w, h]: Rect, width: f32, c: Color) {
        self.path(
            vec![[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]],
            width,
            c,
        )
    }
    pub fn line(&mut self, a: Point, b: Point, width: f32, c: Color) {
        self.path(vec![a, b], width, c)
    }
    pub fn path(&mut self, p: Vec<Point>, width: f32, c: Color) {
        self.marks.push(Mark::Path(p, width, c))
    }
    pub fn polygon(&mut self, p: Vec<Point>, c: Color) {
        self.marks.push(Mark::Polygon(p, c))
    }
    pub fn circle(&mut self, center: Point, r: f32, c: Color) {
        self.marks.push(Mark::Circle(center, r, c))
    }
    pub fn text(&mut self, top_left: Point, text: impl Into<String>, font: f32, c: Color) {
        self.marks.push(Mark::Text(top_left, text.into(), font, c))
    }
    #[allow(clippy::too_many_arguments)]
    pub fn styled_text(
        &mut self,
        top_left: Point,
        text: impl Into<String>,
        font: f32,
        c: Color,
        bold: bool,
        italic: bool,
        clip: Rect,
    ) {
        self.marks.push(Mark::StyledText(
            top_left,
            text.into(),
            font,
            c,
            bold,
            italic,
            clip,
        ))
    }
    pub fn image(&mut self, r: Rect, rgba: Arc<image::RgbaImage>) {
        self.marks.push(Mark::Image(r, rgba))
    }
}
