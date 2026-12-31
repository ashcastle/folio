//! Slide editing and presentation playback share the GPUI tab. Coordinates
//! sent to the engine are points. All hit tests use the same slide transform
//! as text layout, selections and rendering.
mod canvas;
mod controls;
mod find;
mod objects;
#[cfg(test)]
mod tests;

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
    search: find::Search,
    show_name: String,
    show_order: String,
    series: usize,
}

struct Playback {
    order: Vec<usize>,
    position: usize,
    looping: bool,
    presenter: bool,
    started: Instant,
    rehearsal: Option<std::collections::BTreeMap<usize, f64>>,
    advance: Option<f64>,
    clock: Instant,
    timeline: deckcraft_anim::Timeline,
    transition: f64,
    playing: bool,
}

impl Playback {
    fn following(&self) -> Option<usize> {
        let next = self.position + 1;
        if next < self.order.len() {
            Some(next)
        } else {
            self.looping.then_some(0)
        }
    }

    fn record(&mut self) {
        if let Some(times) = &mut self.rehearsal {
            *times.entry(self.order[self.position]).or_default() +=
                self.clock.elapsed().as_secs_f64();
        }
    }

    fn configure(&mut self, doc: &Presentation, previous: Option<usize>) {
        let transition = doc.slides[self.order[self.position]].transition.as_ref();
        // render_transition always composites the physical predecessor.
        let adjacent = self.order[self.position].checked_sub(1) == previous;
        self.transition = transition
            .filter(|t| adjacent && t.kind != "none")
            .map_or(0., |t| f64::from(t.duration_ms) / 1000.);
        self.advance = transition
            .filter(|_| {
                self.rehearsal.is_none() && doc.show.use_timings && self.following().is_some()
            })
            .and_then(|t| t.advance_after_ms)
            .map(|ms| {
                self.transition + self.timeline.total_duration() + f64::from(ms.max(100)) / 1000.
            });
        self.clock = Instant::now();
        self.playing = true;
    }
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
            search: Default::default(),
            show_name: String::new(),
            show_order: String::new(),
            series: 0,
        })
    }
    fn sync(&mut self) {
        let Some(st) = self.session.active() else {
            return;
        };
        let current = Arc::downgrade(&st.doc);
        // External edits may invalidate both show order and rehearsal indices.
        if self.playback.as_ref().is_some_and(|show| {
            st.selection.slide != show.order[show.position]
                || !self
                    .snapshots
                    .iter()
                    .any(|(doc, id)| *id == self.revision && doc.ptr_eq(&current))
        }) {
            self.playback = None;
        }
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

    // Keep the draft local until an explicit command. The engine records
    // each list edit as one undo step and stores stable slide IDs in PPTX.
    fn edit_show(&mut self, id: &str) -> Result<()> {
        let doc = &self.session.doc()?.doc;
        if id == "show.load" {
            let show = doc
                .custom_shows
                .iter()
                .find(|c| Some(&c.name) == doc.show.custom_show.as_ref())
                .context("발표 목록을 선택하세요.")?;
            let numbers: std::collections::HashMap<_, _> = doc
                .slides
                .iter()
                .enumerate()
                .map(|(i, s)| (s.id, i + 1))
                .collect();
            self.show_order = show
                .slides
                .iter()
                .map(|s| {
                    numbers
                        .get(s)
                        .map(usize::to_string)
                        .context("목록의 슬라이드가 없습니다.")
                })
                .collect::<Result<Vec<_>>>()?
                .join(", ");
            self.show_name.clone_from(&show.name);
            return Ok(());
        }
        let name = self.show_name.trim();
        ensure!(
            !name.is_empty() && !name.chars().any(char::is_control),
            "목록 이름을 입력하세요."
        );
        let count = doc.custom_shows.iter().filter(|c| c.name == name).count();
        if id == "show.add" {
            ensure!(count == 0, "같은 이름의 발표 목록이 있습니다.");
        } else {
            ensure!(count == 1, "고유한 발표 목록 이름을 확인하세요.");
        }
        let args = if id == "show.delete" {
            ensure!(
                doc.show.custom_show.as_deref() != Some(name),
                "전체 슬라이드를 선택한 뒤 목록을 삭제하세요."
            );
            json!({"name": name, "delete": true})
        } else {
            let order = if self.show_order.trim().is_empty() {
                deckcraft_anim::show_order(doc)
            } else {
                self.show_order
                    .split([',', '，'])
                    .map(|part| {
                        part.trim()
                            .parse::<usize>()
                            .ok()
                            .filter(|i| (1..=doc.slides.len()).contains(i))
                            .map(|i| i - 1)
                            .context("슬라이드 번호를 쉼표로 구분하세요.")
                    })
                    .collect::<Result<Vec<_>>>()?
            };
            ensure!(
                order.iter().any(|&i| !doc.slides[i].hidden),
                "숨기지 않은 슬라이드를 포함하세요."
            );
            json!({"name": name, "slides": order})
        };
        self.run("show.customShow", args)?;
        self.show_order.clear();
        self.show_name.clear();
        Ok(())
    }

    fn play(&mut self, mode: &str) -> Result<()> {
        let st = self.session.doc()?;
        ensure!(
            st.selection.target == Target::Slides,
            "마스터 편집을 먼저 닫으세요."
        );
        let order = deckcraft_anim::show_order(&st.doc);
        ensure!(!order.is_empty(), "발표 범위와 숨김 설정을 확인하세요.");
        let current = st.selection.slide;
        let position = if matches!(mode, "show" | "show.current" | "show.presenter") {
            order
                .iter()
                .position(|&i| i == current)
                .or_else(|| {
                    if st.doc.show.custom_show.is_some() {
                        None
                    } else {
                        order.iter().position(|&i| i > current)
                    }
                })
                .unwrap_or(0)
        } else {
            0
        };
        let rehearse = mode == "show.rehearse";
        let now = Instant::now();
        let mut show = Playback {
            presenter: rehearse || mode == "show.presenter",
            looping: !rehearse && deckcraft_anim::looping(&st.doc),
            started: now,
            clock: now,
            position,
            rehearsal: rehearse.then(Default::default),
            timeline: deckcraft_anim::ShowState::timeline(&st.doc, order[position]),
            order,
            transition: 0.,
            playing: true,
            advance: None,
        };
        show.configure(&st.doc, None);
        self.run("slide.go", json!({"index":show.order[position]}))?;
        self.playback = Some(show);
        Ok(())
    }

    fn finish_show(&mut self) -> Result<()> {
        if let Some(mut show) = self.playback.take() {
            show.record();
            for (index, seconds) in show.rehearsal.into_iter().flatten() {
                let after = (seconds * 1000.).round().max(1.) as u64;
                self.run("transition.timing", json!({"index":index,"after":after}))?;
            }
        }
        Ok(())
    }

    fn navigate(&mut self, next: bool) -> Result<()> {
        let st = self.session.doc()?;
        let Some(show) = &mut self.playback else {
            if let Some(index) = st
                .selection
                .slide
                .checked_add_signed(if next { 1 } else { -1 })
                .filter(|&i| i < st.doc.slides.len())
            {
                self.run("slide.go", json!({"index":index}))?;
            }
            return Ok(());
        };
        let position = if next {
            let Some(pos) = show.following() else {
                return self.finish_show();
            };
            pos
        } else if show.position > 0 {
            show.position - 1
        } else if show.looping {
            show.order.len() - 1
        } else {
            return Ok(());
        };
        let index = show.order[position];
        self.session.execute("slide.go", &json!({"index":index}))?;
        show.record();
        let previous = show.order[show.position];
        show.position = position;
        let doc = &self.session.doc()?.doc;
        show.timeline = deckcraft_anim::ShowState::timeline(doc, index);
        show.configure(doc, Some(previous));
        Ok(())
    }

    fn key(&mut self, key: Key) -> Result<()> {
        let name = key.key.as_str();
        if self.playback.is_some() {
            return match name {
                "escape" | "f5" => self.finish_show(),
                "enter" | "space" | "right" | "down" | "pagedown" => self.navigate(true),
                "left" | "up" | "pageup" | "backspace" => self.navigate(false),
                _ => Ok(()),
            };
        }
        if name == "f5" {
            return self.play(if key.shift {
                "show.current"
            } else {
                "show.start"
            });
        }
        if name == "enter"
            && key.alt
            && !key.ctrl
            && !key.shift
            && self.session.doc()?.selection.text.is_none()
        {
            return self.play("show.presenter");
        }
        if name == "enter" && key.ctrl && !key.alt && self.session.doc()?.selection.text.is_none() {
            return self.play(if key.shift { "show.start" } else { "show" });
        }
        if key.ctrl && name == "m" {
            return self.action("slide.new");
        }
        if key.ctrl && name == "f" {
            return self.action("find");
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
            "show.fromStart" => return self.play("show.start"),
            "show.fromCurrent" => return self.play("show"),
            "show" | "show.start" | "show.current" | "show.presenter" | "show.rehearse" => {
                return self.play(id);
            }
            "stop" => return self.finish_show(),
            "show.cancel" => {
                self.playback = None;
                return Ok(());
            }
            "next" | "prev" => return self.navigate(id == "next"),
            _ => {}
        }
        self.playback = None;
        match id {
            "find" | "find-close" | "next-match" | "prev-match" | "replace-all" => {
                return self.find_action(id);
            }
            "show.add" | "show.update" | "show.delete" | "show.load" => return self.edit_show(id),
            id if id.starts_with("chart.") => return self.chart_action(id),
            _ => {}
        }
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
            "shape:roundRect" | "shape:triangle" | "shape:diamond" | "shape:hexagon"
            | "shape:cloud" => ("shape.insert", json!({"preset":&id[6..]})),
            "shape.noFill" => ("shape.fill", json!({"none":true})),
            "shape.noLine" => ("shape.line", json!({"none":true})),
            "picture.compress" => {
                ensure!(
                    st.selection.target == Target::Slides,
                    "슬라이드 그림을 선택하세요."
                );
                let result = self.run(id, json!({"ppi":150,"deleteCropped":false}))?;
                ensure!(
                    result["pictures"].as_u64().unwrap_or_default() > 0,
                    "150 ppi로 더 줄일 수 있는 그림이 없습니다."
                );
                return Ok(());
            }
            "picture.gray" => {
                let selected = st.selected_shapes();
                let Some(deckcraft_model::ShapeKind::Picture { fill }) =
                    selected.first().map(|sh| &sh.kind)
                else {
                    bail!("그림을 먼저 선택하세요.")
                };
                (
                    "picture.adjust",
                    json!({"grayscale":!fill.adjust.grayscale}),
                )
            }
            edge if edge.starts_with("align:") => ("arrange.align", json!({"edge":&edge[6..]})),
            "distribute:horizontal" | "distribute:vertical" => {
                ("arrange.distribute", json!({"dir":&id[11..]}))
            }
            "anchor:top" | "anchor:middle" | "anchor:bottom" => {
                ("format.anchor", json!({"anchor":&id[7..]}))
            }
            "design.slideSize:standard" | "design.slideSize:widescreen" => (
                "design.slideSize",
                json!({"preset":&id[17..],"scale":"ensureFit"}),
            ),
            "portrait" | "landscape" => {
                let size = st.doc.slide_size;
                (
                    "design.slideSize",
                    json!({"w":size.width,"h":size.height,"orientation":id,"scale":"ensureFit"}),
                )
            }
            "table.insertColumnRight" | "table.insertColumnLeft" => (id, json!({"keepWidth":true})),
            "table.insertRowAbove"
            | "table.insertRowBelow"
            | "table.deleteColumn"
            | "table.deleteRow"
            | "table.merge"
            | "table.split"
            | "table.distributeRows"
            | "table.distributeColumns" => (id, empty),
            "table" => ("insert.table", json!({"rows":3,"cols":3})),
            "chart" => (
                "insert.chart",
                json!({"type":"column","categories":["1분기","2분기","3분기","4분기"],"series":[{"name":"분기별 실적","values":[24,38,32,46]}]}),
            ),
            "up" | "down" => (
                "slide.move",
                json!({"from":index,"to":if id=="up"{index.saturating_sub(1)}else{(index+1).min(n.saturating_sub(1))}}),
            ),
            "visible.prev" | "visible.next" => {
                let visible = |&i: &usize| !st.doc.slides[i].hidden;
                let target = if id == "visible.prev" {
                    (0..index).rev().find(visible)
                } else {
                    (index + 1..n).find(visible)
                };
                let Some(i) = target else { return Ok(()) };
                ("slide.go", json!({"index":i}))
            }
            "show.timings" => ("show.setup", json!({"useTimings":!st.doc.show.use_timings})),
            "show.all" => ("show.setup", json!({"all":true})),
            "show.loop" => ("show.setup", json!({"loop":!st.doc.show.loop_until_esc})),
            key if key.starts_with("show.custom:") => {
                let custom = st
                    .doc
                    .custom_shows
                    .get(key[12..].parse::<usize>()?)
                    .context("발표 목록이 없습니다.")?;
                ("show.setup", json!({"custom":custom.name}))
            }
            "slide.new" => ("slide.new", json!({"layout":"titleAndContent"})),
            "blank" => ("slide.new", json!({"layout":"blank"})),
            "master" => {
                if st.selection.target == Target::Slides {
                    ("view.slideMaster", empty)
                } else {
                    ("view.closeMaster", empty)
                }
            }
            "slide.first"
            | "slide.last"
            | "picture.reset"
            | "arrange.rotateLeft"
            | "arrange.rotateRight"
            | "arrange.flipHorizontal"
            | "arrange.flipVertical"
            | "arrange.bringForward"
            | "arrange.sendBackward"
            | "format.strikethrough"
            | "format.superscript"
            | "format.subscript"
            | "format.justify"
            | "format.indent"
            | "format.outdent"
            | "format.clear"
            | "format.highlight"
            | "slide.duplicate"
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
            "animation.clear" => {
                // The engine's animation.clear removes the entire slide's effects.
                ensure!(
                    st.selection.target == Target::Slides
                        && st.current_slide().is_some_and(|s| s
                            .animations
                            .iter()
                            .any(|a| st.selection.shapes.contains(&a.shape))),
                    "효과가 적용된 개체를 선택하세요."
                );
                ("animation.remove", empty)
            }
            other if other.starts_with("animation:") => {
                let effect = &other[10..];
                ensure!(
                    controls::EFFECTS.iter().any(|e| e.0 == effect),
                    "지원하지 않는 애니메이션입니다."
                );
                ensure!(
                    st.selection.target == Target::Slides && !st.selected_shapes().is_empty(),
                    "슬라이드에서 개체를 선택하세요."
                );
                ("animation.add", json!({"effect":effect,"duration":650}))
            }
            _ => return Ok(()),
        };
        self.run(cmd, params)?;
        if id == "chart" {
            self.series = 0;
            self.focus = Some("chart.title".into());
        }
        if id == "text" {
            self.run("text.edit", json!({}))?;
            self.run("text.selectAll", json!({}))?;
        }
        Ok(())
    }

    fn set(&mut self, id: &str, value: String) -> Result<()> {
        let (cmd, args) = match id {
            "query" => {
                self.search.query = value;
                self.search.index = None;
                self.search.status.clear();
                return if self.search.query.is_empty() {
                    Ok(())
                } else {
                    self.find_action("next-match")
                };
            }
            "replacement" => {
                self.search.replacement = value;
                return Ok(());
            }
            "show.name" => {
                self.show_name = value;
                return Ok(());
            }
            "show.order" => {
                self.show_order = value;
                return Ok(());
            }
            id if id.starts_with("chart.") => return self.chart_field(id, value),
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
            "slide.move" => {
                let to = value.trim().parse::<usize>()?;
                let st = self.session.doc()?;
                ensure!(
                    (1..=st.doc.slides.len()).contains(&to),
                    "슬라이드 번호를 확인하세요."
                );
                ("slide.move", json!({"from":st.selection.slide,"to":to-1}))
            }
            "deck.outline" => {
                ensure!(!value.trim().is_empty(), "개요를 입력하세요.");
                let st = self.session.doc()?;
                let index = (st.selection.slide + 1).min(st.doc.slides.len());
                self.run("slide.fromOutline", json!({"text":value,"markdown":true}))?;
                ("slide.go", json!({"index":index}))
            }
            "design.headerFooter" => (
                "design.headerFooter",
                json!({"all":true,"slideNumber":true,"footer":!value.is_empty(),"footerText":value,"hideOnTitle":true}),
            ),
            "transition.after" => {
                let after = if value.trim().is_empty() {
                    None
                } else {
                    Some(value.trim().parse::<u32>()?)
                };
                ensure!(
                    after.is_none_or(|ms| ms <= 86_400_000),
                    "하루 이내로 입력하세요."
                );
                ("transition.timing", json!({"after":after}))
            }
            "transition.timing" => {
                let duration = value.trim().parse::<u32>()?;
                ensure!(duration <= 59000, "전환 시간은 59초 이하여야 합니다.");
                ("transition.timing", json!({"duration":duration}))
            }
            "highlight" => ("format.highlight", json!({"color":value})),
            "line" => ("shape.line", json!({"color":value})),
            "format.lineSpacing" | "lineWidth" => {
                let number = value.trim().parse::<f64>()?;
                ensure!(number.is_finite() && number > 0., "양수를 입력하세요.");
                if id == "lineWidth" {
                    ("shape.line", json!({"width":number}))
                } else {
                    ("format.lineSpacing", json!({"lines":number}))
                }
            }
            "brightness" | "contrast" | "transparency" => {
                let percent = value.trim().parse::<f64>()?;
                let min = if id == "transparency" { 0. } else { -100. };
                ensure!((min..=100.).contains(&percent), "백분율을 확인하세요.");
                ("picture.adjust", json!({(id):percent/100.}))
            }
            "picture.crop" => {
                let parts = value
                    .split_whitespace()
                    .map(str::parse::<f64>)
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                let [left, top, right, bottom] = parts.as_slice() else {
                    bail!("왼쪽 위 오른쪽 아래 순으로 백분율 네 개를 입력하세요.")
                };
                ensure!(
                    parts.iter().all(|p| (0.0..=95.).contains(p))
                        && left + right < 100.
                        && top + bottom < 100.,
                    "그림의 일부가 남아야 합니다."
                );
                (
                    "picture.crop",
                    json!({"left":left/100.,"top":top/100.,"right":right/100.,"bottom":bottom/100.}),
                )
            }
            "notes" | "slide.notes" => ("slide.notes", json!({"text":value})),
            "show.range" => {
                let (a, b) = value
                    .trim()
                    .split_once(['-', '–'])
                    .context("시작-끝 순으로 입력하세요.")?;
                let (from, to) = (a.trim().parse::<usize>()?, b.trim().parse::<usize>()?);
                let slides = &self.session.doc()?.doc.slides;
                ensure!(
                    from > 0
                        && from <= to
                        && to <= slides.len()
                        && slides[from - 1..to].iter().any(|s| !s.hidden),
                    "숨기지 않은 슬라이드가 포함된 범위를 입력하세요."
                );
                ("show.setup", json!({"from":from,"to":to,"custom":""}))
            }
            "text" => ("text.set", json!({"text":value})),
            "theme" => ("design.theme", json!({"name":value})),
            "font" => ("format.font", json!({"name":value})),
            "size" => ("format.size", json!({"size":value.parse::<f64>()?})),
            "color" => ("format.color", json!({"color":value})),
            "fill" => ("shape.fill", json!({"color":value})),
            "background" => ("design.background", json!({"color":value})),
            "name" => ("shape.rename", json!({"name":value})),
            "shape.altText" => (id, json!({"text":value})),
            "shape.angle" => {
                let deg = value.trim().parse::<f64>()?;
                ensure!(
                    deg.is_finite() && deg.abs() <= 360.,
                    "회전 각도를 확인하세요."
                );
                ("shape.rotate", json!({"deg":deg}))
            }
            "x" | "y" | "w" | "h" | "shape.aspectWidth" => {
                let number = value.trim().parse::<f64>()?;
                ensure!(
                    number.is_finite()
                        && number.abs() < 100_000.
                        && (matches!(id, "x" | "y") || number > 0.),
                    "도형 크기와 위치를 확인하세요."
                );
                // Unspecified coordinates stay local to each selected shape.
                if id == "shape.aspectWidth" {
                    ("shape.resize", json!({"w":number,"lockAspect":true}))
                } else {
                    ("shape.setBounds", json!({(id):number}))
                }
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
                    let cmd = match kind.as_str() {
                        "deck.outline" | "slide.notes" => {
                            self.set(
                                &kind,
                                std::str::from_utf8(&data)?
                                    .trim_start_matches('\u{feff}')
                                    .to_owned(),
                            )?;
                            continue;
                        }
                        "theme" => "design.browseTheme",
                        "picture.change" => {
                            // Unlike insert.picture, picture.change accepts arbitrary media.
                            let mime = cmd::insert::content_type(file_name(&path)?, &data);
                            ensure!(
                                mime.starts_with("image/")
                                    && (mime == "image/svg+xml"
                                        || deckcraft_render::decode_image(&data).is_some()),
                                "그림을 읽을 수 없습니다."
                            );
                            ensure!(
                                self.session
                                    .doc()?
                                    .selected_shapes()
                                    .iter()
                                    .any(|s| matches!(
                                        s.kind,
                                        deckcraft_model::ShapeKind::Picture { .. }
                                    )),
                                "그림을 먼저 선택하세요."
                            );
                            "picture.change"
                        }
                        _ => "insert.picture",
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
