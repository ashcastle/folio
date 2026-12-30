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
    fn style(&mut self, a: &Params, line: bool) -> Result<()> {
        if !line {
            self.command("paint.setFill", json!({"color":a.fill}))?;
        }
        self.command("paint.setStroke", json!({"color":a.stroke}))?;
        self.command("stroke.set", json!({"weight":a.weight.max(0.01)}))?;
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
            "move" => ("object.move", json!({"dx":dx,"dy":dy})),
            "rotate" => ("object.rotate", json!({"angle":a.angle})),
            "scale" => (
                "object.scale",
                json!({"sx":value(&a.detail)?,"sy":value(&a.detail)?}),
            ),
            "delete" => ("edit.clear", json!({})),
            "duplicate" => ("edit.duplicate", json!({"dx":16,"dy":16})),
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
        if id.starts_with("shape.") || id == "text.create" {
            if let Some(node) = result["id"].as_u64() {
                self.command("select.set", json!({"ids":[node]}))?;
            }
            if id == "text.create" {
                self.command("paint.setFill", json!({"color":a.fill}))?;
            } else {
                self.style(a, id == "shape.line")?;
            }
        }
        Ok(())
    }
}
impl Model for Vector {
    fn extension(&self) -> &'static str {
        "vectorcraft"
    }
    fn tools(&self) -> &'static [(&'static str, &'static str)] {
        &[
            ("rect", "사각형"),
            ("ellipse", "타원"),
            ("line", "선"),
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
        self.command(if redo { "edit.redo" } else { "edit.undo" }, json!({}))?;
        Ok(())
    }
    fn options(&self) -> Vec<Control> {
        let mut out = vec![
            Control::section("오브젝트"),
            Control::choice("outline", "윤곽선 보기", self.outline),
        ];
        if !self.state().selection.objects.is_empty() {
            out.extend([
                Control::field("scale", "배율 %", "100"),
                Control::button("object.group", "그룹으로 묶기"),
                Control::button("object.ungroup", "그룹 해제"),
                Control::button("paint.swap", "선과 채우기 바꾸기"),
            ]);
        }
        out.extend([
            Control::section("작업 영역"),
            Control::field("layer.add", "새 레이어", ""),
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
