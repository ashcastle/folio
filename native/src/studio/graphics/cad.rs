//! CAD dimensions and coordinates remain in drawing units. Rebuild the
//! display list only after geometry changes. Selection and zoom reuse it.
use super::*;
use cadcraft_engine::{
    Session,
    doc::Handle,
    geom::Vec2,
    render::{self, DisplayList, raster},
};
use std::cell::OnceCell;

pub(super) struct Cad {
    session: Session,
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
        if let Some(value) = result["handle"].as_str() {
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
    fn y_up(&self) -> bool {
        true
    }
    fn extension(&self) -> &'static str {
        "dxf"
    }
    fn tools(&self) -> &'static [(&'static str, &'static str)] {
        &[
            ("line", "선"),
            ("rect", "사각형"),
            ("circle", "원"),
            ("arc", "호"),
            ("ellipse", "타원"),
            ("text", "문자"),
            ("dimension", "치수"),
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
        if !self.session.selection().is_empty() {
            out.extend([
                Control::field("factor", "배율", "1"),
                Control::field("offset", "평행 복사", "0"),
                Control::button("mirror", "세로축 대칭 복사"),
                Control::field("layer.move", "도면층 이동", ""),
            ]);
        }
        out.extend([
            Control::section("도면층"),
            Control::field("layer.add", "새 도면층", ""),
        ]);
        if let Ok(doc) = self.session.doc() {
            for (index, layer) in doc.layers.iter().take(96).enumerate() {
                out.push(Control::button(
                    format!("layer.{index}"),
                    layer.name.clone(),
                ));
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
            _ if cmd.starts_with("layer.")=>{
                let index=cmd[6..].parse::<usize>()?;
                let name=self.session.doc()?.layers.get(index).context("도면층을 확인하세요.")?.name.clone();
                self.command("layer.current",json!({"name":name}))?;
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
    fn write(&mut self, path: &Path, format: &str) -> Result<()> {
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
