//! One compositor for GPUI previews, stills, animation and video. Titles are
//! rasterized with the bundled Korean font lazily, without scanning system fonts.
use super::*;
use cosmic_text::{Attrs, Buffer, FontSystem, Metrics, Shaping, SwashCache, fontdb};
use std::{
    collections::VecDeque,
    fs::File,
    io::{BufWriter, Write},
};
use tiny_skia::{BlendMode, Paint, PathBuilder, Pixmap, Transform};

fn rgb(color: Color, alpha: f32) -> tiny_skia::Color {
    tiny_skia::Color::from_rgba8(
        (color >> 16) as u8,
        (color >> 8) as u8,
        color as u8,
        (alpha.clamp(0., 1.) * 255.).round() as u8,
    )
}
pub(super) fn pixmap(image: RgbaImage) -> Result<Pixmap> {
    let size = tiny_skia::IntSize::from_wh(image.width(), image.height())
        .context("잘못된 이미지 크기입니다.")?;
    let mut data = image.into_raw();
    for rgba in data.as_chunks_mut::<4>().0 {
        let a = rgba[3] as u16;
        if a < 255 {
            for c in &mut rgba[..3] {
                *c = ((*c as u16 * a + 127) / 255) as u8;
            }
        }
    }
    Pixmap::from_vec(data, size).context("이미지를 변환할 수 없습니다.")
}

#[derive(Default)]
pub(super) struct Renderer {
    fonts: Option<(FontSystem, SwashCache)>,
    titles: VecDeque<(String, Color, Rc<Pixmap>)>,
}

pub(super) struct Preview {
    rev: u64,
    time: f64,
    width: u32,
    height: u32,
    onion: bool,
    image: Arc<RgbaImage>,
}

impl Media {
    pub(super) fn preview(&mut self, w: u32, h: u32) -> Result<Arc<RgbaImage>> {
        let frame = self.doc().frame();
        let time = self.doc().preview_time(self.time);
        let onion = self.onion && self.player.is_none() && time >= frame - EPS;
        if let Some(p) = &self.cached
            && p.rev == self.revision()
            && p.time == time
            && p.width == w
            && p.height == h
            && p.onion == onion
        {
            return Ok(p.image.clone());
        }
        let mut image = self
            .renderer
            .frame(&self.session, time, w, h, self.doc().transparent)?;
        if onion {
            let previous =
                self.renderer
                    .frame(&self.session, (time - frame).max(0.), w, h, true)?;
            for (dst, src) in image.pixels_mut().zip(previous.pixels()) {
                let a = src[3] as u16 / 4;
                for channel in 0..3 {
                    dst[channel] =
                        ((src[channel] as u16 * a + dst[channel] as u16 * (255 - a)) / 255) as u8;
                }
                dst[3] = dst[3].max(a as u8);
            }
        }
        let image = Arc::new(image);
        self.cached = Some(Preview {
            rev: self.revision(),
            time,
            width: w,
            height: h,
            onion,
            image: image.clone(),
        });
        Ok(image)
    }
}

impl Renderer {
    fn title(&mut self, text: &str, color: Color) -> Result<Rc<Pixmap>> {
        if let Some((_, _, p)) = self
            .titles
            .iter()
            .find(|(t, c, _)| *c == color && t == text)
        {
            return Ok(p.clone());
        }
        let (mut buf, w, h) = self.title_layout(text)?;
        let (fonts, cache) = self.fonts.as_mut().context("자막 글꼴 오류")?;
        let mut rgba = RgbaImage::new(w, h);
        let c = cosmic_text::Color::rgb((color >> 16) as u8, (color >> 8) as u8, color as u8);
        buf.draw(fonts, cache, c, |x, y, w, h, c| {
            for iy in y..y + h as i32 {
                for ix in x..x + w as i32 {
                    if let Some(p) = rgba.get_pixel_mut_checked((ix + 4) as u32, (iy + 4) as u32) {
                        *p = image::Rgba([c.r(), c.g(), c.b(), p[3].max(c.a())]);
                    }
                }
            }
        });
        let image = Rc::new(pixmap(rgba)?);
        while self
            .titles
            .iter()
            .map(|(_, _, p)| p.data().len())
            .sum::<usize>()
            + image.data().len()
            > 32 << 20
            && !self.titles.is_empty()
        {
            self.titles.pop_front();
        }
        self.titles.push_back((text.into(), color, image.clone()));
        Ok(image)
    }

    pub(super) fn frame(
        &mut self,
        s: &Session,
        time: f64,
        width: u32,
        height: u32,
        transparent: bool,
    ) -> Result<RgbaImage> {
        let mut surface = Pixmap::new(width, height).context("프레임을 할당할 수 없습니다.")?;
        if !transparent {
            surface.fill(rgb(s.doc.background, 1.));
        }
        let solo = s.doc.solo();
        let mut visible: Vec<_> = s
            .doc
            .clips
            .iter()
            .filter(|c| c.contains(time) && s.doc.enabled(c, solo) && c.visual(s))
            .collect();
        visible.sort_by_key(|c| c.layer);
        let camera = s.doc.camera(time, solo);
        let mut used = vec![false; s.assets.len()];
        for c in visible {
            if matches!(c.source, Source::Camera) {
                continue;
            }
            let pose = camera.project(c.pose_at(time));
            let alpha = pose.alpha / 100. * c.visual_envelope(time);
            if alpha <= 0. {
                continue;
            }
            if matches!(c.source, Source::Light | Source::Adjustment) {
                composite::apply(&mut surface, c, pose, alpha);
                continue;
            }
            let (w, h) = (pose.w * width as f32 / 100., pose.h * height as f32 / 100.);
            let (x, y) = (pose.x * width as f32 / 100., pose.y * height as f32 / 100.);
            let transform = |sw: f32, sh: f32| {
                Transform::from_translate(-sw / 2., -sh / 2.)
                    .post_scale(w / sw, h / sh)
                    .post_rotate(pose.angle)
                    .post_translate(x, y)
            };
            let blend = match c.blend {
                Blend::Normal => BlendMode::SourceOver,
                Blend::Add => BlendMode::Plus,
                Blend::Screen => BlendMode::Screen,
                Blend::Multiply => BlendMode::Multiply,
            };
            let mut paint = Paint {
                blend_mode: blend,
                anti_alias: true,
                ..Paint::default()
            };
            paint.set_color(rgb(c.color, alpha));
            match &c.source {
                Source::Vector(commands, filled) => {
                    let path = legacy::path(commands, w, h)?;
                    if *filled {
                        surface.fill_path(
                            &path,
                            &paint,
                            tiny_skia::FillRule::EvenOdd,
                            transform(w, h),
                            None,
                        );
                    } else {
                        let stroke = tiny_skia::Stroke {
                            width: camera.zoom * c.stroke_width * width as f32 / s.doc.width as f32,
                            line_cap: tiny_skia::LineCap::Round,
                            line_join: tiny_skia::LineJoin::Round,
                            ..Default::default()
                        };
                        surface.stroke_path(&path, &paint, &stroke, transform(w, h), None);
                    }
                }
                Source::Shape(shape) => {
                    let path = shape_path(*shape, w, h)?;
                    surface.fill_path(
                        &path,
                        &paint,
                        tiny_skia::FillRule::Winding,
                        transform(w, h),
                        None,
                    );
                }
                Source::Stroke(points) => {
                    let mut path = PathBuilder::new();
                    for (i, [px, py]) in points.iter().enumerate() {
                        if i == 0 {
                            path.move_to(px * w, py * h);
                        } else {
                            path.line_to(px * w, py * h);
                        }
                    }
                    if points.len() == 1 {
                        path.line_to(points[0][0] * w + 0.01, points[0][1] * h);
                    }
                    if let Some(path) = path.finish() {
                        let stroke = tiny_skia::Stroke {
                            width: camera.zoom * c.stroke_width * width as f32 / s.doc.width as f32,
                            line_cap: tiny_skia::LineCap::Round,
                            line_join: tiny_skia::LineJoin::Round,
                            ..Default::default()
                        };
                        surface.stroke_path(&path, &paint, &stroke, transform(w, h), None);
                    }
                }
                Source::Silence => {}
                source => {
                    let mut image = match source {
                        Source::Media(index) => {
                            used[*index] = true;
                            let t = (c.source_time(time) - if c.reverse { 2. * EPS } else { 0. })
                                .max(0.);
                            s.assets[*index].picture(t)?
                        }
                        Source::Title(text) => self.title(text, c.color)?,
                        _ => continue,
                    };
                    if c.crop != [0.; 4] && matches!(source, Source::Media(_)) {
                        let edges = |size: u32, start: f32, end: f32| {
                            let first = ((size as f32 * start / 100.).round() as u32).min(size - 1);
                            let last =
                                size.saturating_sub((size as f32 * end / 100.).round() as u32);
                            (first as i32, last.saturating_sub(first).max(1))
                        };
                        let [l, t, r, b] = c.crop;
                        let (left, width) = edges(image.width(), l, r);
                        let (top, height) = edges(image.height(), t, b);
                        let rect = tiny_skia::IntRect::from_xywh(left, top, width, height)
                            .context("자르기 범위를 확인하세요.")?;
                        image =
                            Rc::new(image.clone_rect(rect).context("영상을 자를 수 없습니다.")?);
                    }
                    if c.brightness != 0. || c.saturation != 100. || c.contrast != 100. {
                        adjust(Rc::make_mut(&mut image), c);
                    }
                    let (sw, sh) = (image.width() as f32, image.height() as f32);
                    let place = if matches!(source, Source::Title(_)) {
                        let scale = (w / sw).min(h / sh);
                        Transform::from_translate(-sw / 2., -sh / 2.)
                            .post_scale(scale, scale)
                            .post_rotate(pose.angle)
                            .post_translate(x, y)
                    } else {
                        transform(sw, sh)
                    };
                    surface.draw_pixmap(
                        0,
                        0,
                        image.as_ref().as_ref(),
                        &tiny_skia::PixmapPaint {
                            opacity: alpha,
                            blend_mode: blend,
                            quality: tiny_skia::FilterQuality::Bilinear,
                        },
                        place,
                        None,
                    );
                }
            }
        }
        for (a, used) in s.assets.iter().zip(used) {
            if !used {
                a.idle();
            }
        }
        let data = if transparent {
            surface.take_demultiplied()
        } else {
            surface.take()
        };
        RgbaImage::from_raw(width, height, data).context("프레임 버퍼 오류")
    }

    pub(super) fn write(
        &mut self,
        s: &Session,
        path: &Path,
        time: f64,
        format: &str,
    ) -> Result<()> {
        let doc = &s.doc;
        let frame =
            |renderer: &mut Self, t| renderer.frame(s, t, doc.width, doc.height, doc.transparent);
        match format {
            "png" => {
                let t = doc.preview_time(time);
                frame(self, t)?.save_with_format(path, image::ImageFormat::Png)?;
            }
            "frames" => {
                use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};
                let count = (doc.duration() * doc.fps as f64 - EPS).ceil().max(1.) as u64;
                ensure!(count <= 100_000, "PNG 시퀀스가 너무 깁니다.");
                let mut archive = ZipWriter::new(File::create(path)?);
                for i in 0..count {
                    let image = frame(self, i as f64 / doc.fps as f64)?;
                    let mut bytes = std::io::Cursor::new(Vec::new());
                    image.write_to(&mut bytes, image::ImageFormat::Png)?;
                    archive.start_file(
                        format!("frame-{:06}.png", i + 1),
                        SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
                    )?;
                    archive.write_all(bytes.get_ref())?;
                }
                archive.finish()?;
            }
            "gif" => {
                let mut out = BufWriter::new(File::create(path)?);
                let mut encoder = image::codecs::gif::GifEncoder::new_with_speed(&mut out, 10);
                encoder.set_repeat(image::codecs::gif::Repeat::Infinite)?;
                let fps = doc.fps.min(100) as f64;
                let count = (doc.duration() * fps - EPS).ceil().max(1.) as u64;
                let mut elapsed = 0;
                for i in 0..count {
                    let next = ((i + 1) as f64 * 100. / fps).round() as u32;
                    let delay = image::Delay::from_numer_denom_ms((next - elapsed) * 10, 1);
                    let img = frame(self, i as f64 / fps)?;
                    encoder.encode_frame(image::Frame::from_parts(img, 0, 0, delay))?;
                    elapsed = next;
                }
                drop(encoder);
                out.flush()?;
            }
            _ => bail!("지원하지 않는 이미지 형식입니다."),
        }
        Ok(())
    }
}

pub(super) fn shape_path(shape: Shape, w: f32, h: f32) -> Result<tiny_skia::Path> {
    let rect = tiny_skia::Rect::from_xywh(0., 0., w, h).context("도형 크기 오류")?;
    if shape == Shape::Box {
        return Ok(PathBuilder::from_rect(rect));
    }
    let mut builder = PathBuilder::new();
    match shape {
        Shape::Ellipse => builder.push_oval(rect),
        Shape::Triangle => {
            builder.move_to(w / 2., 0.);
            builder.line_to(w, h);
            builder.line_to(0., h);
            builder.close();
        }
        _ => {
            for i in 0..10 {
                let angle = i as f32 * std::f32::consts::TAU / 10.;
                let r = if i % 2 == 0 { 0.5 } else { 0.22 };
                let (x, y) = ((0.5 + angle.sin() * r) * w, (0.5 - angle.cos() * r) * h);
                if i == 0 {
                    builder.move_to(x, y);
                } else {
                    builder.line_to(x, y);
                }
            }
            builder.close();
        }
    }
    builder.finish().context("도형을 그릴 수 없습니다.")
}

fn adjust(image: &mut Pixmap, c: &Clip) {
    for p in image.data_mut().as_chunks_mut::<4>().0 {
        composite::grade(p, c, 1.);
    }
}

impl Renderer {
    fn title_layout(&mut self, text: &str) -> Result<(Buffer, u32, u32)> {
        if self.fonts.is_none() {
            let mut db = fontdb::Database::new();
            db.load_font_file(crate::tools::font_path())
                .context("Folio 글꼴을 읽을 수 없습니다.")?;
            let family = db
                .faces()
                .find_map(|face| face.families.first().map(|f| f.0.clone()))
                .context("Folio 글꼴에 글리프가 없습니다.")?;
            db.set_sans_serif_family(family);
            self.fonts = Some((
                FontSystem::new_with_locale_and_db("ko-KR".into(), db),
                SwashCache::new(),
            ));
        }
        let (fonts, _) = self.fonts.as_mut().context("자막 글꼴 오류")?;
        let mut buf = Buffer::new(fonts, Metrics::new(120., 148.));
        buf.set_size(Some(4096.), Some(2048.));
        buf.set_text(text, &Attrs::new(), Shaping::Advanced, None);
        buf.shape_until_scroll(fonts, false);
        let (mut w, mut h) = (1., 1.);
        for line in buf.layout_runs() {
            w = f32::max(w, line.line_w);
            h = f32::max(h, line.line_top + line.line_height);
        }
        Ok((buf, w.ceil() as u32 + 8, h.ceil() as u32 + 8))
    }

    /// Share shaping, baseline positions and padding with the bitmap renderer.
    /// The font outlines use positive Y upwards, unlike the stage.
    pub(super) fn title_path(&mut self, text: &str) -> Result<(tiny_skia::Path, f32, f32)> {
        use cosmic_text::Command::*;
        let (buf, w, h) = self.title_layout(text)?;
        let (fonts, cache) = self.fonts.as_mut().context("자막 글꼴 오류")?;
        let mut path = PathBuilder::new();
        for line in buf.layout_runs() {
            for glyph in line.glyphs {
                let g = glyph.physical((0., line.line_y), 1.);
                let (x, y) = (g.x as f32 + 4., g.y as f32 + 4.);
                for command in cache
                    .get_outline_commands(fonts, g.cache_key)
                    .unwrap_or_default()
                {
                    match *command {
                        MoveTo(p) => path.move_to(x + p.x, y - p.y),
                        LineTo(p) => path.line_to(x + p.x, y - p.y),
                        QuadTo(a, p) => path.quad_to(x + a.x, y - a.y, x + p.x, y - p.y),
                        CurveTo(a, b, p) => {
                            path.cubic_to(x + a.x, y - a.y, x + b.x, y - b.y, x + p.x, y - p.y)
                        }
                        Close => path.close(),
                    }
                }
            }
        }
        Ok((
            path.finish()
                .context("글자를 윤곽선으로 만들 수 없습니다.")?,
            w as f32,
            h as f32,
        ))
    }
}
