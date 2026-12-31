//! Graph layout, socket hit testing and painting share the same coordinates.
//! Moving a card updates graph positions without evaluating any texture nodes.
use super::*;

const WIDTH: f32 = 176.;
const HEIGHT: f32 = 132.;
const HEADER: f32 = 32.;

struct Port {
    key: String,
    at: Point,
    color: Color,
}

pub(super) struct Card {
    pub id: NodeId,
    pub rect: Rect,
    inputs: Vec<Port>,
    outputs: Vec<Port>,
}

impl Card {
    pub(super) fn new(model: &Model, node: &Node) -> Self {
        let (inputs, outputs) = eval::ports(&model.package, model.graph(), node);
        let count = inputs.len().max(outputs.len());
        let height = HEIGHT.max(HEADER + count as f32 * 22. + 8.);
        let [x, y] = node.pos;
        let ports = |list: Vec<eval::Port>, left: f32| {
            let step = (height - HEADER) / (list.len() + 1) as f32;
            list.into_iter()
                .enumerate()
                .map(|(i, p)| Port {
                    key: p.id,
                    at: [left, y + HEADER + step * (i + 1) as f32],
                    color: match p.kind {
                        nodes::PortKind::Value => 0xebac60,
                        nodes::PortKind::Color => 0x6ea3ef,
                        nodes::PortKind::Gray => 0xbecad5,
                        nodes::PortKind::Any => 0x79d9c8,
                    },
                })
                .collect()
        };
        Self {
            id: node.id,
            rect: [x, y, WIDTH, height],
            inputs: ports(inputs, x),
            outputs: ports(outputs, x + WIDTH),
        }
    }
    fn socket(&self, key: &str, input: bool) -> Option<Point> {
        let ports = if input { &self.inputs } else { &self.outputs };
        ports.iter().find(|p| p.key == key).map(|p| p.at)
    }
}

#[derive(Default)]
pub(super) struct Layout {
    pane: Rect,
    graph: Rect,
    pub fit: bool,
    viewport: Viewport,
    pub cards: Vec<Card>,
}

impl Layout {
    fn arrange(&mut self, size: Size, model: &Model) {
        let left = (size.w * 0.36).max(1.);
        let graph = [left, 0., (size.w - left).max(1.), size.h.max(1.)];
        if self.graph != graph {
            self.fit = true;
        }
        self.pane = [0., 0., left, size.h];
        self.graph = graph;
        self.cards = model
            .graph()
            .nodes
            .iter()
            .map(|node| Card::new(model, node))
            .collect();
        if self.fit {
            self.fit = false;
            let mut lo = [f32::INFINITY; 2];
            let mut hi = [f32::NEG_INFINITY; 2];
            for r in self
                .cards
                .iter()
                .map(|card| card.rect)
                .chain(arrange::annotations(model.graph()).map(|a| a.rect(model.graph())))
            {
                for i in 0..2 {
                    lo[i] = lo[i].min(r[i]);
                    hi[i] = hi[i].max(r[i] + r[i + 2]);
                }
            }
            self.viewport = Viewport::default();
            if lo[0].is_finite() {
                let z = ((graph[2] - 62.) / (hi[0] - lo[0]))
                    .min((graph[3] - 86.) / (hi[1] - lo[1]))
                    .clamp(0.05, 1.2);
                self.viewport.zoom = z;
                self.viewport.pan = [-0.5 * (lo[0] + hi[0]) * z, -0.5 * (lo[1] + hi[1]) * z + 9.];
            }
        }
        let z = self.viewport.zoom;
        let x = graph[0] + graph[2] * 0.5 + self.viewport.pan[0];
        let y = graph[1] + graph[3] * 0.5 + self.viewport.pan[1];
        let screen = |[px, py]: Point| [x + px * z, y + py * z];
        for card in &mut self.cards {
            let [left, top, w, h] = card.rect;
            let [left, top] = screen([left, top]);
            card.rect = [left, top, w * z, h * z];
            for p in card.inputs.iter_mut().chain(&mut card.outputs) {
                p.at = screen(p.at);
            }
        }
    }

    pub(super) fn screen(&self, [x, y, w, h]: Rect) -> Rect {
        let z = self.viewport.zoom;
        [
            self.graph[0] + self.graph[2] * 0.5 + self.viewport.pan[0] + x * z,
            self.graph[1] + self.graph[3] * 0.5 + self.viewport.pan[1] + y * z,
            w * z,
            h * z,
        ]
    }

    fn socket_at(&self, [x, y]: Point, input: bool) -> Option<(NodeId, String)> {
        self.cards.iter().rev().find_map(|c| {
            let ports = if input { &c.inputs } else { &c.outputs };
            let port = ports
                .iter()
                .find(|p| (p.at[0] - x).hypot(p.at[1] - y) < 10.)?;
            Some((c.id, port.key.clone()))
        })
    }
}

fn marquee([x, y]: Point, [u, v]: Point) -> Rect {
    [x.min(u), y.min(v), (u - x).abs(), (v - y).abs()]
}

fn wire(scene: &mut Scene, [x, y]: Point, [u, v]: Point, c: Color) {
    let arm = ((x - u).abs() * 0.48).clamp(32., 160.);
    let points = (0..=20)
        .map(|i| {
            let t = i as f32 / 20.;
            let s = 1. - t;
            [
                s * s * s * x
                    + 3. * s * s * t * (x + arm)
                    + 3. * s * t * t * (u - arm)
                    + t * t * t * u,
                y + s.mul_add(-2., -1.) * (y - v) * t * t,
            ]
        })
        .collect();
    scene.path(points, 1.8, c);
}

impl Material {
    pub(super) fn finish_wire(&mut self, to: NodeId, input: &str) -> Result<()> {
        let Some(Wire {
            from,
            output,
            detach,
        }) = self.pending.take()
        else {
            return Ok(());
        };
        let mut next = self.model().clone();
        if let Some((id, key)) = detach {
            if id == to && key == input {
                return Ok(());
            }
            next.graph_mut().disconnect(id, &key);
        }
        next.link(from, &output, to, input)?;
        next.choose([to]);
        self.commit(next, false)
    }

    pub(super) fn pointer(&mut self, p: Pointer) -> Result<()> {
        self.cursor = p.at;
        let pane = inside(p.at, self.layout.pane);
        match p.phase {
            Phase::Wheel if pane => self.viewer.wheel(p.delta[1]),
            Phase::Wheel => self.layout.viewport.wheel(p, self.layout.graph),
            Phase::Down if pane => {
                self.drag = Some(if p.alt || p.button == Button::Right {
                    Drag::Light
                } else {
                    Drag::Rotate
                });
            }
            Phase::Down => {
                self.drag = None;
                if let Some((to, key)) = self.layout.socket_at(p.at, true) {
                    self.select(to)?;
                    if p.button == Button::Right || p.alt {
                        return self.action(&format!("disconnect.{key}"));
                    }
                    if self.pending.is_some() {
                        return self.finish_wire(to, &key);
                    }
                    if let Some(c) = self.model().graph().input_of(to, &key) {
                        self.pending = Some(Wire {
                            from: c.from,
                            output: c.from_port.clone(),
                            detach: Some((to, key)),
                        });
                        self.drag = Some(Drag::Wire);
                    }
                } else if let Some((from, key)) = self.layout.socket_at(p.at, false) {
                    self.select(from)?;
                    self.pending = Some(Wire {
                        from,
                        output: key,
                        detach: None,
                    });
                    self.drag = Some(Drag::Wire);
                } else if p.button == Button::Left
                    && let Some(card) = self
                        .layout
                        .cards
                        .iter()
                        .rev()
                        .find(|c| inside(p.at, c.rect))
                {
                    let id = card.id;
                    if p.shift || p.ctrl {
                        return self.journal.state.toggle(id);
                    }
                    if self.model().chosen(id) {
                        let mut ids = self.model().selection();
                        ids.insert(0, id);
                        self.journal.state.choose(ids);
                    } else {
                        self.select(id)?;
                    }
                    let original = self.model().origin()?;
                    if p.alt {
                        let fit = self.layout.fit;
                        self.action("duplicate")?;
                        self.layout.fit = fit;
                        self.journal.state.translate(original)?;
                    }
                    if p.clicks >= 2 {
                        self.focus = Some("label".into());
                    }
                    self.drag = Some(Drag::Item {
                        start: p.at,
                        original,
                        moved: p.alt,
                    });
                } else if p.shift && p.button == Button::Left {
                    self.drag = Some(Drag::Marquee(p.at));
                } else if p.button == Button::Left
                    && let Some(item) = {
                        let g = self.model().graph();
                        arrange::annotations(g)
                            .rev()
                            .find(|a| inside(p.at, self.layout.screen(a.rect(g))))
                    }
                {
                    self.journal.state.annotate(item);
                    if p.clicks >= 2 {
                        self.focus = Some("item-text".into());
                    }
                    self.drag = Some(Drag::Item {
                        start: p.at,
                        original: self.model().origin()?,
                        moved: false,
                    });
                } else {
                    self.pending = None;
                    self.drag = Some(Drag::Pan);
                }
            }
            Phase::Move | Phase::Up => {
                let Some(drag) = self.drag else { return Ok(()) };
                if p.phase == Phase::Up {
                    self.drag = None;
                }
                match drag {
                    Drag::Marquee(start) if p.phase == Phase::Up => {
                        let [x, y, w, h] = marquee(start, p.at);
                        let mut ids = self.model().selection();
                        for card in &self.layout.cards {
                            let [l, t, cw, ch] = card.rect;
                            if l < x + w && l + cw > x && t < y + h && t + ch > y {
                                ids.push(card.id);
                            }
                        }
                        self.journal.state.choose(ids);
                    }
                    Drag::Item {
                        start,
                        original,
                        moved,
                    } => {
                        let dx = p.at[0] - start[0];
                        let dy = p.at[1] - start[1];
                        if !moved && dx.hypot(dy) < 2. {
                            if p.phase == Phase::Up
                                && let Some(id) = self.model().selected
                            {
                                self.select(id)?;
                            }
                            return Ok(());
                        }
                        let zoom = self.layout.viewport.zoom;
                        let next = [original[0] + dx / zoom, original[1] + dy / zoom];
                        if self.model().origin()? == next {
                            return Ok(());
                        }
                        // Resolve frame membership at the start of the gesture. A
                        // frame crossing another node must not pick it up mid-drag.
                        let mut edit = if moved
                            && matches!(self.model().annotation, Some(Annotation::Frame(_)))
                        {
                            self.journal
                                .past
                                .back()
                                .context("이동 기록이 없습니다.")?
                                .state
                                .clone()
                        } else {
                            self.model().clone()
                        };
                        edit.translate(next)?;
                        edit.validate()?;
                        if moved {
                            self.journal.state = edit;
                            self.journal.touch();
                        } else {
                            self.journal.commit(edit, 0);
                            if p.phase == Phase::Move {
                                self.drag = Some(Drag::Item {
                                    start,
                                    original,
                                    moved: true,
                                });
                            }
                        }
                    }
                    Drag::Wire if p.phase == Phase::Up && !pane => {
                        if let Some((to, key)) = self.layout.socket_at(p.at, true) {
                            return self.finish_wire(to, &key);
                        }
                    }
                    Drag::Pan if p.phase == Phase::Move => self.layout.viewport.pan(p.delta),
                    Drag::Rotate if p.phase == Phase::Move => self.viewer.orbit(p.delta),
                    Drag::Light if p.phase == Phase::Move => self.viewer.relight(p.delta[0]),
                    _ => {}
                }
            }
        }
        Ok(())
    }
    pub(super) fn draw(&mut self, scene: &mut Scene, size: Size) {
        let model = &self.journal.state;
        self.layout.arrange(size, model);
        let Some(render) = &self.render else { return };
        let graph = model.graph();
        let layout = &self.layout;
        let [left, _, w, h] = layout.graph;
        let zoom = layout.viewport.zoom;
        let step = (40. * zoom).clamp(24., 100.);
        let mut x = left + (layout.viewport.pan[0] + w * 0.5).rem_euclid(step);
        while x < left + w {
            scene.line([x, 0.], [x, h], 1., 0x20232a);
            x += step;
        }
        let mut y = (layout.viewport.pan[1] + h * 0.5).rem_euclid(step);
        while y < h {
            scene.line([left, y], [left + w, y], 1., 0x20232a);
            y += step;
        }
        for item in arrange::annotations(graph) {
            let r @ [x, y, width, height] = layout.screen(item.rect(graph));
            if x + width < left || x > size.w || y + height < 0. || y > size.h {
                continue;
            }
            let (text, color) = match item {
                Annotation::Frame(i) => {
                    let f = &graph.frames[i];
                    let [r, g, b, a] = f.color;
                    let color =
                        packed([r, g, b].map(|v| (linear_to_srgb(v.max(0.)) * 255.).round() as u8));
                    scene.tint([x, y, width, height], color, a.clamp(0., 1.));
                    (
                        if f.title_visible {
                            f.title.as_str()
                        } else {
                            ""
                        },
                        color,
                    )
                }
                Annotation::Comment(i) => {
                    scene.rect(r, 0x574928);
                    (graph.comments[i].text.as_str(), 0xe4bc69)
                }
            };
            scene.outline(
                r,
                1.5,
                if model.annotation == Some(item) {
                    ACCENT
                } else {
                    color
                },
            );
            let font = (14. * zoom).clamp(10., 16.);
            let cols = ((width - 12.) / font).floor() as usize;
            if cols > 0 {
                let mut text = text.chars().take(1024).peekable();
                let mut row = y + 5.;
                while row + font <= y + height && text.peek().is_some() {
                    let line = text
                        .by_ref()
                        .take(cols)
                        .take_while(|c| *c != '\n')
                        .collect::<String>();
                    scene.text([x + 6., row], line, font, INK);
                    row += font + 3.;
                    if matches!(item, Annotation::Frame(_)) {
                        break;
                    }
                }
            }
        }
        let cards = layout
            .cards
            .iter()
            .map(|card| (card.id, card))
            .collect::<BTreeMap<_, _>>();
        for c in &graph.connections {
            if let Some(from) = cards
                .get(&c.from)
                .and_then(|a| a.socket(&c.from_port, false))
                && let Some(to) = cards.get(&c.to).and_then(|a| a.socket(&c.to_port, true))
            {
                let highlight = model.selected.is_some_and(|i| i == c.to || i == c.from);
                wire(scene, from, to, if highlight { ACCENT } else { 0x8c9dad });
            }
        }
        if let Some(Wire {
            from: id,
            output: key,
            ..
        }) = &self.pending
            && let Some(start) = cards.get(id).and_then(|a| a.socket(key, false))
        {
            wire(scene, start, self.cursor, 0xffc869);
        }
        for (card, node) in layout.cards.iter().zip(&graph.nodes) {
            let [x, y, w, height] = card.rect;
            if x + w < left - 12. || x > size.w + 12. || y + height < 0. || y > size.h {
                continue;
            }
            let chosen = model.chosen(node.id);
            let accent = if render.errors.contains_key(&node.id) {
                0xaf4651
            } else if node.disabled {
                0x424750
            } else if node.def == "output" {
                0x266c69
            } else if node.instance.is_some() {
                0x755348
            } else {
                0x3a547b
            };
            scene.rect([x + 3., y + 5., w, height], 0x0d1116);
            scene.rect(card.rect, 0x2a3038);
            scene.rect([x, y, w, HEADER * zoom], accent);
            if w > 58. {
                let font = (13. * zoom).clamp(10., 16.);
                let length = ((w - 10.) / font).max(2.) as usize;
                scene.text(
                    [x + 6., y + (HEADER * zoom - font) * 0.38],
                    controls::title(node)
                        .chars()
                        .take(length)
                        .collect::<String>(),
                    font,
                    INK,
                );
            }
            let thumb = [
                x + 12. * zoom,
                y + (HEADER + 6.) * zoom,
                w - 24. * zoom,
                height - (HEADER + 12.) * zoom,
            ];
            if let Some(img) = render.thumbnails.get(&node.id) {
                scene.image(
                    fit(thumb, img.width() as f32 / img.height() as f32),
                    img.clone(),
                );
            }
            if node.disabled {
                scene.tint(card.rect, 0x10151a, 0.5);
            }
            scene.outline(
                card.rect,
                if chosen { 2. } else { 1. },
                if chosen { ACCENT } else { 0x536172 },
            );
            for p in card.inputs.iter().chain(&card.outputs) {
                let hot = (self.cursor[0] - p.at[0]).hypot(self.cursor[1] - p.at[1]) < 10.;
                let r = (zoom * 5.5).clamp(3.6, 7.) + if hot { 2. } else { 0. };
                scene.circle(p.at, r + 1.8, 0x11161b);
                scene.circle(p.at, r, if hot { 0xffd583 } else { p.color });
                if hot {
                    scene.text([p.at[0] + 11., p.at[1] - 9.], p.key.clone(), 12., INK);
                }
            }
        }

        if let Some(Drag::Marquee(start)) = self.drag {
            let r = marquee(start, self.cursor);
            scene.tint(r, ACCENT, 0.1);
            scene.outline(r, 1., ACCENT);
        }
        scene.rect(layout.pane, 0x20242b);
        scene.line([left, 0.], [left, h], 1., 0x444d55);
        let panel = [10., 38., (left - 20.).max(1.), (h - 80.).max(1.)];
        let title = match self.preview {
            Preview::Surface => {
                self.viewer.scene(
                    scene,
                    panel,
                    &self.mesh,
                    &[(0, &render.maps)],
                    self.journal.revision,
                    1.,
                );
                if left > 160. {
                    scene.text([12., h - 29.], "드래그 회전 · Alt 조명", 11., SUBTLE);
                }
                "3D 미리보기".to_owned()
            }
            Preview::Map | Preview::Node => {
                let (image, label) = if self.preview == Preview::Map {
                    (render.maps.get(&self.channel), pbr::title(self.channel))
                } else {
                    (
                        model.selected.and_then(|id| render.thumbnails.get(&id)),
                        "선택한 노드",
                    )
                };
                if let Some(image) = image {
                    scene.image(
                        fit(panel, image.width() as f32 / image.height() as f32),
                        image.clone(),
                    );
                } else {
                    scene.text([14., h * 0.5], "연결된 이미지 없음", 12., SUBTLE);
                }
                label.to_owned()
            }
        };
        scene.text([14., 13.], title, 12., INK);
        scene.rect([left + 1., 0., w, 30.], 0x1c2028);
        scene.text(
            [left + 12., 8.],
            format!(
                "{}   ·   {:.0} %",
                graph.name.chars().take(26).collect::<String>(),
                zoom * 100.
            ),
            12.,
            SUBTLE,
        );
    }
}
