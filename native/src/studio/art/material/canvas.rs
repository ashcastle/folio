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
    fn new(model: &Model, node: &Node) -> Self {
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
            for card in &self.cards {
                for i in 0..2 {
                    lo[i] = lo[i].min(card.rect[i]);
                    hi[i] = hi[i].max(card.rect[i] + card.rect[i + 2]);
                }
            }
            self.viewport = Viewport::default();
            if !self.cards.is_empty() {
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
    fn finish_wire(&mut self, to: NodeId, input: &str) -> Result<()> {
        let Some((from, output)) = self.pending.take() else {
            return Ok(());
        };
        let mut next = self.model().clone();
        next.link(from, &output, to, input)?;
        next.selected = Some(to);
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
                        self.pending = Some((c.from, c.from_port.clone()));
                        self.drag = Some(Drag::Wire);
                    }
                } else if let Some((from, key)) = self.layout.socket_at(p.at, false) {
                    self.select(from)?;
                    self.pending = Some((from, key));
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
                    self.select(id)?;
                    if p.clicks >= 2 {
                        self.focus = Some("label".into());
                    }
                    self.drag = Some(Drag::Node {
                        id,
                        start: p.at,
                        original: self.model().node()?.pos,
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
                    Drag::Node {
                        id,
                        start,
                        original,
                        moved,
                    } => {
                        let dx = p.at[0] - start[0];
                        let dy = p.at[1] - start[1];
                        if !moved && dx.hypot(dy) < 2. {
                            return Ok(());
                        }
                        let zoom = self.layout.viewport.zoom;
                        let next = [original[0] + dx / zoom, original[1] + dy / zoom];
                        ensure!(
                            next.iter().all(|v| v.is_finite() && v.abs() < 1e7),
                            "노드를 작업 영역 안으로 이동하세요."
                        );
                        if self.model().graph().node(id)?.pos == next {
                            return Ok(());
                        }
                        if !moved {
                            self.journal.begin(0);
                            if p.phase == Phase::Move {
                                self.drag = Some(Drag::Node {
                                    id,
                                    start,
                                    original,
                                    moved: true,
                                });
                            }
                        } else {
                            self.journal.touch();
                        }
                        self.journal.state.graph_mut().node_mut(id)?.pos = next;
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
        if let Some((id, key)) = &self.pending
            && let Some(start) = cards.get(id).and_then(|a| a.socket(key, false))
        {
            wire(scene, start, self.cursor, 0xffc869);
        }
        for (card, node) in layout.cards.iter().zip(&graph.nodes) {
            let [x, y, w, height] = card.rect;
            if x + w < left - 12. || x > size.w + 12. || y + height < 0. || y > size.h {
                continue;
            }
            let chosen = Some(node.id) == model.selected;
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
