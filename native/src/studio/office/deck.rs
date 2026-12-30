//! Slide editing and presentation playback share the GPUI tab. Coordinates
//! sent to the engine are points. All hit tests use the same slide transform
//! as text layout, selections and rendering.
mod canvas;
mod controls;

use super::*;
use deckcraft_engine::{
    self as engine, DocState, Mods, PointerEvent, PointerKind, Session, Target, ToolKind,
    cmd::{self, file},
};
use deckcraft_model::Presentation;
use std::{sync::Weak, time::Instant};

fn fonts() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        if let Some(bytes) = crate::tools::read_font(&crate::tools::font_path()) {
            deckcraft_fonts::FontDb::global().add_font(bytes);
        }
    });
}
#[cfg(target_os = "macos")]
pub(super) fn print(bytes: &[u8]) -> Result<Vec<u8>> {
    fonts();
    let doc = file::open_presentation("print.pptx", bytes)?;
    engine::fonts::install_embedded_fonts(&doc);
    Ok(file::pdf_bytes(&doc, &json!({}))?)
}

pub(super) fn open(path: Option<&Path>) -> Result<Box<dyn Editor>> {
    Ok(Box::new(Deck::open(path)?))
}

struct Deck {
    session: Session,
    warning: Option<String>,
    project: &'static str,
    // Engine history stores the actual slide deck snapshots. Weak references
    // retain stable revision ids without retaining any extra document bytes.
    snapshots: Vec<(Weak<Presentation>, u64)>,
    serial: u64,
    revision: u64,
    view: canvas::Viewport,
    playback: Option<Playback>,
    pending_fonts: bool,
    caret: Option<Rect>,
    clipboard: Option<String>,
    focus: Option<String>,
}

struct Playback {
    clock: Instant,
    timeline: deckcraft_anim::Timeline,
    transition: f64,
    playing: bool,
}

impl Deck {
    fn open(path: Option<&Path>) -> Result<Self> {
        fonts();
        let mut session = Session::new();
        let mut warning = None;
        let mut project = "pptx";
        if let Some(path) = path {
            let name = file_name(path)?;
            let (doc, lost) = file::open_checked(name, &read(path)?)?;
            if name.to_ascii_lowercase().ends_with(".deckcraft") {
                project = "deckcraft";
            }
            if !lost.is_empty() {
                warning = Some(format!(
                    "가져오지 못한 슬라이드 {}개, 미디어 {}개, 경고 {}개가 있습니다. 원본을 보존하려면 다른 이름으로 저장하세요.",
                    lost.slides.len(),
                    lost.media.len(),
                    lost.warnings.len()
                ));
            }
            engine::fonts::install_embedded_fonts(&doc);
            session.add_document(DocState::new(doc, None, name.into()));
        } else {
            session.execute("file.new", &json!({}))?;
        }
        // Defer discovery until an actual slide tab needs system fonts.
        // Register embedded font data before starting the catalogue scan.
        let db = deckcraft_fonts::FontDb::global();
        db.scan_in_background();
        let pending_fonts = !db.catalog_ready();
        let snapshots = vec![(Arc::downgrade(&session.doc()?.doc), 0)];
        Ok(Self {
            session,
            pending_fonts,
            warning,
            project,
            snapshots,
            serial: 0,
            revision: 0,
            view: Default::default(),
            playback: None,
            caret: None,
            clipboard: None,
            focus: None,
        })
    }
    fn sync(&mut self) {
        let Some(st) = self.session.active() else {
            return;
        };
        let current = Arc::downgrade(&st.doc);
        if let Some((_, id)) = self
            .snapshots
            .iter()
            .rev()
            .find(|(doc, _)| doc.ptr_eq(&current))
        {
            self.revision = *id;
            return;
        }
        self.snapshots.retain(|(doc, _)| doc.strong_count() > 0);
        self.serial += 1;
        self.revision = self.serial;
        self.snapshots.push((current, self.revision));
    }

    fn run(&mut self, cmd: &str, args: Value) -> Result<Value> {
        let result = self.session.execute(cmd, &args);
        self.sync();
        Ok(result?)
    }

    fn play(&mut self) -> Result<()> {
        let state = self.session.doc()?;
        ensure!(
            state.selection.target == Target::Slides,
            "마스터 편집을 먼저 닫으세요."
        );
        let index = state.selection.slide;
        let slide = state.current_slide().context("슬라이드를 추가하세요.")?;
        let transition = slide
            .transition
            .as_ref()
            .filter(|e| e.kind != "none")
            .map_or(0., |e| f64::from(e.duration_ms) / 1000.);
        let timeline = deckcraft_anim::ShowState::timeline(&state.doc, index);
        self.playback = Some(Playback {
            clock: Instant::now(),
            timeline,
            transition,
            playing: true,
        });
        Ok(())
    }
    fn navigate(&mut self, next: bool) -> Result<()> {
        let showing = self.playback.is_some();
        let state = self.session.doc()?;
        let mut index = state.selection.slide;
        loop {
            let Some(i) = index
                .checked_add_signed(if next { 1 } else { -1 })
                .filter(|&i| i < state.doc.slides.len())
            else {
                if next {
                    self.playback = None;
                }
                return Ok(());
            };
            index = i;
            if !showing || !state.doc.slides[index].hidden {
                break;
            }
        }
        self.run("slide.go", json!({"index":index}))?;
        if showing {
            self.play()?;
        }
        Ok(())
    }

    fn key(&mut self, key: Key) -> Result<()> {
        let name = key.key.as_str();
        if self.playback.is_some() {
            return match name {
                "escape" | "f5" => {
                    self.playback = None;
                    Ok(())
                }
                "enter" | "space" | "right" | "down" | "pagedown" => self.navigate(true),
                "left" | "up" | "pageup" | "backspace" => self.navigate(false),
                _ => Ok(()),
            };
        }
        if name == "f5" {
            return self.play();
        }
        if key.ctrl && name == "m" {
            return self.action("slide.new");
        }
        if key.ctrl
            && !matches!(
                name,
                "b" | "i"
                    | "u"
                    | "a"
                    | "d"
                    | "g"
                    | "left"
                    | "right"
                    | "up"
                    | "down"
                    | "home"
                    | "end"
                    | "backspace"
                    | "delete"
                    | "enter"
            )
        {
            return Ok(());
        }
        self.session.key(
            name,
            Mods {
                shift: key.shift,
                cmd: key.ctrl,
                alt: key.alt,
            },
        )?;
        Ok(())
    }

    fn action(&mut self, id: &str) -> Result<()> {
        match id {
            "show" => return self.play(),
            "stop" => {
                self.playback = None;
                return Ok(());
            }
            "next" | "prev" => return self.navigate(id == "next"),
            _ => {}
        }
        self.playback = None;
        let st = self.session.doc()?;
        let index = st.selection.slide;
        let n = st.doc.slides.len();
        let empty = json!({});
        let (cmd, params) = match id {
            "tool.select" | "tool.text" | "tool.rect" | "tool.ellipse" | "tool.arrow"
            | "tool.line" | "tool.star" => {
                self.session.set_tool(match id {
                    "tool.select" => ToolKind::Select,
                    "tool.text" => ToolKind::TextBox,
                    _ => ToolKind::Shape {
                        preset: match id {
                            "tool.ellipse" => "ellipse",
                            "tool.arrow" => "rightArrow",
                            "tool.line" => "line",
                            "tool.star" => "star5",
                            _ => "rect",
                        }
                        .to_owned(),
                    },
                });
                return Ok(());
            }
            "zoom.in" | "zoom.out" | "fit" | "zoom.reset" => {
                self.view.zoom(id);
                return Ok(());
            }
            "undo" => ("edit.undo", empty),
            "redo" => ("edit.redo", empty),
            "text" => ("insert.textBox", json!({"text":"텍스트"})),
            "rect" | "ellipse" => ("shape.insert", json!({"preset":id})),
            "table" => ("insert.table", json!({"rows":3,"cols":3})),
            "chart" => (
                "insert.chart",
                json!({"type":"column","categories":["1분기","2분기","3분기","4분기"],"series":[{"name":"분기별 실적","values":[24,38,32,46]}]}),
            ),
            "up" | "down" => (
                "slide.move",
                json!({"from":index,"to":if id=="up"{index.saturating_sub(1)}else{(index+1).min(n.saturating_sub(1))}}),
            ),
            "slide.new" => ("slide.new", json!({"layout":"titleAndContent"})),
            "blank" => ("slide.new", json!({"layout":"blank"})),
            "master" => {
                if st.selection.target == Target::Slides {
                    ("view.slideMaster", empty)
                } else {
                    ("view.closeMaster", empty)
                }
            }
            "slide.duplicate"
            | "slide.delete"
            | "slide.hide"
            | "slide.reset"
            | "edit.selectAll"
            | "edit.duplicate"
            | "edit.delete"
            | "format.bold"
            | "format.italic"
            | "format.underline"
            | "format.bullets"
            | "format.numbering"
            | "format.alignCenter"
            | "format.alignLeft"
            | "format.alignRight"
            | "arrange.bringToFront"
            | "arrange.sendToBack"
            | "arrange.group"
            | "arrange.ungroup"
            | "animation.clear"
            | "transition.applyAll"
            | "master.insertLayout"
            | "master.deleteLayout" => (id, empty),
            other if other.starts_with("slide:") => {
                ("slide.go", json!({"index":other[6..].parse::<usize>()?}))
            }
            other if other.starts_with("layout:") => {
                ("slide.layout", json!({"layout":&other[7..]}))
            }
            other if other.starts_with("master:") => (
                "view.slideMaster",
                json!({"master":0,"layout":other[7..].parse::<usize>()?}),
            ),
            other if other.starts_with("transition:") => (
                "transition.set",
                json!({"kind":&other[11..],"duration":600}),
            ),
            other if other.starts_with("animation:") => (
                "animation.add",
                json!({"effect":&other[10..],"duration":650}),
            ),
            _ => return Ok(()),
        };
        self.run(cmd, params)?;
        if id == "text" {
            self.run("text.edit", json!({}))?;
            self.run("text.selectAll", json!({}))?;
        }
        Ok(())
    }

    fn set(&mut self, id: &str, value: String) -> Result<()> {
        let (cmd, args) = match id {
            "input" => {
                if !value.is_empty() {
                    self.session.type_text(&value)?;
                }
                return Ok(());
            }
            "page" => (
                "slide.go",
                json!({"index":value.parse::<usize>()?.saturating_sub(1)}),
            ),
            "notes" => ("slide.notes", json!({"text":value})),
            "text" => ("text.set", json!({"text":value})),
            "theme" => ("design.theme", json!({"name":value})),
            "font" => ("format.font", json!({"name":value})),
            "size" => ("format.size", json!({"size":value.parse::<f64>()?})),
            "color" => ("format.color", json!({"color":value})),
            "fill" => ("shape.fill", json!({"color":value})),
            "background" => ("design.background", json!({"color":value})),
            "name" => ("shape.rename", json!({"name":value})),
            "x" | "y" | "w" | "h" => {
                let st = self.session.doc()?;
                let selected = st.selected_shapes();
                let shape = selected.first().context("도형을 먼저 선택하세요.")?;
                let t = cmd::xfrm_of(&st.doc, &st.selection, shape);
                let mut bounds = json!({"x":t.x,"y":t.y,"w":t.w,"h":t.h});
                let number = value.parse::<f64>()?;
                ensure!(
                    number.is_finite() && number.abs() < 100_000.,
                    "도형 크기와 위치를 확인하세요."
                );
                bounds[id] = json!(number);
                ("shape.setBounds", bounds)
            }
            _ => return Ok(()),
        };
        self.run(cmd, args)?;
        Ok(())
    }
    fn update(&mut self, event: Event) -> Result<()> {
        match event {
            Event::Key(key) => self.key(key)?,
            Event::Action(id) => self.action(&id)?,
            Event::Value(id, value) => self.set(&id, value)?,
            Event::Pointer(p) => self.pointer(p)?,
            Event::Undo if self.can_undo() => self.action("undo")?,
            Event::Redo if self.can_redo() => self.action("redo")?,
            Event::Files(kind, files) => {
                for path in files {
                    let data = read(&path)?;
                    let cmd = if kind == "theme" {
                        "design.browseTheme"
                    } else {
                        "insert.picture"
                    };
                    self.run(cmd,json!({"name":file_name(&path)?,"data":gridcraft_engine::io::base64_encode(&data)}))?;
                }
            }
            Event::Visible(false) => {
                self.playback = None;
                self.session.cancel_drag();
                self.view.dragging = false;
            }
            _ => {}
        }
        Ok(())
    }
}
impl Editor for Deck {
    fn extension(&self) -> &'static str {
        self.project
    }
    fn can_replace_source(&self) -> bool {
        self.warning.is_none()
    }
    fn revision(&self) -> u64 {
        self.revision
    }
    fn can_undo(&self) -> bool {
        self.session
            .active()
            .is_some_and(|st| !st.history.undo.is_empty())
    }
    fn can_redo(&self) -> bool {
        self.session
            .active()
            .is_some_and(|st| !st.history.redo.is_empty())
    }
    fn text_input(&self) -> Option<Rect> {
        self.caret
    }
    fn take_focus(&mut self) -> Option<String> {
        self.focus.take()
    }
    fn event(&mut self, event: Event) -> Result<()> {
        let result = if self.pending_fonts {
            deckcraft_fonts::FontDb::global().with_loaded_fonts(|| self.update(event))
        } else {
            self.update(event)
        };
        self.sync();
        result
    }
    fn copy(&mut self, cut: bool) -> Result<Option<String>> {
        let result = self.run(if cut { "edit.cut" } else { "edit.copy" }, json!({}))?;
        let plain = result["text"]
            .as_str()
            .unwrap_or(&self.session.clipboard.plain);
        self.clipboard = Some(if plain.is_empty() {
            "Folio • 슬라이드 개체".to_owned()
        } else {
            plain.to_owned()
        });
        Ok(self.clipboard.clone())
    }
    fn paste(&mut self, text: &str) -> Result<()> {
        if self.clipboard.as_deref() == Some(text) {
            self.run("edit.paste", json!({}))?;
        } else {
            self.run("edit.pasteText", json!({"text":text}))?;
        }
        Ok(())
    }
    fn autosave(&mut self, path: &Path) -> Result<bool> {
        if self.session.tool.dragging() {
            return Ok(false);
        }
        self.write(path, "")?;
        Ok(true)
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        let st = self.session.doc()?;
        let format = if format.is_empty() {
            self.project
        } else {
            format
        };
        let bytes = match format {
            "png" => file::render_png(&st.doc, st.selection.slide, 2., false).0,
            "pdf" => file::pdf_bytes(&st.doc, &json!({}))?,
            "pptx" | "deckcraft" | "gif" | "txt" | "rtf" | "potx" | "ppsx" => {
                file::save_bytes(&st.doc, format)?
            }
            _ => bail!("지원하지 않는 슬라이드 형식입니다."),
        };
        std::fs::write(path, bytes)?;
        Ok(())
    }
    fn view(&mut self, size: Size) -> Result<View> {
        if self.pending_fonts {
            let db = deckcraft_fonts::FontDb::global();
            if !db.catalog_ready() {
                db.scan_in_background();
                let mut view = db.with_loaded_fonts(|| self.frame(size))?;
                view.status.push_str("    ·    시스템 글꼴 확인 중…");
                view.repaint_ms.get_or_insert(200);
                return Ok(view);
            }
            self.pending_fonts = false;
            self.view.invalidate_fonts();
        }
        self.frame(size)
    }
}
