//! Editable horizontal point text. The same baseline transform and cached
//! pixels are written to PhotoCraft, so opening or moving a type layer never
//! needs the original font. New runs use the bundled Korean-capable family.
use super::*;
use cosmic_text::{Attrs, Buffer, FontSystem, Metrics, Shaping, SwashCache, Wrap, fontdb};
use serde_json::{Value, json};
use std::cell::RefCell;

struct Fonts {
    system: FontSystem,
    family: String,
}

impl Fonts {
    fn load() -> Result<Self> {
        let mut db = fontdb::Database::new();
        let bytes = crate::tools::read_font(&crate::tools::font_path())
            .context("Folio 글꼴을 확인하지 못했습니다.")?;
        db.load_font_data(bytes);
        let family = db
            .faces()
            .find_map(|face| face.families.first().map(|f| f.0.clone()))
            .context("Folio 글꼴을 확인하세요.")?;
        db.set_sans_serif_family(family.clone());
        Ok(Self {
            system: FontSystem::new_with_locale_and_db("ko-KR".into(), db),
            family,
        })
    }
}

thread_local! {
    // A serial tab worker drops its font data when its document closes.
    // Do not load fonts at all on the photo editor's startup path.
    static FONTS: RefCell<Option<Fonts>> = const { RefCell::new(None) };
}

#[derive(Clone)]
pub(super) struct Type {
    pub body: String,
    pub size: f32,
    pub ink: Color,
    family: String,
    // 2x3 column-major matrix. Translation is the baseline in layer pixels.
    m: [f64; 6],
}

impl Type {
    pub(super) fn validate(&self) -> Result<()> {
        ensure!(
            !self.body.trim().is_empty()
                && self.body.len() <= 4096
                && self.body.lines().count() <= 64
                && self
                    .body
                    .chars()
                    .all(|c| !c.is_control() || matches!(c, '\n' | '\t')),
            "문자를 입력하세요. 최대 4KB, 64줄까지 지원합니다."
        );
        ensure!(
            (2.0..=512.).contains(&self.size) && self.family.len() <= 512,
            "글자 크기나 글꼴을 확인하세요."
        );
        let [a, b, c, d, e, f] = self.m;
        ensure!(
            ((b == 0. && c == 0. && a != 0. && d != 0.)
                || (a == 0. && d == 0. && b != 0. && c != 0.))
                && [a, b, c, d].iter().all(|n| n.abs() <= 32768.)
                && e.abs() <= MAX_OFFSET as f64 * 2.
                && f.abs() <= MAX_OFFSET as f64 * 2.,
            "문자 레이어의 배율과 위치를 확인하세요."
        );
        Ok(())
    }
    pub(super) fn read(record: &Value, dpi: f64, [x, y]: [i32; 2]) -> Result<Self> {
        ensure!(
            record["color"]["mode"] == "Rgb"
                && record["color"]["alpha"].as_f64() == Some(1.)
                && record["runs"].as_array().is_none_or(Vec::is_empty)
                && record["paragraphs"].as_array().is_none_or(Vec::is_empty)
                && record["warp"].is_null()
                && record["dynamic"].is_null()
                && (record["shape"].is_null() || record["shape"] == "Point")
                && (record["orientation"].is_null() || record["orientation"] == "Horizontal"),
            "서식 있는 문자 레이어입니다."
        );
        let [r, g, b, _]: [f32; 4] = serde_json::from_value(record["color"]["c"].clone())?;
        let mut m: [f64; 6] = serde_json::from_value(record["transform"]["m"].clone())?;
        m[4] -= x as f64;
        m[5] -= y as f64;
        let text = Self {
            body: record["text"]
                .as_str()
                .context("문자 내용이 없습니다.")?
                .replace("\r\n", "\n")
                .replace('\r', "\n"),
            family: record["font_family"].as_str().unwrap_or_default().into(),
            size: (record["size_pt"]
                .as_f64()
                .context("글자 크기가 없습니다.")?
                * dpi
                / 72.) as f32,
            ink: packed([r, g, b].map(|v| (255. * v).round() as u8)),
            m,
        };
        text.validate()?;
        Ok(text)
    }
    pub(super) fn record(&self, [x, y]: [i32; 2], cache: Value) -> Result<Value> {
        self.validate()?;
        let mut m = self.m;
        m[4] += x as f64;
        m[5] += y as f64;
        let [r, g, b] = rgb(self.ink).map(|v| v as f32 / 255.);
        Ok(json!({
            "kind":"text","text":self.body,"font_family": self.family,"size_pt":self.size as f64*0.75,
            "color":{"mode":"Rgb","c":[r,g,b,0.],"alpha":1.},
            "transform":{"m":m},"cache":cache,"cache_from_file":true,"psd_raw":null
        }))
    }
    pub(super) fn transform(&mut self, flip: bool, w: i32, h: i32) {
        let [a, b, c, d, e, f] = self.m;
        self.m = if flip {
            [-a, b, -c, d, w as f64 - e, f]
        } else {
            [-b, a, -d, c, h as f64 - f, e]
        };
    }
    pub(super) fn scale(&mut self, sx: f64, sy: f64) {
        for v in self.m.as_chunks_mut::<2>().0 {
            v[0] *= sx;
            v[1] *= sy;
        }
    }
    fn size_limit(w: u32, h: u32) -> Result<()> {
        raster::dimensions(w, h)?;
        ensure!(
            w as u64 * h as u64 <= 16 * MIB as u64,
            "문자 레이어가 너무 큽니다. 크기를 줄여 주세요."
        );
        Ok(())
    }
    /// Returns pixels and first baseline, before layer rotation or scaling.
    fn layout(&mut self, fonts: &mut Fonts) -> Result<(RgbaImage, [f64; 2])> {
        let fs = &mut fonts.system;
        let mut buf = Buffer::new(fs, Metrics::new(self.size, self.size * 1.25));
        buf.set_wrap(Wrap::None);
        buf.set_size(None, None);
        buf.set_text(&self.body, &Attrs::new(), Shaping::Advanced, None);
        buf.shape_until_scroll(fs, false);
        let pad = (self.size * 0.3).ceil() as i32 + 2;
        let mut base = None;
        let (mut w, mut h) = (0f32, 0f32);
        for line in buf.layout_runs() {
            base.get_or_insert(line.line_y);
            w = w.max(line.line_w);
            h = h.max(line.line_top + line.line_height);
        }
        let y = base.context("표시할 문자가 없습니다.")?;
        let (w, h) = (
            (w.ceil() as u32).saturating_add(2 * pad as u32),
            (h.ceil() as u32).saturating_add(2 * pad as u32),
        );
        Self::size_limit(w, h)?;
        let mut image = RgbaImage::new(w, h);
        let [r, g, b] = rgb(self.ink);
        let color = cosmic_text::Color::rgb(r, g, b);
        let (mut left, mut top, mut right, mut bottom) = (w, h, 0, 0);
        // Bound the glyph cache to this rendering, even across many font sizes.
        buf.draw(fs, &mut SwashCache::new(), color, |x, y, w, h, c| {
            if c.a() == 0 {
                return;
            }
            for y in y..y + h as i32 {
                for x in x..x + w as i32 {
                    let (u, v) = ((x + pad) as u32, (y + pad) as u32);
                    if let Some(p) = image.get_pixel_mut_checked(u, v) {
                        *p = Rgba([r, g, b, p[3].max(c.a())]);
                        left = left.min(u);
                        top = top.min(v);
                        right = right.max(u + 1);
                        bottom = bottom.max(v + 1);
                    }
                }
            }
        });
        ensure!(right > left && bottom > top, "표시할 글리프가 없습니다.");
        self.family.clone_from(&fonts.family);
        Ok((
            ops::crop_imm(&image, left, top, right - left, bottom - top).to_image(),
            [pad as f64 - left as f64, pad as f64 + y as f64 - top as f64],
        ))
    }
    fn render(&mut self) -> Result<RgbaImage> {
        self.validate()?;
        let (mut image, [mut x, mut y]) = FONTS.with_borrow_mut(|slot| {
            let fonts = match slot {
                Some(fonts) => fonts,
                None => slot.insert(Fonts::load()?),
            };
            self.layout(fonts)
        })?;
        let [a, b, c, d, _, _] = self.m;
        let (sx, sy) = if a == 0. {
            // Transpose first, then handle both possible reflections.
            image = ops::flip_horizontal(&ops::rotate90(&image));
            std::mem::swap(&mut x, &mut y);
            (c, b)
        } else {
            (a, d)
        };
        let (w, h) = image.dimensions();
        if sx < 0. {
            image = ops::flip_horizontal(&image);
            x = w as f64 - x;
        }
        if sy < 0. {
            image = ops::flip_vertical(&image);
            y = h as f64 - y;
        }
        let tw = ((w as f64 * sx.abs()).round() as u32).max(1);
        let th = ((h as f64 * sy.abs()).round() as u32).max(1);
        Self::size_limit(tw, th)?;
        if (tw, th) != (w, h) {
            image = ops::resize(&image, tw, th, ops::FilterType::Lanczos3);
        }
        self.m[4] = x * tw as f64 / w as f64;
        self.m[5] = y * th as f64 / h as f64;
        self.validate()?;
        Ok(image)
    }
    pub(super) fn controls(&self, side: &mut Vec<Control>) {
        side.push(Control::section("문자 편집"));
        side.push(Control::field("text.value", "내용", &self.body));
        side.push(Control::field("text.size", "크기 px", self.size));
        side.push(Control::field(
            "text.color",
            "색상",
            format!("#{:06X}", self.ink),
        ));
        side.push(Control::note("문자와 크기는 Folio 글꼴로 편집합니다."));
        side.push(Control::button("rasterize", "픽셀 레이어로 변환"));
    }
}

impl Photo {
    pub(super) fn insert_text(&mut self, body: &str) -> Result<()> {
        let mut next = self.journal.state.clone();
        let mut text = Type {
            body: body.replace("\r\n", "\n").replace('\r', "\n"),
            family: String::new(),
            ink: self.brush.color,
            size: (next.width.min(next.height) as f32 / 5.).clamp(8., 64.),
            m: [1., 0., 0., 1., 0., 0.],
        };
        let image = text.render()?;
        let offset = [
            (next.width as i32 - image.width() as i32) / 2,
            (next.height as i32 - image.height() as i32) / 2,
        ];
        let mut layer = Layer::new("문자", image);
        layer.offset = offset;
        layer.text = Some(text);
        let size = layer.cost();
        next.add(layer)?;
        self.commit(next, size)?;
        self.tool = Tool::Move;
        self.inspector.0.clear();
        self.mask = false;
        self.drag = None;
        Ok(())
    }
}

impl Layer {
    pub(super) fn edit_text(&mut self, key: &str, value: &str) -> Result<()> {
        self.editable()?;
        let text = self.text.as_mut().context("문자 레이어를 선택하세요.")?;
        match key {
            "text.value" => text.body = value.replace("\r\n", "\n").replace('\r', "\n"),
            "text.size" => text.size = number(value, 2., 512.)?,
            "text.color" => {
                text.ink = color(value)?;
                let [r, g, b] = rgb(text.ink);
                for p in Arc::make_mut(&mut self.pixels).pixels_mut() {
                    if p[3] != 0 {
                        *p = Rgba([r, g, b, p[3]]);
                    }
                }
                return Ok(());
            }
            _ => bail!("지원하지 않는 문자 속성입니다."),
        }
        let old = text.m;
        let pixels = text.render()?;
        // Keep the baseline stationary even when glyph bounds change.
        let dx = (old[4] - text.m[4]).round() as i32;
        let dy = (old[5] - text.m[5]).round() as i32;
        self.offset[0] += dx;
        self.offset[1] += dy;
        if let Some(mask) = &mut self.mask {
            let mut plane = RgbaImage::from_pixel(pixels.width(), pixels.height(), Rgba([255; 4]));
            ops::replace(&mut plane, &**mask, -dx as i64, -dy as i64);
            *mask = Arc::new(plane);
        }
        self.pixels = Arc::new(pixels);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::super::check::*;
    use super::*;

    #[test]
    fn korean_type_is_editable_in_project_and_preserves_orientation_and_masks() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let src = dir.path().join("base.png");
        png(&src, 360, 180)?;
        let mut doc = Photo::open(Some(&src))?;
        doc.event(action("new-text"))?;
        assert_eq!(doc.take_focus().as_deref(), Some("text.value"));
        assert!(doc.take_focus().is_none());
        doc.event(field("text.value", "서울 Folio"))?;
        doc.event(field("text.color", "#384ee2"))?;
        doc.event(field("text.size", "32"))?;
        doc.event(action("rotate"))?;
        doc.event(action("mirror"))?;
        let rev = doc.revision();
        assert!(doc.event(action("clear")).is_err());
        assert!(doc.event(field("text.size", "NaN")).is_err());
        assert_eq!(doc.revision(), rev);
        let layer = doc.journal.state.layer();
        let pixels = layer.pixels.clone();
        assert!(pixels.height() > pixels.width());
        assert!(pixels.pixels().any(|p| p.0 == [56, 78, 226, 255]));
        let origin = layer.offset;
        let file = dir.path().join("Korean.pcraft");
        doc.write(&file, "")?;
        let mut other = Photo::open(Some(&file))?;
        assert!(other.can_replace_source());
        assert_eq!(other.copy(false)?.as_deref(), Some("서울 Folio"));
        assert!(other.journal.state.layer().pixels == pixels);
        assert_eq!(other.journal.state.layer().offset, origin);
        other.event(action("mask-add"))?;
        other.event(field("text.value", "다른 제목"))?;
        let layer = other.journal.state.layer();
        assert_eq!(
            layer.mask.as_ref().unwrap().dimensions(),
            layer.pixels.dimensions()
        );
        assert!(layer.pixels.height() > layer.pixels.width());
        assert!(layer.pixels != pixels);
        other.event(field("text.value", "서울 Folio"))?;
        assert!(other.journal.state.layer().pixels == pixels);
        assert_eq!(other.journal.state.layer().offset, origin);
        other.event(action("rasterize"))?;
        assert!(other.copy(false)?.is_none());
        other.event(Event::Undo)?;
        let text = other.copy(true)?.unwrap();
        assert_eq!(other.journal.state.layers.len(), 1);
        other.paste(&text)?;
        assert_eq!(other.copy(false)?.as_deref(), Some("서울 Folio"));
        let rev = other.revision();
        assert!(other.paste(&"A".repeat(4097)).is_err());
        assert_eq!(other.revision(), rev);
        Ok(())
    }
}
