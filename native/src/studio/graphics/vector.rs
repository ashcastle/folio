mod nodes;
use super::*;
use craft_geom::{Affine, Point};
use std::cell::RefCell;
use vectorcraft_doc::hit::{self, HitOptions};
use vectorcraft_engine::{
    DocState, Session,
    cmd::fileio,
    file_access::{self, AutomationRoots},
};
use vectorcraft_render::{RenderOptions, Renderer};

pub(super) struct Vector {
    session: Session,
    grip: Option<nodes::Grip>,
    renderer: RefCell<Renderer>,
    outline: bool,
    // Optional placed assets may only resolve within this isolated folder.
    _root: tempfile::TempDir,
    access: Option<Arc<AutomationRoots>>,
}
impl Vector {
    pub fn open(path: Option<&Path>) -> Result<Self> {
        let folder = tempfile::tempdir()?;
        let access = AutomationRoots::new(&[folder.path()], &[]).map_err(anyhow::Error::msg)?;
        let mut session = Session::new();
        if let Some(file) = path {
            let data = load(file)?;
            let name = file_name(file)?;
            file_access::confine(access.as_ref(), || {
                fileio::open_bytes(&mut session, name, &data, None)
            })?;
        } else {
            session.execute("file.new", &json!({"width":960,"height":640}))?;
        }
        ensure!(session.active().is_some(), "벡터 문서를 열 수 없습니다.");
        Ok(Self {
            session,
            grip: None,
            renderer: RefCell::new(Renderer::new()),
            outline: false,
            _root: folder,
            access,
        })
    }
    fn state(&self) -> &DocState {
        self.session.active().expect("open vector canvas")
    }
    fn command(&mut self, id: &str, args: Value) -> Result<Value> {
        let session = &mut self.session;
        Ok(file_access::confine(self.access.as_ref(), || {
            session.execute(id, &args)
        })?)
    }
    fn selected_text(&self) -> Option<(u64, &vectorcraft_doc::TextObject)> {
        let [id] = self.state().selection.objects.as_slice() else {
            return None;
        };
        let vectorcraft_doc::NodeKind::Text(t) = &self.state().doc.node(*id)?.kind else {
            return None;
        };
        Some((id.0, t))
    }
    fn style(&mut self, a: &Params, line: bool) -> Result<()> {
        if line {
            self.command("paint.setFill", json!({"none":true}))?;
        } else {
            self.command("paint.setFill", json!({"color":a.fill}))?;
        }
        if a.weight == 0. {
            self.command("paint.setStroke", json!({"none":true}))?;
            return Ok(());
        }
        self.command("paint.setStroke", json!({"color":a.stroke}))?;
        self.command("stroke.set", json!({"weight":a.weight}))?;
        Ok(())
    }
    fn edit(&mut self, cmd: &str, a: &Params) -> Result<()> {
        let [x, y, u, v] = a.rect();
        let (width, height) = ((u - x).max(1.), (v - y).max(1.));
        let [dx, dy] = a.delta();
        let (id, args) = match cmd {
            "rect" | "ellipse" => (
                if cmd == "rect" {
                    "shape.rectangle"
                } else {
                    "shape.ellipse"
                },
                json!({"x":x,"y":y,"width":width,"height":height}),
            ),
            "line" => (
                "shape.line",
                json!({"x1":a.start[0],"y1":a.start[1],"x2":a.end[0],"y2":a.end[1]}),
            ),
            "polygon" => (
                "shape.polygon",
                json!({"cx":a.start[0],"cy":a.start[1],"radius":a.length(),"sides":6}),
            ),
            "star" => (
                "shape.star",
                json!({"cx":a.start[0],"cy":a.start[1],"radius1":a.length(),"radius2":a.length()*0.42,"points":5}),
            ),
            "text" => (
                "text.create",
                json!({"x":a.start[0],"y":a.start[1],"text":a.text,"size":a.size}),
            ),
            "pencil" => ("path.create", json!({"d":a.ink()?.to_svg(),"closed":false})),
            "pline.finish" | "pline.close" => (
                "path.create",
                json!({"anchors":a.vertices.iter().map(|[x,y]|json!({"x":x,"y":y})).collect::<Vec<_>>(),"closed":cmd=="pline.close"}),
            ),
            "text.edit" => {
                let (id, t) = self.selected_text().context("문자를 선택하세요.")?;
                let old = t.plain_text();
                if old == a.detail {
                    return Ok(());
                }
                let (start, end, insert) = text_change(&old, &a.detail);
                (
                    "text.editRange",
                    json!({"id":id,"start":start,"end":end,"insert":insert}),
                )
            }
            _ if cmd.starts_with("node.") => return self.edit_grip(cmd, a),
            "text.font" => ("text.setStyle", json!({"font":a.detail})),
            "text.tracking" => ("text.setStyle", json!({"tracking":value(&a.detail)?})),
            "text.left" | "text.center" | "text.right" => (
                "text.setStyle",
                json!({"justify":&cmd[5..],"keepPosition":true}),
            ),
            "text.size" => ("text.setStyle", json!({"size":positive(&a.detail)?})),
            "arrange.front" => ("object.arrange.bringToFront", json!({})),
            "arrange.back" => ("object.arrange.sendToBack", json!({})),
            "bool.union" => ("object.pathfinder.unite", json!({})),
            "bool.subtract" => ("object.pathfinder.minusFront", json!({})),
            "bool.intersect" => ("object.pathfinder.intersect", json!({})),
            _ if cmd.starts_with("align.") => {
                let edge = &cmd[6..];
                let axis = if matches!(edge, "top" | "bottom" | "vcenter") {
                    "vertical"
                } else {
                    "horizontal"
                };
                (
                    "object.align",
                    json!({(axis):if edge.ends_with("center"){"center"}else{edge}}),
                )
            }
            "move" => ("object.move", json!({"dx":dx,"dy":dy})),
            "rotate" => ("object.rotate", json!({"angle":a.angle})),
            "scale" => (
                "object.scale",
                json!({"sx":value(&a.detail)?,"sy":value(&a.detail)?}),
            ),
            "delete" => ("edit.clear", json!({})),
            "duplicate" => ("edit.duplicate", json!({"dx":16,"dy":16})),
            _ if cmd.starts_with("visible.") || cmd.starts_with("lock.") => {
                let (op, id) = cmd.split_once('.').context("레이어를 확인하세요.")?;
                let id = id.parse::<u64>()?;
                let n = self
                    .state()
                    .doc
                    .layers
                    .iter()
                    .find(|n| n.id.0 == id)
                    .context("레이어를 확인하세요.")?;
                let (property, on) = if op == "visible" {
                    ("visible", !n.visible)
                } else {
                    ("locked", !n.locked)
                };
                ("layer.setProps", json!({"id":id,(property):on}))
            }
            "layer.add" => ("layer.new", json!({"name":a.detail})),
            "artboard.add" => {
                let [_, top, right, bottom] = self.bounds();
                (
                    "artboard.new",
                    json!({"x":right+48.,"y":top,"width":960.,"height":bottom-top}),
                )
            }
            "object.group"
            | "object.ungroup"
            | "paint.swap"
            | "appearance.addFill"
            | "appearance.addStroke" => (cmd, json!({})),
            "style" => return self.style(a, false),
            _ => bail!("사용할 수 없는 벡터 편집 명령입니다."),
        };
        let result = self.command(id, args)?;
        if id.starts_with("shape.") || matches!(id, "text.create" | "path.create") {
            if let Some(node) = result["id"].as_u64() {
                self.command("select.set", json!({"ids":[node]}))?;
            }
            if id == "text.create" {
                self.command("paint.setFill", json!({"color":a.fill}))?;
            } else {
                self.style(
                    a,
                    id == "shape.line" || matches!(cmd, "pline.finish" | "pencil"),
                )?;
            }
        }
        Ok(())
    }
}
impl Model for Vector {
    fn clear_node(&mut self) {
        self.grip = None;
    }
    fn node_pick(&mut self, at: XY, tol: f64) -> Result<bool> {
        self.pick_grip(at, tol)
    }
    fn node_overlay(&self, scene: &mut Scene, cam: Camera, delta: Option<XY>) {
        self.draw_grips(scene, cam, delta)
    }
    fn extension(&self) -> &'static str {
        "vectorcraft"
    }
    fn tools(&self) -> &'static [(&'static str, &'static str)] {
        &[
            ("node", "기준점 편집"),
            ("rect", "사각형"),
            ("ellipse", "타원"),
            ("line", "선"),
            ("pline", "폴리선"),
            ("pencil", "연필"),
            ("polygon", "다각형"),
            ("star", "별"),
            ("text", "문자"),
        ]
    }
    fn bounds(&self) -> Area {
        self.state()
            .doc
            .artboards
            .iter()
            .map(|b| b.rect)
            .reduce(|a, b| a.union(b))
            .map(|r| [r.x0, r.y0, r.x1, r.y1])
            .unwrap_or([0., 0., 960., 640.])
    }
    fn count(&self) -> usize {
        self.state().selection.objects.len()
    }
    fn selected(&self) -> Vec<Area> {
        let state = self.state();
        state
            .doc
            .bounds_of(&state.selection.objects, true)
            .map(|r| vec![[r.x0, r.y0, r.x1, r.y1]])
            .unwrap_or_default()
    }
    fn select(&mut self, at: XY, tolerance: f64, add: bool) -> Result<()> {
        let opts = HitOptions {
            tol: tolerance,
            outline: self.outline,
            ..Default::default()
        };
        let hit = hit::hit_test(&self.state().doc, Point::new(at[0], at[1]), opts);
        if let Some(hit) = hit {
            let id = hit.top_object(None).0;
            if add {
                self.command("select.toggle", json!({"id":id}))?;
            } else {
                self.command("select.set", json!({"ids":[id]}))?;
            }
        } else if !add {
            self.command("select.set", json!({"ids":[]}))?;
        }
        Ok(())
    }
    fn render(&self, c: Camera) -> Result<RgbaImage> {
        let [x, y] = c.world([0., 0.]);
        let mat = Affine::scale(c.zoom) * Affine::translate((-x, -y));
        let opts = RenderOptions {
            background: Some([222, 230, 241, 255]),
            artboards: true,
            outline: self.outline,
            ..Default::default()
        };
        let out = file_access::confine(self.access.as_ref(), || {
            self.renderer
                .borrow_mut()
                .render(&self.state().doc, c.width, c.height, mat, &opts)
        });
        RgbaImage::from_raw(out.width, out.height, out.pixels)
            .context("벡터 미리보기를 만들 수 없습니다.")
    }
    fn apply(&mut self, cmd: &str, a: &Params) -> Result<bool> {
        if !cmd.starts_with("node.") && cmd != "outline" {
            self.grip = None;
        }
        if let Some(id) = cmd.strip_prefix("layer.")
            && id != "add"
        {
            self.command("layer.setCurrent", json!({"id":id.parse::<u64>()?}))?;
            return Ok(false);
        }
        if cmd == "outline" {
            self.outline = !self.outline;
            return Ok(false);
        }
        if cmd == "select.all" {
            self.command("select.all", json!({}))?;
            return Ok(false);
        }
        let rev = self.state().revision;
        self.session.begin_undo_group();
        let result = self.edit(cmd, a);
        self.session.end_undo_group(result.is_err());
        result?;
        Ok(self.state().revision != rev)
    }
    fn undo(&mut self, redo: bool) -> Result<()> {
        self.grip = None;
        self.command(if redo { "edit.redo" } else { "edit.undo" }, json!({}))?;
        Ok(())
    }
    fn options(&self) -> Vec<Control> {
        let mut out = vec![
            Control::section("오브젝트"),
            Control::choice("outline", "윤곽선 보기", self.outline),
        ];
        if self.grip.is_some() {
            out.extend([
                Control::button("node.smooth", "부드러운 점으로"),
                Control::button("node.corner", "모서리 점으로"),
                Control::button("node.delete", "기준점 삭제"),
            ]);
        }
        if let Some((_, t)) = self.selected_text() {
            out.extend([
                Control::field("text.edit", "문자 변경", t.plain_text()),
                Control::field("text.font", "글꼴", &t.first_style().font_family),
                Control::field(
                    "text.tracking",
                    "자간 (1/1000 em)",
                    t.first_style().tracking,
                ),
                Control::button("text.left", "문단 왼쪽 정렬"),
                Control::button("text.center", "문단 가운데 정렬"),
                Control::button("text.right", "문단 오른쪽 정렬"),
                Control::field("text.size", "글자 크기", t.first_style().size),
            ]);
        }
        if !self.state().selection.objects.is_empty() {
            out.extend([
                Control::field("scale", "배율 %", "100"),
                Control::button("object.group", "그룹으로 묶기"),
                Control::button("object.ungroup", "그룹 해제"),
                Control::button("paint.swap", "선과 채우기 바꾸기"),
                Control::button("appearance.addFill", "채우기 추가"),
                Control::button("appearance.addStroke", "선 추가"),
            ]);
            // New rows can have exactly the same paint as the previous row.
            if let [id] = self.state().selection.objects.as_slice()
                && let Some(node) = self.state().doc.node(*id)
            {
                let rows = &node.appearance.items;
                let fills = rows.iter().filter(|item| item.is_fill()).count();
                out.push(Control::note(format!(
                    "채우기 {fills}개 · 선 {}개",
                    rows.len() - fills
                )));
            }
        }
        out.extend([
            Control::section("레이어"),
            Control::field("layer.add", "새 레이어", ""),
        ]);
        let state = self.state();
        for n in state.doc.layers.iter().rev().take(96) {
            let id = n.id.0;
            out.extend([
                Control::choice(
                    format!("layer.{id}"),
                    n.name.as_deref().unwrap_or("레이어"),
                    state.active_layer == Some(n.id),
                ),
                Control::choice(format!("visible.{id}"), "표시", n.visible),
                Control::choice(format!("lock.{id}"), "잠금", n.locked),
            ]);
        }
        out.extend([
            Control::section("작업 영역"),
            Control::button(
                "artboard.add",
                format!(
                    "아트보드 추가 · 현재 {}개",
                    self.state().doc.artboards.len()
                ),
            ),
            Control::section("내보내기"),
        ]);
        for ext in ["svg", "png", "pdf", "ai", "eps", "dxf", "jpg"] {
            out.push(Control::export(ext, ext.to_uppercase(), ext));
        }
        out
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        let ext = if format.is_empty() {
            self.extension()
        } else {
            format
        };
        let fmt = fileio::format_for_name(&format!("drawing.{ext}"))
            .context("지원하지 않는 벡터 형식입니다.")?;
        let bytes = file_access::confine(self.access.as_ref(), || {
            fileio::encode(&self.state().doc, fmt.id, &json!({}))
        })?;
        std::fs::write(path, bytes)?;
        Ok(())
    }
}

#[cfg(test)]
#[test]
fn direction_handle_moves_without_moving_anchor() -> Result<()> {
    let mut v = Vector::open(None)?;
    let mut a = Board::new(Box::new(Vector::open(None)?)).args;
    a.vertices = vec![[10., 10.], [110., 60.], [210., 10.]];
    v.apply("pline.finish", &a)?;
    assert!(v.node_pick([110., 60.], 1.)?);
    v.apply("node.smooth", &a)?;
    let id = v.state().selection.objects[0];
    let middle = |v: &Vector| {
        v.state()
            .doc
            .node(id)
            .unwrap()
            .path_data()
            .unwrap()
            .subpaths[0]
            .anchors[1]
    };
    let before = middle(&v);
    assert_ne!(before.h_out, before.p);
    a.start = [before.h_out.x, before.h_out.y];
    a.end = [a.start[0], a.start[1] + 15.];
    assert!(v.node_pick(a.start, 0.1)?);
    v.apply("node.move", &a)?;
    let after = middle(&v);
    assert_eq!(after.p, before.p);
    assert!((after.h_out.y - before.h_out.y - 15.).abs() < 1e-6);
    v.undo(false)?;
    assert_eq!(middle(&v).h_out, before.h_out);
    Ok(())
}
