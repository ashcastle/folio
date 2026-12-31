use super::*;
use designcraft_engine::{DocState, Session, cmd};
use designcraft_geom::{Affine, Point, Rect};
use designcraft_render::{Placed, RenderOptions, Renderer};
use std::cell::RefCell;

pub(super) struct Design {
    session: Session,
    index: usize,
    renderer: RefCell<Renderer>,
    imported: bool,
}
fn area(r: Rect) -> Area {
    [r.x0, r.y0, r.x1, r.y1]
}
impl Design {
    pub fn open(path: Option<&Path>) -> Result<Self> {
        let mut session = Session::new();
        let mut imported = false;
        if let Some(path) = path {
            let bytes = load(path)?;
            let doc = match path
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase()
                .as_str()
            {
                "idml" => {
                    imported = true;
                    cmd::interchange::import(&bytes, None)?
                }
                "indd" => {
                    imported = true;
                    let converted = craft_indd::convert(&bytes, file_name(path)?)
                        .map_err(|e| anyhow::anyhow!("INDD 파일을 변환할 수 없습니다. {e}"))?;
                    cmd::interchange::import(&converted.idml, None)?
                }
                _ => cmd::file_from(&bytes)?,
            };
            session.add_document(DocState::new(doc, None));
        } else {
            session.execute("file.new", &json!({}))?;
        }
        ensure!(
            session
                .active()
                .is_some_and(|ds| !ds.doc.spreads.is_empty()),
            "문서에 페이지가 없습니다."
        );
        Ok(Self {
            session,
            index: 0,
            renderer: RefCell::new(Renderer::new()),
            imported,
        })
    }
    fn state(&self) -> &DocState {
        self.session.active().expect("open layout")
    }
    fn spread(&self) -> usize {
        self.index
            .min(self.state().doc.spreads.len().saturating_sub(1))
    }
    fn show_spread(&mut self, index: usize) -> Result<()> {
        self.exec("edit.deselectAll", json!({}))?;
        self.index = index;
        Ok(())
    }
    fn exec(&mut self, id: &str, args: Value) -> Result<Value> {
        Ok(self.session.execute(id, &args)?)
    }
    fn swatch(&mut self, color: &str) -> Result<String> {
        let name = format!("Folio {}", color.trim_start_matches('#'));
        if self.state().doc.swatch(&name).is_none() {
            self.exec("swatch.create", json!({"name":name,"color":color}))?;
        }
        Ok(name)
    }
    fn style(&mut self, a: &Params, ids: Value) -> Result<()> {
        let fill = self.swatch(&a.fill)?;
        let stroke = self.swatch(&a.stroke)?;
        self.exec("object.fill", json!({"ids":ids,"swatch":fill}))?;
        self.exec(
            "object.stroke",
            json!({"ids":ids,"swatch":stroke,"weight":a.weight}),
        )?;
        Ok(())
    }
    fn create(&mut self, cmd: &str, a: &Params) -> Result<()> {
        let slot = self.state().canvas_layout().slots[self.spread()];
        let p = slot.to_spread(Point::new(a.start[0], a.start[1]));
        let q = slot.to_spread(Point::new(a.end[0], a.end[1]));
        if matches!(cmd, "line" | "pencil" | "pline.finish" | "pline.close") {
            let spread = self.spread();
            let id = if cmd == "line" {
                self.exec(
                    "line.create",
                    json!({"spread":spread,"a":[p.x,p.y],"b":[q.x,q.y]}),
                )?
            } else {
                let anchors: Vec<_> = if cmd == "pencil" {
                    let point = |p: figcraft_geom::Point| {
                        let q = slot.to_spread(Point::new(p.x, p.y));
                        [q.x, q.y]
                    };
                    let mut anchors = Vec::new();
                    for segment in a.ink()?.segments() {
                        let c = segment.to_cubic();
                        if anchors.is_empty() {
                            anchors.push(json!({"p":point(c.p0)}));
                        }
                        if let Some(prev) = anchors.last_mut() {
                            prev["out"] = json!(point(c.p1));
                        }
                        anchors.push(json!({"p":point(c.p3),"in":point(c.p2)}));
                    }
                    anchors
                } else {
                    a.vertices
                        .iter()
                        .map(|&[x, y]| {
                            let point = slot.to_spread(Point::new(x, y));
                            json!({"p":[point.x,point.y]})
                        })
                        .collect()
                };
                self.exec(
                    "path.create",
                    json!({"spread":spread,"anchors":anchors,"closed":cmd=="pline.close"}),
                )?
            };
            let ids = json!([id["id"]]);
            if cmd == "pline.close" {
                return self.style(a, ids);
            }
            let stroke = self.swatch(&a.stroke)?;
            self.exec(
                "object.stroke",
                json!({"ids":ids,"swatch":stroke,"weight":a.weight}),
            )?;
            return Ok(());
        }
        let mut rect = Rect::from_points(p, q);
        let text = cmd == "text";
        if rect.width() < 3. || rect.height() < 3. {
            rect = Rect::new(p.x, p.y, p.x + 192., p.y + if text { 65. } else { 120. });
        }
        let frame = matches!(cmd, "frame" | "frame.ellipse" | "frame.polygon");
        let shape = match cmd {
            "ellipse" | "frame.ellipse" => "ellipse",
            "polygon" | "frame.polygon" => "polygon",
            _ => "rectangle",
        };
        let mut args = json!({"spread":self.spread(),"rect":area(rect),"shape":shape,"content":if text{"text"}else if frame{"graphic"}else{"unassigned"}});
        if text {
            args["text"] = json!(a.text);
        }
        let id = self.exec("frame.create", args)?["id"].clone();
        let ids = json!([id]);
        self.exec("selection.set", json!({"ids":ids}))?;
        if text {
            self.exec("type.char", json!({"attrs":{"size":a.size}}))?;
        } else if !frame {
            self.style(a, ids)?;
        }
        Ok(())
    }
    fn edit(&mut self, cmd: &str, a: &Params) -> Result<()> {
        let [dx, dy] = a.delta();
        let ids = json!(
            self.state()
                .selection
                .items
                .iter()
                .map(|id| id.0)
                .collect::<Vec<_>>()
        );
        let (id, args) = match cmd {
            "rect" | "ellipse" | "polygon" | "frame" | "text" | "line" | "pline.finish"
            | "pline.close" | "pencil" | "frame.ellipse" | "frame.polygon" => {
                return self.create(cmd, a);
            }
            "text.edit" => {
                let ds = self.state();
                let tf = ds
                    .selection
                    .items
                    .first()
                    .and_then(|id| ds.doc.item(*id))
                    .and_then(|item| item.text_frame())
                    .context("텍스트 상자를 선택하세요.")?;
                let story = ds
                    .doc
                    .story(tf.story)
                    .context("스토리를 찾을 수 없습니다.")?;
                if story.text == a.detail {
                    return Ok(());
                }
                let (start, end, text) = text_change(&story.text, &a.detail);
                (
                    "story.replaceRange",
                    json!({"story":tf.story.0,"start":start,"end":end,"text":text}),
                )
            }
            "text.size" => ("type.char", json!({"attrs":{"size":positive(&a.detail)?}})),
            "text.left" | "text.center" | "text.right" => {
                ("type.para", json!({"attrs":{"align":&cmd[5..]}}))
            }
            "arrange.front" | "arrange.back" => {
                ("object.arrange", json!({"ids":ids,"to":&cmd[8..]}))
            }
            _ if cmd.starts_with("align.") => ("object.align", json!({"ids":ids,"edge":&cmd[6..]})),
            "style" => return self.style(a, ids),
            "rotate" => ("transform.rotate", json!({"ids":ids,"angle":a.angle})),
            "move" => ("transform.move", json!({"ids":ids,"dx":dx,"dy":dy})),
            "scale" => (
                "transform.scale",
                json!({"ids":ids,"sx":value(&a.detail)?/100.}),
            ),
            "delete" => ("edit.clear", json!({})),
            "duplicate" => ("edit.duplicate", json!({})),
            "object.group" | "object.ungroup" => (cmd, json!({"ids":ids})),
            "page.add" => (
                "layout.pages.insert",
                json!({"after":self.state().doc.page_count()-1,"count":1}),
            ),
            "page.copy" => (
                "layout.pages.duplicateSpread",
                json!({"spread":self.spread(),"atEnd":true}),
            ),
            _ => bail!("페이지 편집 명령을 확인하세요."),
        };
        self.exec(id, args)?;
        if cmd.starts_with("page.") {
            self.show_spread(self.state().doc.spreads.len() - 1)?;
        }
        Ok(())
    }
}
impl Model for Design {
    fn extension(&self) -> &'static str {
        "designcraft"
    }
    fn tools(&self) -> &'static [(&'static str, &'static str)] {
        &[
            ("text", "텍스트 상자"),
            ("frame", "그림 틀"),
            ("frame.ellipse", "타원 그림 틀"),
            ("frame.polygon", "다각형 그림 틀"),
            ("line", "선"),
            ("pline", "펜 경로"),
            ("pencil", "연필"),
            ("rect", "사각형"),
            ("ellipse", "타원"),
            ("polygon", "다각형"),
        ]
    }
    fn options(&self) -> Vec<Control> {
        let mut out = vec![
            Control::section(format!(
                "펼침면 {} / {}",
                self.spread() + 1,
                self.state().doc.spreads.len()
            )),
            Control::button("page.prev", "이전 펼침면"),
            Control::button("page.next", "다음 펼침면"),
            Control::button("page.add", "페이지 추가"),
            Control::button("page.copy", "펼침면 복제"),
        ];
        if self.imported {
            out.push(Control::note(
                "변환본입니다. 연결된 이미지와 글꼴을 확인하세요.",
            ));
        }
        let ds = self.state();
        if let [id] = ds.selection.items.as_slice()
            && let Some(tf) = ds.doc.item(*id).and_then(|i| i.text_frame())
            && let Some(story) = ds.doc.story(tf.story)
        {
            out.extend([
                Control::field("text.edit", "스토리 전체 변경", &story.text),
                Control::button("text.left", "왼쪽 맞춤"),
                Control::button("text.center", "가운데 맞춤"),
                Control::button("text.right", "오른쪽 맞춤"),
            ]);
            if let Some(para) = story.paras.first() {
                let styles = &ds.doc.styles;
                let size = styles
                    .resolve_char(&styles.resolve_para(para).1, story.char_format_at(0))
                    .size;
                out.push(Control::field("text.size", "글자 크기", size));
            }
        }
        if !self.state().selection.items.is_empty() {
            out.extend([
                Control::section("개체"),
                Control::field("scale", "배율 %", "100"),
                Control::button("object.group", "그룹 만들기"),
                Control::button("object.ungroup", "그룹 해제"),
            ]);
        }
        out.push(Control::section("내보내기"));
        for ext in ["pdf", "idml", "epub", "pptx"] {
            out.push(Control::export(ext, ext.to_uppercase(), ext));
        }
        out
    }
    fn bounds(&self) -> Area {
        let layout = self.state().canvas_layout();
        area(layout.slots[self.spread()].bounds)
    }
    fn selected(&self) -> Vec<Area> {
        let ds = self.state();
        let layout = ds.canvas_layout();
        ds.selection
            .items
            .iter()
            .filter_map(|&id| {
                let loc = ds.doc.find(id)?;
                let xf = layout.slot(loc.spread)?.xf * ds.doc.parent_xf(&loc);
                let rect = ds.doc.item(id)?.visible_bounds();
                Some(area(xf.transform_rect_bbox(rect)))
            })
            .collect()
    }
    fn select(&mut self, at: XY, tolerance: f64, add: bool) -> Result<()> {
        let ds = self.state();
        let slot = ds.canvas_layout().slots[self.spread()];
        let pt = slot.to_spread(Point::new(at[0], at[1]));
        let mut ids = if add {
            ds.selection.items.iter().map(|i| i.0).collect()
        } else {
            Vec::new()
        };
        if let Some(hit) = ds
            .doc
            .pick_stack(slot.spread, pt, tolerance, &ds.selection.items)
            .next()
        {
            if ids.contains(&hit.0) {
                ids.retain(|i| *i != hit.0);
            } else {
                ids.push(hit.0);
            }
        }
        self.exec("selection.set", json!({"ids":ids}))?;
        Ok(())
    }
    fn render(&self, c: Camera) -> Result<RgbaImage> {
        let [x, y] = c.world([0., 0.]);
        let view = Affine::scale(c.zoom) * Affine::translate((-x, -y));
        let ds = self.state();
        let slot = ds.canvas_layout().slots[self.spread()];
        let placements = [Placed {
            spread: slot.spread,
            xf: slot.xf,
        }];
        let opts = RenderOptions {
            background: Some([218, 228, 239, 255]),
            paper: true,
            ..Default::default()
        };
        let output = self.renderer.borrow_mut().render(
            &ds.doc,
            &self.session.cache,
            &placements,
            (c.width, c.height),
            view,
            &opts,
        );
        RgbaImage::from_raw(output.width, output.height, output.pixels)
            .context("페이지를 그릴 수 없습니다.")
    }
    fn apply(&mut self, cmd: &str, args: &Params) -> Result<bool> {
        if matches!(cmd, "page.next" | "page.prev") {
            let index = if cmd == "page.next" {
                (self.spread() + 1).min(self.state().doc.spreads.len() - 1)
            } else {
                self.spread().saturating_sub(1)
            };
            self.show_spread(index)?;
            return Ok(false);
        }
        if cmd == "select.all" {
            // The engine's edit.selectAll includes every spread. This canvas
            // shows just one, so only its visible, unlocked objects are targets.
            let doc = &self.state().doc;
            let ids: Vec<_> = doc.spreads[self.spread()]
                .items
                .iter()
                .filter(|item| {
                    !item.hidden
                        && !item.locked
                        && !doc
                            .layer(item.layer)
                            .is_some_and(|l| l.locked || !l.visible)
                })
                .map(|item| item.id.0)
                .collect();
            self.exec("selection.set", json!({"ids":ids}))?;
            return Ok(false);
        }
        let revision = self.state().revision;
        self.session.begin_interaction("페이지 편집")?;
        if let Err(error) = self.edit(cmd, args) {
            self.session.cancel_interaction();
            return Err(error);
        }
        self.session.commit_interaction()?;
        Ok(revision != self.state().revision)
    }
    fn undo(&mut self, redo: bool) -> Result<()> {
        self.exec(if redo { "edit.redo" } else { "edit.undo" }, json!({}))?;
        self.index = self.spread();
        // Undo restores a selection saved before any intervening navigation.
        let ds = self.state();
        if !ds.selection.items.is_empty() {
            let visible = ds.canvas_layout().slots[self.index].spread;
            if ds
                .selection
                .items
                .iter()
                .any(|&id| ds.doc.find(id).is_none_or(|loc| loc.spread != visible))
            {
                self.exec("edit.deselectAll", json!({}))?;
            }
        }
        Ok(())
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        let bytes = match format {
            "" => cmd::file_bytes(&self.state().doc)?,
            "idml" => designcraft_idml::export_idml(&self.state().doc),
            _ => {
                let id = match format {
                    "pdf" => "file.exportPdf",
                    "epub" => "file.exportEpub",
                    "pptx" => "file.exportPptx",
                    _ => bail!("페이지 내보내기 형식을 확인하세요."),
                };
                let out = self.exec(id, json!({}))?;
                cmd::base64_decode(
                    out["base64"]
                        .as_str()
                        .context("내보낼 데이터를 만들 수 없습니다.")?,
                )
            }
        };
        std::fs::write(path, bytes)?;
        Ok(())
    }
}
