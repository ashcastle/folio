use super::*;
use figcraft_doc::{ExportFormat, NodeId};
use figcraft_engine::{Session, cmd::file};
use figcraft_geom::{Point, Rect};

pub(super) struct Fig {
    session: Session,
    warnings: Vec<String>,
    outline: bool,
}
fn area(r: Rect) -> Area {
    [r.x0, r.y0, r.x1, r.y1]
}
impl Fig {
    pub fn open(path: Option<&Path>) -> Result<Self> {
        let mut warnings = vec![];
        let session = if let Some(path) = path {
            let data = load(path)?;
            if path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("figcraft"))
            {
                let loaded = figcraft_format::load_bytes_with_versions(&data)?;
                warnings = loaded.issues;
                if loaded.images_past_budget > 0 {
                    warnings.push("일부 이미지가 메모리 제한을 초과했습니다.".into());
                }
                let mut s = Session::with_document(loaded.doc);
                let ds = s.ds_mut()?;
                ds.versions = loaded.versions;
                ds.branches = loaded.branches;
                s
            } else {
                let (doc, issues) = file::load_bytes(&data, file_name(path)?)?;
                warnings = issues;
                Session::with_document(doc)
            }
        } else {
            Session::new()
        };
        session.page()?;
        Ok(Self {
            session,
            warnings,
            outline: false,
        })
    }
    fn items(&self) -> Vec<NodeId> {
        let mut ids = self.session.selection();
        if ids.is_empty()
            && let Ok(doc) = self.session.doc()
            && let Ok(page) = self.session.page()
            && let Some(page) = doc.node(page)
        {
            ids = page.children.clone();
        }
        ids
    }
}
impl Model for Fig {
    fn extension(&self) -> &'static str {
        "figcraft"
    }
    fn can_replace(&self) -> bool {
        self.warnings.is_empty()
    }
    fn tools(&self) -> &'static [(&'static str, &'static str)] {
        &[
            ("frame", "프레임"),
            ("section", "섹션"),
            ("rect", "사각형"),
            ("ellipse", "타원"),
            ("line", "선"),
            ("arrow", "화살표"),
            ("pline", "폴리선"),
            ("pencil", "연필"),
            ("polygon", "다각형"),
            ("star", "별"),
            ("text", "텍스트"),
        ]
    }
    fn bounds(&self) -> Area {
        self.session
            .ds()
            .ok()
            .and_then(|state| state.doc.page_content_bounds(state.page))
            .filter(|r| r.width() > 0. || r.height() > 0.)
            .map(area)
            .unwrap_or([0., 0., 1280., 800.])
    }
    fn selected(&self) -> Vec<Area> {
        let Ok(doc) = self.session.doc() else {
            return vec![];
        };
        self.session
            .selection()
            .into_iter()
            .filter_map(|id| doc.world_bounds(id).map(area))
            .collect()
    }
    fn select(&mut self, at: XY, tolerance: f64, add: bool) -> Result<()> {
        let ds = self.session.ds()?;
        let mut ids = if add {
            self.session.selection()
        } else {
            vec![]
        };
        if let Some(hit) = ds
            .doc
            .hit_test(ds.page, Point::new(at[0], at[1]), tolerance, None)
        {
            if ids.contains(&hit) {
                ids.retain(|id| *id != hit);
            } else {
                ids.push(hit);
            }
        }
        self.session.set_selection(ids);
        Ok(())
    }
    fn render(&self, c: Camera) -> Result<RgbaImage> {
        let [x, y] = c.world([0., 0.]);
        let view = figcraft_render::View {
            origin: (x, y),
            scale: c.zoom,
            width: c.width,
            height: c.height,
        };
        let state = self.session.ds()?;
        let opts = figcraft_render::Options {
            outline_mode: self.outline,
            ..Default::default()
        };
        let pix = figcraft_render::render_view(&state.doc, state.page, &view, &opts)
            .context("디자인을 그릴 수 없습니다.")?;
        from_pixmap(pix)
    }
    fn apply(&mut self, cmd: &str, a: &Params) -> Result<bool> {
        if cmd == "outline" {
            self.outline = !self.outline;
            return Ok(false);
        }
        if cmd == "select.all" {
            self.session.execute("select.all", &json!({}))?;
            return Ok(false);
        }
        if let Some(index) = cmd.strip_prefix("page.select.") {
            self.session
                .execute("page.select", &json!({"index":index.parse::<usize>()?}))?;
            return Ok(false);
        }
        if let Some(index) = cmd.strip_prefix("item.") {
            let index = index.parse::<usize>()?;
            let ds = self.session.ds()?;
            let node = ds
                .doc
                .node(ds.page)
                .and_then(|n| n.children.get(index))
                .copied()
                .context("레이어가 없습니다.")?;
            self.session.set_selection(vec![node]);
            return Ok(false);
        }
        let [x, y, u, v] = a.rect();
        let (width, height) = ((u - x).max(1.), (v - y).max(1.));
        let [dx, dy] = a.delta();
        let ids = self.session.selection();
        let rev = self.session.ds()?.revision;
        let mut props = json!({"stroke":if a.weight==0.{"none"}else{a.stroke.as_str()},"strokeWeight":a.weight});
        if !matches!(cmd, "line" | "arrow" | "pline.finish" | "pencil") {
            props["fill"] = json!(a.fill);
        }
        let (id, args) = match cmd {
            "section" => (
                "node.create",
                json!({"type":"section","x":x,"y":y,"width":width,"height":height,"name":"섹션"}),
            ),
            "frame" => (
                "frame.create",
                json!({"x":x,"y":y,"width":width,"height":height,"name":"프레임"}),
            ),
            "rect" | "ellipse" | "star" | "polygon" => (
                match cmd {
                    "rect" => "shape.rectangle",
                    "star" => "shape.star",
                    "polygon" => "shape.polygon",
                    _ => "shape.ellipse",
                },
                json!({"x":x,"y":y,"width":width,"height":height}),
            ),
            "pencil" => (
                "vector.create",
                json!({"path":a.ink()?.to_svg(),"closed":false,"props":{"fills":[],"strokeCap":"round","strokeJoin":"round"}}),
            ),
            "pline.finish" | "pline.close" => (
                "vector.create",
                json!({"points":a.vertices,"closed":cmd=="pline.close"}),
            ),
            "line" | "arrow" => (
                if cmd == "arrow" {
                    "shape.arrow"
                } else {
                    "shape.line"
                },
                json!({"x":a.start[0]+(dx-a.length())*0.5,"y":a.start[1]+dy*0.5,"width":a.length(),"props":{"rotation":-dy.atan2(dx).to_degrees()}}),
            ),
            "text" => (
                "text.create",
                json!({"x":a.start[0],"y":a.start[1],"text":a.text,"props":{"fontSize":a.size,"fill":a.fill}}),
            ),
            "text.edit" => ("text.set", json!({"ids":ids,"text":a.detail})),
            "text.size" => (
                "node.set",
                json!({"ids":ids,"props":{"fontSize":positive(&a.detail)?}}),
            ),
            "gap" | "padding" => (
                "node.set",
                json!({"ids":ids,"props":{(cmd):value(&a.detail)?}}),
            ),
            "bool.union" | "bool.subtract" | "bool.intersect" | "arrange.tidy" => {
                (cmd, json!({"ids":ids}))
            }
            _ if cmd.starts_with("align.") => (cmd, json!({"ids":ids})),
            "move" => ("transform.move", json!({"ids":ids,"dx":dx,"dy":dy})),
            "rotate" => ("transform.rotate", json!({"ids":ids,"degrees":a.angle})),
            "width" | "height" => (
                "transform.resize",
                json!({"ids":ids,(cmd):value(&a.detail)?}),
            ),
            "style" => ("node.set", json!({"ids":ids,"props":props})),
            "rename" => ("node.set", json!({"ids":ids,"props":{"name":a.detail}})),
            "corner" => (
                "node.set",
                json!({"ids":ids,"props":{"cornerRadius":value(&a.detail)?}}),
            ),
            "layout.vertical" | "layout.horizontal" => {
                ("layout.add", json!({"ids":ids,"direction":&cmd[7..]}))
            }
            "object.group" | "object.ungroup" | "arrange.front" | "arrange.back"
            | "component.create" | "layout.remove" => (cmd, json!({"ids":ids})),
            "delete" => ("edit.delete", json!({"ids":ids})),
            "duplicate" => ("edit.duplicate", json!({"ids":ids,"dx":16,"dy":16})),
            "page.new" => ("page.add", json!({"name":a.detail})),
            "page.rename" => ("page.rename", json!({"name":a.detail})),
            "page.background" => ("page.setBackground", json!({"color":a.fill})),
            _ => bail!("사용할 수 없는 화면 디자인 명령입니다."),
        };
        self.session.grouped("디자인 편집", |s| {
            let result = s.execute(id, &args)?;
            if (id.starts_with("shape.")
                || matches!(
                    id,
                    "vector.create" | "text.create" | "frame.create" | "node.create"
                ))
                && let Some(node) = result["id"].as_u64()
            {
                s.set_selection(vec![NodeId(node)]);
                if !matches!(cmd, "frame" | "section" | "text") {
                    s.execute("node.set", &json!({"ids":[node],"props":props}))?;
                }
            }
            Ok(())
        })?;
        Ok(self.session.ds()?.revision != rev)
    }
    fn undo(&mut self, redo: bool) -> Result<()> {
        if redo {
            self.session.redo()?;
        } else {
            self.session.undo()?;
        }
        Ok(())
    }
    fn options(&self) -> Vec<Control> {
        let mut out = vec![];
        if !self.warnings.is_empty() {
            out.push(Control::note(
                "일부 요소를 변환했습니다. 새 사본으로 저장하세요.",
            ));
        }
        let Ok(ds) = self.session.ds() else {
            return out;
        };
        if let Some(id) = self.session.selection().first()
            && let Some(node) = ds.doc.node(*id)
        {
            out.extend([
                Control::section("레이어"),
                Control::field("rename", "이름", &node.name),
            ]);
            if ds.selection.len() == 1
                && let Some(t) = node.kind.text()
            {
                out.extend([
                    Control::field("text.edit", "문자 변경", &t.characters),
                    Control::field("text.size", "글자 크기", t.style.font_size),
                ]);
            }
            if let Some(layout) = &node.layout {
                out.extend([
                    Control::field("gap", "간격", layout.gap),
                    Control::field("padding", "전체 여백", layout.padding[0]),
                ]);
            }
            if let Some(b) = ds.doc.world_bounds(*id) {
                out.extend([
                    Control::field("width", "폭", format!("{:.1}", b.width())),
                    Control::field("height", "높이", format!("{:.1}", b.height())),
                ]);
            }
            out.extend([
                Control::field("corner", "모서리", "0"),
                Control::button("arrange.tidy", "간격 정리"),
                Control::button("object.group", "그룹으로 묶기"),
                Control::button("object.ungroup", "그룹 해제"),
                Control::button("component.create", "컴포넌트 만들기"),
                Control::section("자동 레이아웃"),
                Control::button("layout.horizontal", "가로로 배치"),
                Control::button("layout.vertical", "세로로 배치"),
                Control::button("layout.remove", "자동 배치 해제"),
            ]);
        }
        out.extend([
            Control::section("페이지"),
            Control::field("page.new", "새 페이지", ""),
            Control::button("page.background", "채우기로 배경 변경"),
            Control::choice("outline", "윤곽선 보기", self.outline),
        ]);
        for (index, &id) in ds.doc.pages.iter().enumerate().take(64) {
            if let Some(page) = ds.doc.node(id) {
                out.push(Control::choice(
                    format!("page.select.{index}"),
                    &page.name,
                    id == ds.page,
                ));
            }
        }
        if let Some(page) = ds.doc.node(ds.page) {
            out.push(Control::section("레이어 목록"));
            for (index, &id) in page.children.iter().enumerate().rev().take(64) {
                if let Some(node) = ds.doc.node(id) {
                    out.push(Control::choice(
                        format!("item.{index}"),
                        &node.name,
                        ds.selection.contains(&id),
                    ));
                }
            }
        }
        out.push(Control::section("내보내기"));
        for ext in ["png", "svg", "pdf", "jpg", "fig"] {
            out.push(Control::export(ext, ext.to_uppercase(), ext));
        }
        out
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        let ds = self.session.ds()?;
        let bytes = match format {
            "" => file::file_bytes(ds)?,
            "fig" => file::fig_bytes(&ds.doc)?.0,
            _ => {
                let kind = match format {
                    "png" => ExportFormat::Png,
                    "jpg" => ExportFormat::Jpg,
                    "pdf" => ExportFormat::Pdf,
                    "svg" => ExportFormat::Svg,
                    _ => bail!("내보내기 형식을 확인하세요."),
                };
                let ids = self.items();
                ensure!(!ids.is_empty(), "내보낼 개체를 선택하세요.");
                file::export_bytes(&ds.doc, &ids, kind, 1.)?
            }
        };
        std::fs::write(path, bytes)?;
        Ok(())
    }
}
