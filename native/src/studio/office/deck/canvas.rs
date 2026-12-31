use super::*;
use deckcraft_geom::{Point as Pt, Xfrm};
use deckcraft_model::ShapeId;
use deckcraft_render::{self as render, ParaState, RenderOpts, ShapeState};
use deckcraft_text::Pos;

const ACCENT: u32 = 0x1c65bd;
const RAIL: f32 = 134.;
const STEP: f32 = 96.;

pub(super) struct Viewport {
    scale: f32,
    origin: Point,
    pan: Point,
    zoom: f32,
    pub(super) dragging: bool,
    rail: bool,
    first: usize,
    slots: usize,
    thumbs: Vec<Raster>,
    surface: Raster,
    previous: Option<(Target, Option<ShapeId>)>,
}
impl Default for Viewport {
    fn default() -> Self {
        Self {
            scale: 1.,
            origin: [0.; 2],
            pan: [0.; 2],
            zoom: 1.,
            dragging: false,
            rail: false,
            first: 0,
            slots: 0,
            thumbs: vec![],
            surface: Raster::default(),
            previous: None,
        }
    }
}
impl Viewport {
    pub(super) fn invalidate_fonts(&mut self) {
        self.surface = Raster::default();
        self.thumbs.clear();
    }
    pub(super) fn zoom(&mut self, id: &str) {
        match id {
            "zoom.in" => self.zoom = (self.zoom * 1.15).min(5.),
            "zoom.out" => self.zoom = (self.zoom / 1.15).max(0.25),
            _ => {
                self.zoom = 1.;
                self.pan = [0.; 2];
            }
        }
    }
    fn place(&self, p: Pt) -> Point {
        [
            self.origin[0] + self.scale * p.x as f32,
            self.origin[1] + self.scale * p.y as f32,
        ]
    }
    fn place_rect(&self, r: deckcraft_geom::Rect) -> Rect {
        let [x, y] = self.place(r.origin());
        [
            x,
            y,
            r.width() as f32 * self.scale,
            r.height() as f32 * self.scale,
        ]
    }
    fn outline(&self, scene: &mut Scene, t: &Xfrm, handles: bool) {
        let (pts, rotate) = engine::tools::box_handles(t);
        let points = pts.map(|p| self.place(p));
        scene.path([0, 2, 4, 6, 0].map(|i| points[i]).to_vec(), 1.4, ACCENT);
        if handles {
            for [x, y] in points {
                scene.rect([x - 3., y - 3., 6., 6.], 0xffffff);
                scene.outline([x - 3., y - 3., 6., 6.], 1., ACCENT);
            }
            let r = self.place(rotate);
            scene.line(points[1], r, 1., ACCENT);
            scene.circle(r, 3.5, ACCENT);
        }
    }
    fn overlay(&self, scene: &mut Scene, session: &Session, st: &DocState) -> Option<Rect> {
        let tool = &session.tool;
        let editing = st.selection.text.as_ref();
        if let Some(r) = tool.marquee {
            scene.outline(self.place_rect(r), 1., ACCENT);
        }
        if let Some(preview) = tool.preview {
            self.outline(scene, &preview, false);
        }
        for g in &tool.guides {
            let point = |at| {
                if g.vertical {
                    Pt::new(g.pos, at)
                } else {
                    Pt::new(at, g.pos)
                }
            };
            scene.line(
                self.place(point(g.from)),
                self.place(point(g.to)),
                1.,
                0xdd537c,
            );
        }
        let mut caret = None;
        for shape in st.selected_shapes() {
            let t = cmd::xfrm_of(&st.doc, &st.selection, shape);
            self.outline(scene, &t, editing.is_none());
            if st.selection.shapes.len() == 1 {
                let [x, y] = self.place(Pt::new(t.x, t.y));
                caret = Some([x + 6., y + 4., 1., 17.]);
            }
        }
        if let Some(text) = editing {
            if text.is_range()
                && let Some((layout, transform)) = cmd::text::text_frame(st, text)
            {
                let pos = |(para, ch)| Pos { para, ch };
                for r in layout.selection_rects(pos(text.anchor), pos(text.caret)) {
                    scene.tint(
                        self.place_rect(transform.transform_rect_bbox(r)),
                        ACCENT,
                        0.24,
                    );
                }
            }
            if let Some((a, b)) = cmd::text::caret_line(st, text) {
                let a = self.place(a);
                let b = self.place(b);
                if !text.is_range() {
                    scene.line(a, b, 1.6, ACCENT);
                }
                caret = Some([a[0], a[1], 1., (a[1] - b[1]).abs().max(12.)]);
            }
        }
        caret
    }
    fn thumbnails(
        &mut self,
        scene: &mut Scene,
        st: &DocState,
        revision: u64,
        size: Size,
    ) -> Result<()> {
        let count = st.doc.slides.len();
        let current = st.selection.slide;
        let slots = ((size.h - 8.) / STEP).floor().max(1.) as usize;
        self.slots = slots;
        self.first = current
            .saturating_sub(slots / 2)
            .min(count.saturating_sub(slots));
        self.thumbs.resize_with(slots.min(count), Raster::default);
        scene.rect([0., 0., RAIL, size.h], 0xf4f7fb);
        scene.rect([RAIL - 1., 0., 1., size.h], 0xd4deed);
        let width = st.doc.slide_size.width as f32;
        let height = st.doc.slide_size.height as f32;
        let fit = (106. / width).min(64. / height);
        let scale = raster_scale(width, height, fit, size.scale)?;
        for (slot, cache) in self.thumbs.iter_mut().enumerate() {
            let index = self.first + slot;
            let y = 8. + STEP * slot as f32;
            if index == current {
                scene.rect([5., y, RAIL - 11., STEP - 4.], 0xdbeafe);
            }
            let image = cache.get((revision, index, scale.to_bits(), 0), || {
                to_image(render::render_slide(
                    &st.doc,
                    index,
                    &RenderOpts {
                        scale: scale as f64,
                        ..Default::default()
                    },
                ))
            })?;
            let rect = [
                (RAIL - 1. - width * fit) * 0.5,
                y + (76. - height * fit) * 0.5,
                width * fit,
                height * fit,
            ];
            scene.image(rect, image);
            scene.outline(
                rect,
                if index == current { 1.6 } else { 0.8 },
                if index == current { ACCENT } else { 0xc6d2e0 },
            );
            let number = if st.doc.slides[index].hidden {
                format!("{}   숨김", index + 1)
            } else {
                (index + 1).to_string()
            };
            scene.text(
                [14., y + 73.],
                number,
                11.,
                if index == current { ACCENT } else { 0x65778e },
            );
        }
        Ok(())
    }
}

fn prompt(text: &str) -> String {
    if text.contains("subtitle") {
        "부제목 입력"
    } else if text.contains("title") {
        "제목 입력"
    } else if text.contains("text") || text.contains("content") {
        "내용 입력"
    } else {
        text
    }
    .to_owned()
}

fn to_image(image: render::Image) -> Result<image::RgbaImage> {
    ensure!(
        image.width > 0 && image.height > 0,
        "슬라이드 화면을 만들 수 없습니다."
    );
    image::RgbaImage::from_raw(image.width, image.height, image.to_straight())
        .context("슬라이드 픽셀을 읽지 못했습니다.")
}

impl Playback {
    fn render(&mut self, st: &DocState, scale: f64) -> Result<image::RgbaImage> {
        let index = st.selection.slide;
        let elapsed = self.clock.elapsed().as_secs_f64();
        let t = (elapsed - self.transition).max(0.);
        let timeline = &self.timeline;
        self.playing = elapsed < self.transition + timeline.total_duration();
        let state = |id| {
            let paras = timeline
                .paragraph_targets(id)
                .into_iter()
                .map(|p| (p, ParaState::from(timeline.state_at(id, Some(p), t))))
                .collect();
            ShapeState {
                paras,
                ..ShapeState::from(timeline.state_at(id, None, t))
            }
        };
        let opts = RenderOpts {
            scale,
            state: Some(&state),
            ..Default::default()
        };
        if elapsed < self.transition {
            to_image(render::render_transition(
                &st.doc,
                index,
                elapsed / self.transition,
                &opts,
            ))
        } else {
            to_image(render::render_slide(&st.doc, index, &opts))
        }
    }
}

impl Deck {
    pub(super) fn pointer(&mut self, p: Pointer) -> Result<()> {
        if self.playback.is_some() {
            if p.phase == Phase::Down {
                self.navigate(p.button != Button::Right)?;
            }
            return Ok(());
        }
        let v = &mut self.view;
        if p.phase == Phase::Wheel {
            if p.ctrl {
                v.zoom(if p.delta[1] > 0. {
                    "zoom.in"
                } else {
                    "zoom.out"
                });
            } else if (v.rail && p.at[0] < RAIL || v.zoom <= 1.) && p.delta[1].abs() > 2. {
                return self.navigate(p.delta[1] < 0.);
            } else {
                for i in 0..2 {
                    v.pan[i] += p.delta[i];
                }
            }
            return Ok(());
        }
        if v.rail && p.at[0] < RAIL && !v.dragging {
            if p.phase == Phase::Down && p.at[1] >= 8. {
                let slot = ((p.at[1] - 8.) / STEP) as usize;
                let index = v.first + slot;
                if slot < v.slots && index < self.session.doc()?.doc.slides.len() {
                    self.run("slide.go", json!({"index":index}))?;
                }
            }
            return Ok(());
        }
        let kind = match (p.phase, p.button) {
            (Phase::Down, Button::Left) => {
                v.dragging = true;
                if p.clicks >= 3 {
                    PointerKind::TripleClick
                } else if p.clicks == 2 {
                    PointerKind::DoubleClick
                } else {
                    PointerKind::Down
                }
            }
            (Phase::Down, Button::Right) => PointerKind::ContextClick,
            (Phase::Move, Button::Middle) => {
                for i in 0..2 {
                    v.pan[i] += p.delta[i];
                }
                return Ok(());
            }
            (Phase::Move, Button::Left) if v.dragging => PointerKind::Drag,
            (Phase::Up, Button::Left) if v.dragging => {
                v.dragging = false;
                PointerKind::Up
            }
            _ => return Ok(()),
        };
        self.session.pointer(PointerEvent {
            kind,
            x: ((p.at[0] - v.origin[0]) / v.scale) as f64,
            y: ((p.at[1] - v.origin[1]) / v.scale) as f64,
            tol: (4. / v.scale) as f64,
            mods: Mods {
                shift: p.shift,
                cmd: p.ctrl,
                alt: p.alt,
            },
            pressure: None,
        })?;
        Ok(())
    }
    pub(super) fn frame(&mut self, size: Size) -> Result<View> {
        if self.playback.as_ref().is_some_and(|p| {
            p.advance
                .is_some_and(|due| p.clock.elapsed().as_secs_f64() >= due)
        }) {
            self.navigate(true)?;
        }
        let st = self.session.doc()?;
        let index = st.selection.slide;
        let target = st.selection.target;
        let showing = self.playback.is_some();
        self.caret = None;
        let mut scene = Scene::new(if showing { 0x172033 } else { 0xe4ebf5 });
        if target == Target::Slides && st.current_slide().is_none() {
            scene.text([35., 45.], "새 슬라이드를 추가하세요.", 16., 0x385375);
            return Ok(self.controls(scene, false, st));
        }
        let v = &mut self.view;
        v.rail = !showing && target == Target::Slides && size.w >= 610.;
        let left = if v.rail { RAIL } else { 0. };
        let margin = if showing { 0. } else { 34. };
        let width = st.doc.slide_size.width as f32;
        let height = st.doc.slide_size.height as f32;
        let fit = ((size.w - left - 2. * margin).max(20.) / width)
            .min((size.h - 2. * margin).max(20.) / height);
        v.scale = fit * if showing { 1. } else { v.zoom };
        let scale = raster_scale(width, height, v.scale, size.scale)?;
        let width = width * v.scale;
        let height = height * v.scale;
        let mut origin = [
            left + (size.w - left - width) * 0.5,
            (size.h - height) * 0.5,
        ];
        for (i, limit) in [width * 0.5, height * 0.5].into_iter().enumerate() {
            v.pan[i] = v.pan[i].clamp(-limit, limit);
            if !showing {
                origin[i] += v.pan[i];
            }
        }
        v.origin = origin;
        let rect = [origin[0], origin[1], width, height];
        let image = if let Some(show) = &mut self.playback {
            Arc::new(show.render(st, scale as f64)?)
        } else {
            let editing = st.selection.text.as_ref().map(|t| t.shape);
            if v.previous != Some((target, editing)) {
                v.previous = Some((target, editing));
                v.surface = Raster::default();
            }
            v.surface
                .get((self.revision, index, scale.to_bits(), 0), || {
                    let options = RenderOpts {
                        scale: scale as f64,
                        edit: true,
                        prompt: Some(&prompt),
                        editing_text: editing,
                        ..Default::default()
                    };
                    to_image(match target {
                        Target::Master { master } => {
                            render::render_layout(&st.doc, master, None, &options)
                        }
                        Target::Layout { master, layout } => {
                            render::render_layout(&st.doc, master, Some(layout), &options)
                        }
                        _ => render::render_slide(&st.doc, index, &options),
                    })
                })?
        };
        scene.image(rect, image);
        if !showing {
            scene.outline(rect, 0.8, 0xc2cfe1);
            self.caret = v.overlay(&mut scene, &self.session, st);
            if v.rail {
                v.thumbnails(&mut scene, st, self.revision, size)?;
            }
        }
        Ok(self.controls(scene, showing, st))
    }
}
