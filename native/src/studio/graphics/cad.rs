//! CAD dimensions and coordinates remain in drawing units. Rebuild the
//! display list only after geometry changes. Selection and zoom reuse it.
use super::*;
use cadcraft_engine::{
    Session,
    doc::{EntityKind, Handle},
    geom::Vec2,
    render::{self, DisplayList, raster},
};
use std::cell::OnceCell;

pub(super) struct Cad {
    session: Session,
    block: String,
    filter: String,
    rotation: f64,
    scale: f64,
    pattern: String,
    hatch_scale: f64,
    hatch_angle: f64,
    list: OnceCell<DisplayList>,
}
fn vec([x, y]: XY) -> Vec2 {
    Vec2 { x, y }
}
impl Cad {
    pub fn open(path: Option<&Path>) -> Result<Self> {
        let mut session = Session::empty();
        if let Some(path) = path {
            let drawing = cadcraft_io::read(&load(path)?, path)?;
            session.open_drawing(drawing, file_name(path)?, None);
        } else {
            session.new_drawing(true);
        }
        Ok(Self {
            session,
            block: String::new(),
            filter: String::new(),
            rotation: 0.,
            scale: 1.,
            pattern: "ANSI31".into(),
            hatch_scale: 1.,
            hatch_angle: 0.,
            list: OnceCell::new(),
        })
    }
    fn list(&self) -> &DisplayList {
        self.list.get_or_init(|| {
            let state = self.session.state().expect("one drawing per CAD session");
            render::build(&state.doc, &state.space, &render::Options::default())
        })
    }
    fn handles(&self) -> Vec<String> {
        self.session
            .selection()
            .into_iter()
            .map(|h| h.hex())
            .collect()
    }
    fn command(&mut self, id: &str, args: Value) -> Result<()> {
        let result = self.session.execute(id, &args)?;
        self.list.take();
        let mut handles = vec![];
        if let Some(all) = result["handles"].as_array() {
            handles.extend(all.iter().filter_map(|v| v.as_str()));
        }
        if let Some(value) = result["handle"]
            .as_str()
            .or_else(|| result["insert"].as_str())
        {
            handles.push(value);
        }
        if !handles.is_empty() {
            self.session.set_selection(
                handles
                    .into_iter()
                    .filter_map(|s| u64::from_str_radix(s, 16).ok().map(Handle))
                    .collect(),
            );
        }
        Ok(())
    }
}
impl Model for Cad {
    fn object_snap(&self, at: XY, tolerance: f64) -> Option<XY> {
        use cadcraft_engine::snap::{mode::*, osnap};
        let p = osnap(
            self.session.doc().ok()?,
            &self.session.space(),
            vec(at),
            tolerance,
            END | MID | CEN | QUA | INT | NOD,
            None,
            false,
        )?
        .point;
        Some([p.x, p.y])
    }
    fn y_up(&self) -> bool {
        true
    }
    fn extension(&self) -> &'static str {
        "dxf"
    }
    fn tools(&self) -> &'static [(&'static str, &'static str)] {
        &[
            ("window", "영역 선택"),
            ("line", "선"),
            ("pline", "폴리선"),
            ("spline", "스플라인"),
            ("rect", "사각형"),
            ("circle", "원"),
            ("arc", "호"),
            ("ellipse", "타원"),
            ("point", "점"),
            ("trim", "자르기"),
            ("extend", "연장"),
            ("text", "문자"),
            ("mtext", "여러 줄 문자"),
            ("block.insert", "블록 삽입"),
            ("hatch", "해치"),
            ("dimension", "정렬 치수"),
            ("dim.horizontal", "수평 치수"),
            ("dim.vertical", "수직 치수"),
            ("dimradius", "반지름 치수"),
            ("dimdiameter", "지름 치수"),
            ("dimangular", "각도 치수"),
            ("measure", "거리"),
        ]
    }
    fn bounds(&self) -> Area {
        let b = &self.list().bounds;
        if b.is_empty() {
            return [-30., -20., 267., 190.];
        }
        let c = b.center();
        let w = b.width().max(10.) * 0.5;
        let h = b.height().max(10.) * 0.5;
        [c.x - w, c.y - h, c.x + w, c.y + h]
    }
    fn count(&self) -> usize {
        self.session.selection().len()
    }
    fn selected(&self) -> Vec<Area> {
        let selected = self.session.selection();
        if selected.is_empty() {
            return vec![];
        }
        let list = self.list();
        let selected: std::collections::HashSet<_> = selected.into_iter().collect();
        let mut area = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for p in list
            .prims
            .iter()
            .filter(|p| selected.contains(&p.handle))
            .flat_map(|p| list.points(p))
        {
            area = [
                area[0].min(p.x),
                area[1].min(p.y),
                area[2].max(p.x),
                area[3].max(p.y),
            ];
        }
        if area[0].is_finite() {
            vec![area]
        } else {
            vec![]
        }
    }
    fn select(&mut self, at: XY, tolerance: f64, add: bool) -> Result<()> {
        let hit = cadcraft_engine::select::pick(
            self.session.doc()?,
            &self.session.space(),
            vec(at),
            tolerance,
        );
        let mut handles = if add {
            self.session.selection()
        } else {
            Vec::new()
        };
        if let Some(hit) = hit {
            if handles.contains(&hit) {
                handles.retain(|h| h != &hit);
            } else {
                handles.push(hit);
            }
        }
        self.session.set_selection(handles);
        Ok(())
    }
    fn render(&self, c: Camera) -> Result<RgbaImage> {
        let view = raster::View {
            center: vec(c.center),
            scale: c.zoom,
            width: c.width,
            height: c.height,
        };
        let options = raster::RasterOptions {
            hairline: 1.45,
            antialias: true,
            ..Default::default()
        };
        let pix =
            raster::render(self.list(), &view, &options).context("도면을 그릴 수 없습니다.")?;
        from_pixmap(pix)
    }
    fn options(&self) -> Vec<Control> {
        let mut out = vec![
            Control::section("도면"),
            Control::note(format!(
                "선택 {}개 · 단위는 도면 설정을 따릅니다.",
                self.session.selection().len()
            )),
        ];
        let editing = self.session.state().ok().and_then(|st| st.block_editor());
        if let Some(name) = editing {
            out.extend([
                Control::section(format!("블록 편집 · {name}")),
                Control::button("block.save", "저장하고 닫기"),
                Control::button("block.discard", "변경 취소하고 닫기"),
            ]);
        }
        if !self.session.selection().is_empty() {
            if let [h] = self.session.selection().as_slice()
                && let Ok(doc) = self.session.doc()
                && let Some(e) = doc.entity(*h)
            {
                match &e.kind {
                    EntityKind::Text(t) => out.extend([
                        Control::field("text.edit", "문자 변경", &t.value),
                        Control::field("text.size", "높이", t.height),
                    ]),
                    EntityKind::MText(t) => out.extend([
                        Control::field("text.edit", "여러 줄 문자", &t.contents),
                        Control::field("text.size", "문자 높이", t.height),
                    ]),
                    EntityKind::Dimension(d) => out.push(Control::field(
                        "text.edit",
                        "치수 문자 (<>는 측정값)",
                        &d.text,
                    )),
                    EntityKind::AttDef(a) => {
                        out.push(Control::field("text.edit", "속성 기본값", &a.text.value))
                    }
                    EntityKind::MLeader(m) => {
                        if let Some(t) = &m.text {
                            out.push(Control::field("text.edit", "지시선 문자", &t.contents))
                        }
                    }
                    EntityKind::Insert(i) if editing.is_none() => out.push(Control::button(
                        "block.edit",
                        format!("블록 정의 편집 · {}", i.block),
                    )),
                    EntityKind::Hatch(_) => {
                        out.push(Control::button("hatch.edit", "아래 해치 설정 적용"))
                    }
                    _ => {}
                }
            }
            out.extend([
                Control::field("cad.color", "색상 번호 / RGB", "ByLayer"),
                Control::button("explode", "분해"),
                Control::field("factor", "배율", "1"),
                Control::field("offset", "평행 복사", "0"),
                Control::button("mirror", "세로축 대칭 복사"),
                Control::field("layer.move", "도면층 이동", ""),
            ]);
        }
        if editing.is_none() {
            out.push(Control::section("블록"));
            if !self.session.selection().is_empty() {
                out.push(Control::field("block.create", "선택을 블록으로 · 이름", ""));
                out.push(Control::note("선택 범위의 중심이 삽입 기준점입니다."));
            }
            if let Ok(doc) = self.session.doc() {
                out.push(Control::field(
                    "block.filter",
                    "블록 이름 검색",
                    &self.filter,
                ));
                let names = doc
                    .blocks
                    .values()
                    .filter(|b| !b.anonymous && !b.name.starts_with('*'))
                    .map(|b| &b.name)
                    .filter(|name| self.filter.is_empty() || name.contains(&self.filter))
                    .take(97);
                for (i, name) in names.enumerate() {
                    if i == 96 {
                        out.push(Control::note("이름 검색으로 블록 목록을 좁히세요."));
                        break;
                    }
                    out.push(Control::choice(
                        format!("block.choose.{name}"),
                        name,
                        self.block == *name,
                    ));
                }
            }
            out.extend([
                Control::field("block.scale", "삽입 배율", self.scale),
                Control::field("block.rotation", "삽입 각도 °", self.rotation),
            ]);
        }
        out.extend([
            Control::section("해치"),
            Control::field("hatch.pattern", "패턴 (ANSI31, SOLID 등)", &self.pattern),
            Control::field("hatch.scale", "패턴 배율", self.hatch_scale),
            Control::field("hatch.angle", "패턴 각도 °", self.hatch_angle),
        ]);
        if !self.session.selection().is_empty() {
            out.push(Control::button("hatch.boundary", "선택한 경계 해치"));
        }
        out.extend([
            Control::section("도면층"),
            Control::field("layer.add", "새 도면층", ""),
        ]);
        if let Ok(doc) = self.session.doc() {
            for (index, layer) in doc.layers.iter().take(96).enumerate() {
                out.extend([
                    Control::choice(
                        format!("layer.{index}"),
                        &layer.name,
                        doc.header.str("CLAYER", "0") == layer.name,
                    ),
                    Control::choice(format!("visible.{index}"), "표시", layer.on),
                    Control::choice(format!("lock.{index}"), "잠금", layer.locked),
                    Control::choice(format!("freeze.{index}"), "동결", layer.frozen),
                ]);
            }
        }
        out.extend([
            Control::section("내보내기"),
            Control::export("dwg", "DWG 도면", "dwg"),
            Control::export("pdf", "PDF 도면", "pdf"),
            Control::export("svg", "SVG 벡터", "svg"),
            Control::export("png", "PNG 이미지", "png"),
        ]);
        out
    }
    fn apply(&mut self, cmd: &str, a: &Params) -> Result<bool> {
        let (p, q) = (a.start, a.end);
        let before = self.session.state()?.doc.clone();
        let handles = self.handles();
        let center = self
            .selected()
            .first()
            .map(|&[x, y, u, v]| [(x + u) * 0.5, (y + v) * 0.5])
            .unwrap_or(p);
        match cmd {
            "block.create"=>{
                let name=a.detail.trim();
                ensure!(!handles.is_empty()&&!name.is_empty(),"객체를 선택하고 블록 이름을 입력하세요.");
                ensure!(self.session.doc()?.block(name).is_none(),"이미 사용 중인 블록 이름입니다.");
                self.command("block",json!({"name":name,"base":center,"handles":handles,"keep":"convert"}))?;
                self.block=name.into();
            }
            _ if cmd.starts_with("block.choose.")=>{
                let name=&cmd["block.choose.".len()..];
                ensure!(self.session.doc()?.block(name).is_some(),"블록을 확인하세요.");
                self.block=name.into();return Ok(false);
            }
            "block.filter"=>self.filter=a.detail.trim().to_owned(),
            "block.scale"=>self.scale=positive(&a.detail)?,
            "block.rotation"=>self.rotation=value(&a.detail)?,
            "block.insert"=>{
                ensure!(self.session.state()?.block_editor().is_none()&&self.session.doc()?.block(&self.block).is_some(),"도면에서 삽입할 블록을 선택하세요.");
                self.command("insert",json!({"name":self.block,"at":p,"scale":self.scale,"rotation":self.rotation}))?;
            }
            "block.edit"=>{
                ensure!(self.session.state()?.block_editor().is_none()&&handles.len()==1,"블록 하나를 선택하세요.");
                self.command("bedit",json!({"handle":handles[0]}))?;
                return Ok(false);
            }
            "block.save"|"block.discard"=>{
                let save=cmd=="block.save";
                let changed=save&&self.session.state()?.block_unsaved();
                self.command("bclose",json!({"save":save}))?;
                return Ok(changed);
            }
            "hatch.pattern"=>self.pattern=a.detail.trim().to_ascii_uppercase(),
            "hatch.scale"=>self.hatch_scale=positive(&a.detail)?,
            "hatch.angle"=>self.hatch_angle=value(&a.detail)?,
            "hatch"|"hatch.boundary"|"hatch.edit"=>{
                let mut args=json!({"pattern":self.pattern,"scale":self.hatch_scale,"angle":self.hatch_angle});
                if cmd=="hatch"{args["points"]=json!([p]);}else{ensure!(!handles.is_empty(),"경계 또는 해치를 선택하세요.");args["handles"]=json!(handles);}
                self.command(if cmd=="hatch.edit"{"hatchedit"}else{"hatch"},args)?;
            }
            "mtext"=>self.command("mtext",json!({"at":p,"height":a.size,"width":(p[0]-q[0]).abs(),"text":a.text}))?,
            "dim.horizontal"|"dim.vertical"=>{
                let vertical=cmd=="dim.vertical";
                let at=if vertical {[p[0].max(q[0])+6.,(p[1]+q[1])/2.]}else{[(p[0]+q[0])/2.,p[1].max(q[1])+6.]};
                self.command("dimlinear",json!({"p1":p,"p2":q,"at":at,"rotation":if vertical{90.}else{0.}}))?;
            }
            "dimradius"|"dimdiameter"=>self.command(cmd,json!({"center":p,"point":q}))?,
            "dimangular"=>{ensure!(handles.len()==2,"선 두 개를 선택하세요.");self.command(cmd,json!({"lines":handles,"at":p}))?;}
            "pline.finish"|"pline.close"=>self.command("pline",json!({"vertices":a.vertices,"closed":cmd=="pline.close"}))?,
            "trim"|"extend"=>self.command(cmd,json!({"handle":handles.first().context("편집할 선을 클릭하세요.")?,"pick":p}))?,
            "explode"=>self.command(cmd,json!({"handles":handles}))?,
            "text.edit"=>self.command("textedit",json!({"handle":handles.first().context("문자를 선택하세요.")?,"text":a.detail}))?,
            "text.size"=>self.command("properties.set",json!({"handles":handles,"height":positive(&a.detail)?}))?,
            "cad.color"=>self.command("properties.set",json!({"handles":handles,"color":a.detail}))?,
            "window"=>{
                let bounds=cadcraft_engine::geom::Bounds2::from_points([vec(p),vec(q)]);
                let ids=cadcraft_engine::select::select_window(self.session.doc()?,&self.session.space(),bounds,q[0]<p[0]);
                self.session.set_selection(ids);
                return Ok(false);
            }
            "point"=>self.command(cmd,json!({"at":p}))?,
            "pline.spline"|"spline.close"=>self.command("spline",json!({"fit":a.vertices,"closed":cmd=="spline.close"}))?,
            "line"=>self.command("line",json!({"points":[p,q]}))?,
            "rect"=>self.command("rectang",json!({"p1":p,"p2":q}))?,
            "circle"=>self.command("circle",json!({"center":p,"radius":a.length()}))?,
            "arc"=>self.command("arc",json!({"center":p,"radius":a.length(),"start":0.,"end":a.angle}))?,
            "ellipse"=>{
                let [x,y,u,v]=a.rect();
                let (rx,ry)=((u-x)*0.5,(v-y)*0.5);
                ensure!(rx.min(ry)>0.,"타원의 폭과 높이를 확인하세요.");
                let major=if rx>=ry{[rx,0.]}else{[0.,ry]};
                self.command("ellipse",json!({"center":[x+rx,y+ry],"major":major,"ratio":rx.min(ry)/rx.max(ry)}))?;
            }
            "text"=>self.command("text",json!({"at":p,"text":a.text,"height":a.size}))?,
            "dimension"=>{
                let pos=[(p[0]+q[0])*0.5,(p[1]+q[1])*0.5];
                let d=a.length().max(1.);
                let shift=(d*0.12).max(6.);
                self.command("dimaligned",json!({"p1":p,"p2":q,"at":[pos[0]-(q[1]-p[1])/d*shift,pos[1]+(q[0]-p[0])/d*shift]}))?;
            }
            "move"=>self.command("move",json!({"handles":handles,"from":p,"to":q}))?,
            "delete"=>{if handles.is_empty(){return Ok(false);} self.command("erase",json!({"handles":handles}))?;self.session.set_selection(vec![]);}
            "duplicate"=>self.command("copy",json!({"handles":handles,"delta":[10.,-10.]}))?,
            "rotate"=>self.command("rotate",json!({"handles":handles,"base":center,"angle":a.angle}))?,
            "factor"=>self.command("scale",json!({"handles":handles,"base":center,"factor":value(&a.detail)?}))?,
            "offset"=>self.command("offset",json!({"handle":handles.first().context("선을 선택하세요.")?,"distance":value(&a.detail)?,"side":q}))?,
            "mirror"=>self.command("mirror",json!({"handles":handles,"p1":center,"p2":[center[0],center[1]+1.],"erase":false}))?,
            "layer.add"=>self.command("layer.new",json!({"name":a.detail}))?,
            "layer.move"=>self.command("properties.set",json!({"handles":handles,"layer":a.detail}))?,
            "select.all"=>{
                let mut handles:Vec<_>=self.list().prims.iter().map(|p|p.handle).filter(|h|h.0!=0).collect();
                handles.sort_unstable_by_key(|h|h.0);
                handles.dedup();
                self.session.set_selection(handles);
                return Ok(false);
            }
            _ if cmd.contains('.')=>{
                let (op,index)=cmd.split_once('.').unwrap();
                let l=self.session.doc()?.layers.get(index.parse::<usize>()?).context("도면층을 확인하세요.")?;
                let mut args=json!({"name":l.name});
                match op{
                    "visible"=>args["on"]=json!(!l.on),
                    "lock"=>args["locked"]=json!(!l.locked),
                    "freeze"=>args["frozen"]=json!(!l.frozen),
                    "layer"=>{},
                    _=>bail!("도면층 명령을 확인하세요."),
                }
                self.command(if op=="layer"{"layer.current"}else{"layer.set"},args)?;
                self.session.set_selection(vec![]);
            }
            _=>bail!("이 도면에서 사용할 수 없는 명령입니다."),
        }
        Ok(!Arc::ptr_eq(&before, &self.session.state()?.doc))
    }
    fn undo(&mut self, redo: bool) -> Result<()> {
        if redo {
            self.session.redo()?;
        } else {
            self.session.undo()?;
        }
        self.list.take();
        Ok(())
    }
    fn recover(&mut self, path: &Path) -> Result<()> {
        let drawing = self.session.state()?.recovery_drawing()?;
        let bytes = cadcraft_io::write(&drawing, path)?;
        cadcraft_io::read(&bytes, path)?;
        std::fs::write(path, bytes)?;
        Ok(())
    }
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
        ensure!(
            self.session.state()?.block_editor().is_none(),
            "블록 편집을 닫은 후 도면을 저장하세요."
        );
        let doc = self.session.doc()?;
        let bytes = match format {
            "pdf" => cadcraft_io::pdf(doc, &self.session.space(), &Default::default())?,
            "" | "dwg" | "svg" | "png" => cadcraft_io::write(doc, path)?,
            _ => bail!("도면의 내보내기 형식을 확인하세요."),
        };
        if format.is_empty() {
            cadcraft_io::read(&bytes, path).context("새 DXF 파일을 확인할 수 없습니다.")?;
        }
        std::fs::write(path, bytes)?;
        Ok(())
    }
}
