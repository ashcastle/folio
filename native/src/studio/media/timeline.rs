//! GPUI canvas coordinates and gestures. Timeline geometry is shared by
//! painting, hit testing, trimming, key editing and horizontal zoom.
use super::controls::{short, stamp};
use super::*;

const FG: Color = 0xecf0f7;
const MUTED: Color = 0x97a8bd;
const PLAYHEAD: Color = 0xff795d;
const ACCENT: Color = 0x8bd9ff;

#[derive(Default, Clone, Copy)]
pub(super) struct Layout {
    preview: Rect,
    ruler: Rect,
    row: f32,
    rows: u16,
    width: f32,
    height: f32,
}

impl Layout {
    fn new(size: Size, doc: &Document) -> Self {
        let width = size.w.max(120.);
        let height = size.h.max(120.);
        let timeline = (height * 0.33).clamp(95., 270.).min(height * 0.6);
        let available = (height - timeline - 52.).max(10.);
        let x = 58.;
        let w = width - x - 12.;
        let preview = if doc.tool == Tool::Sound {
            [x, 36., w, available]
        } else {
            let f = ((width - 30.) / doc.width as f32).min(available / doc.height as f32);
            let (pw, ph) = (doc.width as f32 * f, doc.height as f32 * f);
            [(width - pw) / 2., 36. + (available - ph) / 2., pw, ph]
        };
        let rows = ((timeline - 29.) / 42.).floor().clamp(1., 6.) as u16;
        Self {
            preview,
            ruler: [x, height - timeline, w, 26.],
            row: (timeline - 30.) / rows as f32,
            rows,
            width,
            height,
        }
    }
    fn y(self) -> f32 {
        self.ruler[1] + self.ruler[3]
    }
    fn relative(self, [x, y]: Point) -> Point {
        [
            (x - self.preview[0]) / self.preview[2],
            (y - self.preview[1]) / self.preview[3],
        ]
    }
}

fn inside([x, y]: Point, [l, t, w, h]: Rect) -> bool {
    x >= l && y >= t && x <= l + w && y <= t + h
}
fn distance([x, y]: Point, [a, b]: Point) -> f32 {
    (x - a).hypot(y - b)
}
fn corners([x, y, w, h]: Rect, p: Pose) -> [Point; 4] {
    let center = [x + p.x * w / 100., y + p.y * h / 100.];
    let (sin, cos) = p.angle.to_radians().sin_cos();
    [[-1., -1.], [1., -1.], [1., 1.], [-1., 1.]].map(|[a, b]| {
        let (u, v) = (a * p.w * w / 200., b * p.h * h / 200.);
        [center[0] + u * cos - v * sin, center[1] + u * sin + v * cos]
    })
}
fn contains(at: Point, rect: Rect, p: Pose) -> bool {
    let [x, y, w, h] = rect;
    let dx = at[0] - x - w * p.x / 100.;
    let dy = at[1] - y - h * p.y / 100.;
    let (sin, cos) = p.angle.to_radians().sin_cos();
    (dx * cos + dy * sin).abs() <= p.w * w / 200. + 4.
        && (dy * cos - dx * sin).abs() <= p.h * h / 200. + 4.
}

#[derive(Clone, Copy)]
enum DragKind {
    Seek,
    Range,
    Clip,
    Left,
    Right,
    Shift,
    Scale,
    Pen,
    Keyframe(usize),
}
pub(super) struct Drag {
    kind: DragKind,
    origin: Point,
    before: Session,
    when: f64,
    points: Vec<Point>,
}

/// Reuse peak geometry as the playhead moves. Keep only this viewport and
/// cap the cached points to 1 MiB even for heavily layered projects.
#[derive(Default)]
pub(super) struct Waveforms {
    revision: u64,
    ruler: Rect,
    top: u16,
    zoom: f64,
    scroll: f64,
    points: usize,
    paths: std::collections::HashMap<(usize, bool), Vec<Point>>,
}

impl Media {
    pub(super) fn fit(&mut self) {
        let duration = self.doc().duration();
        self.zoom = if duration == 0. {
            if self.sound() { 30. } else { 10. }
        } else {
            (duration * 1.08).max(0.01)
        };
        self.scroll = 0.;
        self.reveal_selected();
    }
    pub(super) fn follow(&mut self) {
        if self.time < self.scroll || self.time >= self.scroll + self.zoom {
            self.scroll = (self.time - 0.08 * self.zoom).max(0.);
        }
    }
    pub(super) fn reveal_selected(&mut self) {
        let Some(layer) = self.session.layer() else {
            return;
        };
        let rows = self.layout.rows.max(1);
        if layer < self.top {
            self.top = layer;
        }
        if layer >= self.top + rows {
            self.top = layer + 1 - rows;
        }
    }
    pub(super) fn magnify(&mut self, factor: f64, anchor: f64) {
        let fraction = ((anchor - self.scroll) / self.zoom).clamp(0., 1.);
        let minimum = if self.sound() {
            0.001
        } else {
            self.doc().frame() * 3.
        };
        self.zoom = (self.zoom * factor).clamp(minimum, MAX_TIME);
        self.scroll = (anchor - fraction * self.zoom).clamp(0., MAX_TIME - self.zoom);
    }
    fn x(&self, time: f64) -> f32 {
        self.layout.ruler[0] + ((time - self.scroll) / self.zoom) as f32 * self.layout.ruler[2]
    }
    fn pos(&self, x: f32) -> f64 {
        self.scroll + self.zoom * ((x - self.layout.ruler[0]) / self.layout.ruler[2].max(1.)) as f64
    }
    fn clip_rect(&self, c: &Clip) -> Option<Rect> {
        let l = self.layout;
        if c.layer < self.top
            || c.layer >= self.top + l.rows
            || c.end() <= self.scroll
            || c.start >= self.scroll + self.zoom
        {
            return None;
        }
        let left = self.x(c.start).max(l.ruler[0]);
        let right = self.x(c.end()).min(l.ruler[0] + l.ruler[2]);
        let y = l.y() + f32::from(c.layer - self.top) * l.row + 2.;
        Some([left, y, (right - left).max(2.), l.row - 4.])
    }
    fn draw_ruler(&self, scene: &mut Scene) {
        let l = self.layout;
        let [left, y, width, h] = l.ruler;
        scene.rect([0., y, l.width, l.height - y], 0x161c26);
        scene.rect([0., y, l.width, h], 0x242c39);
        if let Some([a, b]) = self.range {
            let start = self.x(a).clamp(left, left + width);
            let end = self.x(b).clamp(left, left + width);
            if end > start {
                scene.rect([start, y, end - start, h], 0x345a73);
                scene.rect([start, y + h - 2., end - start, 2.], ACCENT);
            }
        }
        scene.text([10., y + 5.], "트랙", 11., MUTED);
        let unit = self.zoom * 86. / width as f64;
        let base = 10f64.powf(unit.log10().floor());
        let step = [1., 2., 5., 10.]
            .into_iter()
            .map(|n| n * base)
            .find(|&s| s >= unit)
            .unwrap_or(unit);
        let mut t = (self.scroll / step).ceil() * step;
        for n in 0..l.rows {
            let top = l.y() + n as f32 * l.row;
            let layer = n + self.top;
            let selected = self.session.layer() == Some(layer);
            scene.rect(
                [0., top, l.width, l.row - 1.],
                if selected { 0x253243 } else { 0x1c2531 },
            );
            let track = self.doc().track(layer);
            let mode = if track.muted {
                " M"
            } else if track.solo {
                " S"
            } else {
                ""
            };
            let label = !track.name.is_empty() && l.row > 34.;
            if label {
                scene.text([6., top + l.row * 0.5], short(&track.name, 4), 10., MUTED);
            }
            scene.text(
                [9., top + l.row * 0.5 - if label { 16. } else { 8. }],
                format!("{:02}{mode}", layer + 1),
                12.,
                if selected { ACCENT } else { MUTED },
            );
        }
        while t <= self.scroll + self.zoom + EPS {
            let x = self.x(t);
            let label = if step < 0.001 {
                format!("{:.2}ms", t * 1000.)
            } else if step < 0.1 {
                format!("{t:.3}")
            } else if step < 1. {
                format!("{t:.1}")
            } else if t >= 60. {
                format!("{}:{:02}", t as u32 / 60, t as u32 % 60)
            } else {
                format!("{t:.0}s")
            };
            if x < l.width - 42. {
                scene.text([x + 4., y + 5.], label, 11., MUTED);
            }
            scene.line([x, y + h - 6.], [x, l.height - 4.], 1., 0x38475a);
            for sub in 1..5 {
                let tick = self.x(t + step * sub as f64 / 5.);
                if tick < left + width {
                    scene.line([tick, y + h - 4.], [tick, y + h], 1., 0x536477);
                }
            }
            t += step;
        }
        let mut previous = left - 8.;
        for marker in &self.doc().markers {
            let x = self.x(marker.at);
            if x >= previous + 6. && x >= left && x <= left + width {
                scene.polygon(
                    vec![[x - 5., y + h - 8.], [x + 5., y + h - 8.], [x, y + h]],
                    0xffdc84,
                );
                previous = x;
            }
        }
    }
    fn waveform(
        &self,
        scene: &mut Scene,
        cache: &mut Waveforms,
        key: (usize, bool),
        [x, y, w, h]: Rect,
        color: Color,
    ) {
        if let Some(path) = cache.paths.get(&key) {
            scene.path(path.clone(), 1., color);
            return;
        }
        let c = &self.doc().clips[key.0];
        let Some(audio) = c.asset(&self.session).and_then(|a| a.audio.as_ref()) else {
            return;
        };
        if w < 2. || h < 3. {
            return;
        }
        let gain = audio::gain(c.gain + self.doc().track(c.layer).gain);
        let mid = y + h / 2.;
        let count = (w.ceil() as usize).min(2048);
        let mut path = Vec::with_capacity(2 * count);
        for n in 0..count {
            let x0 = x + n as f32 * w / count as f32;
            let x1 = x + (n + 1) as f32 * w / count as f32;
            let t = self.pos(x0);
            let peak = audio.peak(c.source_time(t), c.source_time(self.pos(x1)));
            let a = (gain * c.envelope(t) * peak).clamp(0., 1.) * h / 2.;
            path.push([x0, mid - a]);
            path.push([x0, mid + a]);
        }
        if cache.points + path.len() <= (1 << 20) / std::mem::size_of::<Point>() {
            cache.points += path.len();
            cache.paths.insert(key, path.clone());
        }
        scene.path(path, 1., color);
    }
    fn draw_wave(&self, scene: &mut Scene, cache: &mut Waveforms) {
        let r = self.layout.preview;
        let [x, y, w, h] = r;
        scene.rect(r, 0x131f27);
        if let Some([a, b]) = self.range {
            let left = self.x(a).clamp(x, x + w);
            let right = self.x(b).clamp(x, x + w);
            scene.rect([left, y, right - left, h], 0x38505d);
        }
        if let Some(i) = self.session.selected
            && let Some(c) = self.session.clip()
        {
            let left = self.x(c.start).max(x);
            let right = self.x(c.end()).min(x + w);
            if right > left {
                self.waveform(
                    scene,
                    cache,
                    (i, true),
                    [left, y + 15., right - left, h - 30.],
                    0x69d5b8,
                );
            }
        }
        for (at, label) in [(0., "+1.0"), (0.5, "0"), (1., "−1.0")] {
            let cy = y + 15. + at * (h - 30.);
            scene.line([x, cy], [x + w, cy], 1., 0x37525e);
            scene.text([12., cy - 7.], label, 11., MUTED);
        }
        let play = self.x(self.time);
        if play >= x && play <= x + w {
            scene.line([play, y], [play, y + h], 1.5, PLAYHEAD);
        }
    }
    fn draw_tracks(&self, scene: &mut Scene, cache: &mut Waveforms) {
        self.draw_ruler(scene);
        let l = self.layout;
        let solo = self.doc().solo();
        for (i, c) in self.doc().clips.iter().enumerate() {
            let Some([x, y, w, h]) = self.clip_rect(c) else {
                continue;
            };
            let selected = self.session.selected == Some(i);
            let off = !self.doc().enabled(c, solo);
            let audio = !c.audio_off && c.asset(&self.session).is_some_and(|a| a.audio.is_some());
            let color = if matches!(c.source, Source::Missing(_)) {
                0x963e43
            } else if off {
                0x414956
            } else if !c.visual(&self.session) {
                0x166456
            } else if matches!(c.source, Source::Media(_)) {
                0x255686
            } else {
                0x604691
            };
            scene.rect([x, y, w, h], color);
            if audio {
                self.waveform(
                    scene,
                    cache,
                    (i, false),
                    [x + 2., y + 16., w - 4., h - 19.],
                    if off { MUTED } else { 0x9ae2da },
                );
            }
            if w > 26. {
                let label = short(&c.name, ((w - 16.) / 12.) as usize);
                scene.text([x + 7., y + 3.], label, 11., FG);
            }
            if selected {
                scene.outline([x, y, w, h], 1.5, ACCENT);
                if w > 16. {
                    for edge in [self.x(c.start) + 2., self.x(c.end()) - 5.] {
                        if edge > x && edge < x + w - 2. {
                            scene.rect([edge, y + h * 0.28, 3., h * 0.44], ACCENT);
                        }
                    }
                }
            }
            for key in &c.keys {
                let px = self.x(c.start + key.at);
                let py = y + h - 8.;
                if px >= x && px <= x + w {
                    scene.polygon(
                        vec![[px - 4., py], [px, py - 4.], [px + 4., py], [px, py + 4.]],
                        0xffdc84,
                    );
                }
            }
        }
        let play = self.x(self.time);
        if play >= l.ruler[0] && play <= l.ruler[0] + l.ruler[2] {
            let y = l.ruler[1];
            scene.line([play, y + 1.], [play, l.height - 2.], 1.5, PLAYHEAD);
            scene.polygon(
                vec![
                    [play - 5., y],
                    [play + 5., y],
                    [play + 5., y + 8.],
                    [play, y + 14.],
                    [play - 5., y + 8.],
                ],
                PLAYHEAD,
            );
        }
    }
    fn draw_picture(&mut self, scene: &mut Scene, size: Size) -> Result<()> {
        let r = self.layout.preview;
        let [x, y, w, h] = r;
        scene.rect([x - 2., y - 2., w + 4., h + 4.], 0x384355);
        if self.doc().clips.is_empty() {
            scene.rect(r, self.doc().background);
        } else {
            let scale = size
                .scale
                .clamp(1., 2.)
                .min(1280. / w)
                .min(900. / h)
                .min(self.doc().width as f32 / w);
            let image = self.preview(
                (w * scale).round().max(1.) as u32,
                (h * scale).round().max(1.) as u32,
            )?;
            scene.image(r, image);
        }
        if self.player.is_none()
            && let Some(c) = self.session.clip()
            && c.visual(&self.session)
            && !matches!(c.source, Source::Camera)
            && c.contains(self.time)
            && self.doc().enabled(c, self.doc().solo())
        {
            let camera = self.doc().camera(self.time, self.doc().solo());
            let points = corners(r, camera.project(c.pose_at(self.time)));
            let mut outline = points.to_vec();
            outline.push(points[0]);
            scene.path(outline, 1., ACCENT);
            for [px, py] in points {
                scene.rect([px - 3., py - 3., 6., 6.], ACCENT);
            }
        }
        if let Some(Drag {
            kind: DragKind::Pen,
            points,
            ..
        }) = &self.drag
        {
            scene.path(
                points.iter().map(|[u, v]| [x + w * u, y + h * v]).collect(),
                self.pen_width * w / self.doc().width as f32,
                self.pen_color,
            );
        }
        Ok(())
    }
    pub(super) fn draw(&mut self, size: Size) -> Result<View> {
        self.layout = Layout::new(size, self.doc());
        // A trim or move can modify clips before the revision is committed.
        let stable = self
            .drag
            .as_ref()
            .is_none_or(|d| matches!(d.kind, DragKind::Range | DragKind::Seek));
        let mut cache = std::mem::take(&mut self.waveforms);
        if !stable
            || cache.revision != self.revision()
            || cache.ruler != self.layout.ruler
            || cache.top != self.top
            || cache.zoom != self.zoom
            || cache.scroll != self.scroll
        {
            cache = Waveforms {
                revision: self.revision(),
                ruler: self.layout.ruler,
                top: self.top,
                zoom: self.zoom,
                scroll: self.scroll,
                ..Waveforms::default()
            };
        }
        let mut scene = Scene::new(0x0e131c);
        let tool = self.doc().tool;
        let clock = format!(
            "{}   /   {}",
            stamp(self.time),
            stamp(self.doc().duration())
        );
        scene.text([14., 8.], clock, 12., FG);
        if size.w > 435. {
            let detail = if self.sound() {
                format!("{} Hz   •   Stereo", self.doc().rate)
            } else {
                format!(
                    "{} × {}   •   {} fps",
                    self.doc().width,
                    self.doc().height,
                    self.doc().fps
                )
            };
            scene.text([size.w - 166., 8.], detail, 12., MUTED);
        }
        if let Some(recorder) = &self.recorder {
            let [x, y, w, h] = self.layout.preview;
            let (elapsed, peak) = recorder.level();
            let label = if elapsed > 0. {
                format!(
                    "●  {}    ·    트랙 {}",
                    stamp(elapsed),
                    self.session.layer().unwrap_or(0) + 1
                )
            } else {
                "마이크 입력을 기다리는 중…".into()
            };
            scene.rect([x, y, w, h], 0x131f27);
            scene.text([x + 12., y + h / 2. - 32.], label, 16., FG);
            let full = (w - 24.).max(1.);
            scene.rect([x + 12., y + h / 2. + 6., full, 12.], 0x344153);
            let normalized = ((20. * peak.log10() + 60.) / 60.).clamp(0., 1.);
            if normalized > 0. {
                scene.rect(
                    [x + 12., y + h / 2. + 6., full * normalized, 12.],
                    if peak > 0.98 { PLAYHEAD } else { 0x69d5b8 },
                );
            }
        } else if self.sound() {
            self.draw_wave(&mut scene, &mut cache);
        } else if let Err(e) = self.draw_picture(&mut scene, size) {
            self.stop();
            scene.text(
                [16., 44.],
                short(&format!("미리보기 오류  {e}"), (size.w / 14.) as usize),
                12.,
                PLAYHEAD,
            );
        }
        if self.recorder.is_none()
            && self.doc().clips.is_empty()
            && self.layout.preview[2] > 275.
            && self.layout.preview[3] > 65.
        {
            let [x, y, w, h] = self.layout.preview;
            let hint = match tool {
                Tool::Sound => "오디오 파일을 끌어서 시작하세요",
                Tool::Ani => "펜이나 도형으로 첫 장면을 그려 보세요",
                Tool::Effect => "텍스트나 도형에 모션을 더하세요",
                Tool::Film => "영상이나 이미지를 끌어서 시작하세요",
            };
            let tw = hint.chars().count() as f32 * 12.;
            scene.rect(
                [x + w / 2. - tw / 2. - 14., y + h / 2. - 19., tw + 28., 38.],
                0x222d3e,
            );
            scene.text([x + w / 2. - tw / 2., y + h / 2. - 9.], hint, 13., FG);
        }
        self.draw_tracks(&mut scene, &mut cache);
        if stable {
            self.waveforms = cache;
        }
        let status = if self.recorder.is_some() {
            "● 마이크 녹음 중 · Space로 끝내기".into()
        } else if !self.message.is_empty() {
            self.message.clone()
        } else if let Some(i) = self.marker_index() {
            format!("마커 · {}", short(&self.doc().markers[i].name, 56))
        } else {
            let hint = if self.pen {
                "캔버스 드래그로 그리기 · Esc로 종료"
            } else if self.sound() {
                "파형 드래그로 구간 선택 · Space 재생 · S 분할"
            } else {
                "Shift + 눈금 드래그로 구간 선택 · Space 재생 · S 분할 · K 키 추가"
            };
            format!(
                "{}   ·   클립 {}개   ·   {}",
                tool.name(),
                self.doc().clips.len(),
                hint
            )
        };
        Ok(View {
            toolbar: self.toolbar(),
            side: self.inspector(),
            scene,
            status,
            repaint_ms: self
                .player
                .as_ref()
                .map(|_| (1000 / self.doc().fps as u64).clamp(12, 40))
                .or_else(|| self.recorder.as_ref().map(|_| 100)),
        })
    }
}

impl Media {
    pub(super) fn cancel_drag(&mut self) {
        if let Some(d) = self.drag.take() {
            self.session = d.before;
            self.time = d.when;
            self.cached = None;
        }
    }
    pub(super) fn pointer(&mut self, p: Pointer) -> Result<()> {
        match p.phase {
            Phase::Wheel => {
                if self.drag.is_some() {
                    return Ok(());
                }
                if p.shift || p.delta[0].abs() > p.delta[1].abs() {
                    let delta = if p.shift { p.delta[1] } else { p.delta[0] };
                    self.scroll = (self.scroll
                        - delta as f64 * self.zoom / self.layout.ruler[2].max(1.) as f64)
                        .clamp(0., MAX_TIME);
                } else if p.alt || p.at[0] < self.layout.ruler[0] {
                    self.top = if p.delta[1] < 0. {
                        (self.top + 1).min(MAX_LAYERS - 1)
                    } else {
                        self.top.saturating_sub(1)
                    };
                } else {
                    self.magnify(
                        (-p.delta[1] as f64 / 300.).clamp(-1., 1.).exp(),
                        self.pos(p.at[0]),
                    );
                }
            }
            Phase::Down if p.button == Button::Left => {
                self.stop();
                self.cancel_drag();
                self.range = None;
                self.begin_drag(p)?;
            }
            Phase::Move | Phase::Up => {
                if let Some(mut d) = self.drag.take() {
                    if let Err(e) = self.drag_to(&mut d, p) {
                        self.session = d.before;
                        self.cached = None;
                        return Err(e);
                    }
                    if p.phase == Phase::Up {
                        if matches!(d.kind, DragKind::Pen) {
                            self.finish_pen(&d.points)?;
                        }
                        self.commit(d.before)?;
                    } else {
                        self.drag = Some(d);
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }
    fn begin_drag(&mut self, p: Pointer) -> Result<()> {
        let at = p.at;
        let l = self.layout;
        let mut points = vec![];
        let kind = if inside(at, l.ruler) && p.shift {
            self.seek(self.pos(at[0]));
            DragKind::Range
        } else if at[1] >= l.ruler[1] {
            if inside(at, l.ruler)
                && at[1] >= l.y() - 10.
                && let Some((i, _)) = self
                    .doc()
                    .markers
                    .iter()
                    .enumerate()
                    .filter_map(|(i, m)| {
                        let d = (self.x(m.at) - at[0]).abs();
                        (d <= 6.).then_some((i, d))
                    })
                    .min_by(|a, b| a.1.total_cmp(&b.1))
            {
                self.recall_marker(i);
                return Ok(());
            }
            if at[0] < l.ruler[0] {
                if matches!(self.doc().tool, Tool::Sound | Tool::Film) && at[1] >= l.y() {
                    let row = ((at[1] - l.y()) / l.row) as u16;
                    let layer = self.top + row;
                    if row < l.rows && layer < MAX_LAYERS {
                        self.session.selected = None;
                        self.session.lane = Some(layer);
                        if self.sound() {
                            self.seek(0.);
                            self.scroll = 0.;
                        } else {
                            self.panel = controls::Panel::Mixer;
                        }
                    }
                }
                return Ok(());
            }
            let hit = self
                .doc()
                .clips
                .iter()
                .enumerate()
                .rev()
                .find(|(_, c)| self.clip_rect(c).is_some_and(|r| inside(at, r)))
                .map(|(i, _)| i);
            if let Some(i) = hit {
                self.session.selected = Some(i);
                let c = &self.doc().clips[i];
                let r = self.clip_rect(c).context("클립 위치를 확인하세요.")?;
                let (left, right) = (self.x(c.start), self.x(c.end()));
                let key = c
                    .keys
                    .iter()
                    .position(|k| distance(at, [self.x(c.start + k.at), r[1] + r[3] - 8.]) < 7.);
                if let Some(k) = key {
                    self.time = c.start + c.keys[k].at;
                    DragKind::Keyframe(k)
                } else if r[2] > 10. && (at[0] - left).abs() < 6. {
                    self.time = c.start;
                    DragKind::Left
                } else if r[2] > 10. && (at[0] - right).abs() < 6. {
                    self.time = (c.end() - self.doc().frame()).max(c.start);
                    DragKind::Right
                } else {
                    self.time = self
                        .doc()
                        .snap(self.pos(at[0]))
                        .clamp(c.start, (c.end() - EPS).max(c.start));
                    DragKind::Clip
                }
            } else {
                self.seek(self.pos(at[0]));
                if at[1] >= l.y() {
                    self.session.selected = None;
                    let lane = self.top + ((at[1] - l.y()) / l.row) as u16;
                    self.session.lane = (matches!(self.doc().tool, Tool::Sound | Tool::Film)
                        && lane < MAX_LAYERS)
                        .then_some(lane);
                }
                DragKind::Seek
            }
        } else if !inside(at, l.preview) {
            return Ok(());
        } else if self.sound() {
            self.seek(self.pos(at[0]));
            DragKind::Range
        } else if self.pen {
            points.push(l.relative(at));
            DragKind::Pen
        } else {
            let solo = self.doc().solo();
            let camera = self.doc().camera(self.time, solo);
            let hit = self
                .doc()
                .clips
                .iter()
                .enumerate()
                .filter(|(i, c)| {
                    c.contains(self.time)
                        && c.visual(&self.session)
                        && self.doc().enabled(c, solo)
                        && (!c.source.is_effect() || self.session.selected == Some(*i))
                        && (matches!(c.source, Source::Camera)
                            || contains(at, l.preview, camera.project(c.pose_at(self.time))))
                })
                .max_by_key(|(_, c)| (c.source.is_effect(), c.layer));
            let Some((i, c)) = hit else {
                self.session.selected = None;
                return Ok(());
            };
            let handle = !matches!(c.source, Source::Camera)
                && corners(l.preview, camera.project(c.pose_at(self.time)))
                    .iter()
                    .any(|&corner| distance(at, corner) <= 8.);
            self.session.selected = Some(i);
            if handle {
                DragKind::Scale
            } else {
                DragKind::Shift
            }
        };
        self.drag = Some(Drag {
            kind,
            origin: at,
            before: self.session.clone(),
            when: self.time,
            points,
        });
        Ok(())
    }
    fn drag_to(&mut self, d: &mut Drag, p: Pointer) -> Result<()> {
        let l = self.layout;
        let at = p.at;
        match d.kind {
            DragKind::Seek => {
                self.seek(self.pos(at[0]));
                return Ok(());
            }
            DragKind::Range => {
                let time = self.doc().snap(self.pos(at[0])).clamp(0., MAX_TIME);
                let a = d.when.min(time);
                let b = d.when.max(time);
                self.range = (b - a > EPS).then_some([a, b]);
                self.time = a;
                return Ok(());
            }
            DragKind::Pen => {
                let v = l.relative(at).map(|x| x.clamp(0., 1.));
                if d.points.len() < MAX_POINTS
                    && d.points
                        .last()
                        .is_none_or(|&prev| distance(prev, v) > 0.0004)
                {
                    d.points.push(v);
                }
                return Ok(());
            }
            _ => {}
        }
        if distance(d.origin, at) < 1.5 {
            self.session = d.before.clone();
            self.time = d.when;
            self.cached = None;
            return Ok(());
        }
        let c = d.before.clip().context("선택한 클립이 없습니다.")?;
        let mut edited = c.clone();
        let (dx, dy) = (at[0] - d.origin[0], at[1] - d.origin[1]);
        let dt = dx as f64 * self.zoom / l.ruler[2] as f64;
        let snap = |t: f64, span: f64| {
            if p.alt {
                return t;
            }
            let doc = &d.before.doc;
            if self.snapping {
                // Keep the attraction radius constant on screen. For moves,
                // align whichever end of the clip is closer to an edit point.
                let radius = 6. * self.zoom / f64::from(l.ruler[2]);
                let edits = doc
                    .clips
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| Some(*i) != d.before.selected)
                    .flat_map(|(_, c)| [c.start, c.end()]);
                let marks = doc.markers.iter().flat_map(|m| [m.at, m.at + m.length]);
                if let Some(start) = edits
                    .chain(marks)
                    .flat_map(|edge| [edge, edge - span])
                    .filter(|&v| v >= 0. && (t - v).abs() <= radius)
                    .min_by(|&a, &b| (a - t).abs().total_cmp(&(b - t).abs()))
                {
                    return start;
                }
            }
            doc.snap(t)
        };
        match d.kind {
            DragKind::Shift | DragKind::Scale => {
                let camera = d.before.doc.camera(d.when, d.before.doc.solo());
                let mut pose = c.pose_at(d.when);
                if matches!(d.kind, DragKind::Scale) {
                    let projected = camera.project(pose);
                    let center = [
                        l.preview[0] + projected.x * l.preview[2] / 100.,
                        l.preview[1] + projected.y * l.preview[3] / 100.,
                    ];
                    let scale = distance(at, center) / distance(d.origin, center).max(1.);
                    pose.w = (pose.w * scale).clamp(0.01, 2000.);
                    pose.h = (pose.h * scale).clamp(0.01, 2000.);
                } else {
                    let [x, y] = camera.inverse_delta([dx / l.preview[2], dy / l.preview[3]]);
                    let scale = if matches!(c.source, Source::Camera) {
                        -100.
                    } else {
                        100.
                    };
                    pose.x = (pose.x + x * scale).clamp(-2000., 2000.);
                    pose.y = (pose.y + y * scale).clamp(-2000., 2000.);
                }
                edited.set_pose(d.when, pose, self.keying);
            }
            DragKind::Keyframe(i) => {
                let min = if i > 0 {
                    c.keys[i - 1].at + EPS * 2.
                } else {
                    0.
                };
                let max = c.keys.get(i + 1).map_or(c.length, |k| k.at - EPS * 2.);
                let t = (snap(c.start + c.keys[i].at + dt, 0.) - c.start).clamp(min, max);
                edited.keys[i].at = t;
                self.time = c.start + t;
            }
            DragKind::Left | DragKind::Right => {
                let source = c.asset(&self.session).and_then(|a| a.length);
                let [min, max] = c.bounds(source);
                let unit = self.doc().frame().min(c.length);
                if matches!(d.kind, DragKind::Left) {
                    let left = snap(c.start + dt, 0.).clamp(min, (c.end() - unit).max(min));
                    edited.trim(left, c.end(), source);
                    self.time = left;
                } else {
                    let right = snap(c.end() + dt, 0.).clamp((c.start + unit).min(max), max);
                    edited.trim(c.start, right, source);
                    self.time = (right - unit).max(c.start);
                }
            }
            DragKind::Clip => {
                edited.start = snap(c.start + dt, c.length).clamp(0., MAX_TIME - c.length);
                edited.layer = (c.layer as f32 + (dy / l.row).round())
                    .clamp(0., (MAX_LAYERS - 1) as f32) as u16;
                self.time = (d.when + edited.start - c.start).clamp(0., MAX_TIME);
            }
            _ => {}
        }
        *self.session.clip_mut()? = edited;
        self.cached = None;
        Ok(())
    }
    fn finish_pen(&mut self, stroke: &[Point]) -> Result<()> {
        ensure!(!stroke.is_empty(), "펜 경로가 없습니다.");
        let camera = self.doc().camera(self.time, self.doc().solo());
        let stroke = stroke.iter().map(|&p| camera.world(p)).collect::<Vec<_>>();
        let mut min = [f32::INFINITY; 2];
        let mut max = [f32::NEG_INFINITY; 2];
        for p in &stroke {
            for j in 0..2 {
                min[j] = min[j].min(p[j]);
                max[j] = max[j].max(p[j]);
            }
        }
        let w = (max[0] - min[0]).max(0.001);
        let h = (max[1] - min[1]).max(0.001);
        let points = stroke
            .iter()
            .map(|p| [(p[0] - min[0]) / w, (p[1] - min[1]) / h])
            .collect();
        let mut c = self.new_clip(Source::Stroke(points), "펜");
        c.stroke_width = (c.stroke_width / camera.zoom).clamp(0.1, 500.);
        c.pose.x = (min[0] + w / 2.) * 100.;
        c.pose.y = (min[1] + h / 2.) * 100.;
        c.pose.w = w * 100.;
        c.pose.h = h * 100.;
        self.insert(c)
    }
}

#[test]
fn film_drag_snaps_the_trailing_edge_and_alt_bypasses_both_grids() -> Result<()> {
    let mut m = Media::new(Tool::Film, None)?;
    m.layout = Layout::new(
        Size {
            w: 820.,
            h: 570.,
            scale: 1.,
        },
        m.doc(),
    );
    m.zoom = 10.;
    m.session.doc.clips = vec![
        Clip::new(Source::Shape(Shape::Box), "left", 0., 2.),
        Clip::new(Source::Shape(Shape::Box), "right", 4., 2.),
    ];
    let drag = |m: &mut Media, alt: bool| -> Result<()> {
        let y = m.layout.y() + m.layout.row / 2.;
        let from = m.x(1.);
        let to = m.x(2.945);
        for (phase, x) in [(Phase::Down, from), (Phase::Move, to), (Phase::Up, to)] {
            m.pointer(Pointer {
                phase,
                button: Button::Left,
                at: [x, y],
                delta: [0., 0.],
                clicks: 1,
                ctrl: false,
                shift: false,
                alt,
            })?;
        }
        Ok(())
    };
    drag(&mut m, false)?;
    assert_eq!(m.doc().clips[0].end(), 4.);
    m.event(Event::Undo)?;
    drag(&mut m, true)?;
    assert!((m.doc().clips[0].end() - 3.945).abs() < 1e-5);
    m.event(Event::Undo)?;
    m.action("snap")?;
    drag(&mut m, false)?;
    assert!((m.doc().clips[0].end() - 3.9333333333).abs() < 1e-5);
    Ok(())
}
