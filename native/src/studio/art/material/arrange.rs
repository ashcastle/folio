//! Selection, annotations and arrangement operate in graph coordinates.
//! The model owns selection so undo restores the same set of editable nodes.
use super::*;
use materialcraft_core::{Comment, Frame};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Annotation {
    Frame(usize),
    Comment(usize),
}

impl Annotation {
    pub(super) fn rect(self, graph: &Graph) -> Rect {
        match self {
            Self::Frame(i) => graph.frames[i].rect,
            Self::Comment(i) => {
                let c = &graph.comments[i];
                [c.pos[0], c.pos[1], c.size[0], c.size[1]]
            }
        }
    }
}

pub(super) fn annotations(g: &Graph) -> impl DoubleEndedIterator<Item = Annotation> {
    (0..g.frames.len())
        .map(Annotation::Frame)
        .chain((0..g.comments.len()).map(Annotation::Comment))
}

fn bounds(cards: &[(NodeId, Rect)]) -> Result<Rect> {
    ensure!(!cards.is_empty(), "노드를 먼저 선택하세요.");
    let mut lo = [f32::INFINITY; 2];
    let mut hi = [f32::NEG_INFINITY; 2];
    for (_, rect) in cards {
        for a in 0..2 {
            lo[a] = lo[a].min(rect[a]);
            hi[a] = hi[a].max(rect[a] + rect[a + 2]);
        }
    }
    Ok([lo[0], lo[1], hi[0] - lo[0], hi[1] - lo[1]])
}

impl Model {
    pub(super) fn choose(&mut self, ids: impl IntoIterator<Item = NodeId>) {
        let mut ids = ids.into_iter();
        self.annotation = None;
        self.selected = ids.next();
        self.others = ids.filter(|id| Some(*id) != self.selected).collect();
    }

    pub(super) fn chosen(&self, id: NodeId) -> bool {
        self.selected == Some(id) || self.others.contains(&id)
    }

    pub(super) fn selection(&self) -> Vec<NodeId> {
        self.selected
            .into_iter()
            .chain(self.others.iter().copied())
            .collect()
    }

    pub(super) fn toggle(&mut self, id: NodeId) -> Result<()> {
        self.graph().node(id)?;
        let mut ids = self.selection();
        if self.chosen(id) {
            ids.retain(|n| *n != id);
        } else {
            ids.insert(0, id);
        }
        self.choose(ids);
        Ok(())
    }

    pub(super) fn annotate(&mut self, item: Annotation) {
        self.choose([]);
        self.annotation = Some(item);
    }

    fn cards(&self) -> Vec<(NodeId, Rect)> {
        self.graph()
            .nodes
            .iter()
            .filter(|n| self.chosen(n.id))
            .map(|n| (n.id, canvas::Card::new(self, n).rect))
            .collect()
    }

    pub(super) fn align(&mut self, mode: &str) -> Result<()> {
        let mut cards = self.cards();
        let axis = match mode {
            "left" | "right" | "hcenter" | "hdistribute" => 0,
            "top" | "bottom" | "vcenter" | "vdistribute" => 1,
            "grid" => {
                for (id, r) in cards {
                    self.graph_mut().node_mut(id)?.pos =
                        [r[0], r[1]].map(|v| (v / 40.).round() * 40.);
                }
                return Ok(());
            }
            _ => bail!("정렬 방식을 확인하세요."),
        };
        ensure!(cards.len() >= 2, "노드를 두 개 이상 선택하세요.");
        let rect = bounds(&cards)?;
        let lo = rect[axis];
        let extent = rect[axis + 2];
        cards.sort_by(|a, b| a.1[axis].total_cmp(&b.1[axis]));
        let gap = (extent - cards.iter().map(|(_, r)| r[axis + 2]).sum::<f32>())
            / (cards.len() - 1) as f32;
        let gap = if gap < 0. { 24. } else { gap };
        let distribute = mode.ends_with("distribute");
        let mut cursor = lo;
        let cross = 1 - axis;
        if !distribute {
            cards.sort_by(|a, b| a.1[cross].total_cmp(&b.1[cross]));
        }
        let mut next_row = f32::NEG_INFINITY;
        for (id, r) in cards {
            let len = r[axis + 2];
            let pos = &mut self.graph_mut().node_mut(id)?.pos;
            if !distribute {
                if pos[cross] < next_row {
                    pos[cross] = next_row + 24.;
                }
                next_row = pos[cross] + r[cross + 2];
            }
            pos[axis] = match mode {
                "left" | "top" => lo,
                "right" | "bottom" => lo + extent - len,
                "vcenter" | "hcenter" => lo + (extent - len) * 0.5,
                _ => cursor,
            };
            cursor += len + gap;
        }
        Ok(())
    }

    pub(super) fn duplicate(&mut self, linked: bool) -> Result<()> {
        let ids = self.selection();
        let [_, y, _, _] = bounds(&self.cards())?;
        let bottom = self
            .graph()
            .nodes
            .iter()
            .map(|n| {
                let [_, top, _, height] = canvas::Card::new(self, n).rect;
                top + height
            })
            .fold(y, f32::max);
        let mut copies = BTreeMap::new();
        for id in &ids {
            let mut node = self.graph().node(*id)?.clone();
            ensure!(node.def != "output", "출력 노드를 제외하고 복제하세요.");
            node.pos[1] += bottom + 24. - y;
            node.id = self.graph_mut().add_node(&node.def, node.pos);
            let new = node.id;
            *self.graph_mut().node_mut(new)? = node;
            copies.insert(*id, new);
        }
        // An unlinked group retains its internal topology. Only inputs
        // from nodes outside the group are left disconnected.
        let wires = self
            .graph()
            .connections
            .iter()
            .filter(|c| copies.contains_key(&c.to) && (linked || copies.contains_key(&c.from)))
            .cloned()
            .collect::<Vec<_>>();
        for c in wires {
            let from = copies.get(&c.from).copied().unwrap_or(c.from);
            self.link(from, &c.from_port, copies[&c.to], &c.to_port)?;
        }
        self.choose(ids.iter().map(|id| copies[id]));
        Ok(())
    }

    pub(super) fn add_annotation(&mut self, frame: bool) -> Result<()> {
        let id = self.graph_mut().alloc_id();
        if frame {
            let [x, y, w, h] = bounds(&self.cards())?;
            self.graph_mut().frames.push(Frame {
                id,
                title: "표면 처리".into(),
                title_visible: true,
                description: String::new(),
                rect: [x - 24., y - 54., w + 48., h + 78.],
                color: [0.13, 0.42, 0.74, 0.18],
            });
            self.annotate(Annotation::Frame(self.graph().frames.len() - 1));
        } else {
            let [x, mut y] = self.node().map(|n| n.pos).unwrap_or([0., 0.]);
            y -= 104.;
            let g = self.graph();
            while g
                .comments
                .iter()
                .any(|c| (c.pos[0] - x).abs() < 200. && (c.pos[1] - y).abs() < 88.)
                || g.nodes.iter().any(|n| {
                    (n.pos[0] - x).abs() < 200. && n.pos[1] < y + 86. && n.pos[1] + 144. > y
                })
            {
                y -= 104.;
            }
            self.graph_mut().comments.push(Comment {
                id,
                text: "주석".into(),
                pos: [x, y],
                size: [200., 80.],
            });
            self.annotate(Annotation::Comment(self.graph().comments.len() - 1));
        }
        Ok(())
    }

    pub(super) fn origin(&self) -> Result<Point> {
        if let Some(item) = self.annotation {
            let [x, y, _, _] = item.rect(self.graph());
            return Ok([x, y]);
        }
        Ok(self.node()?.pos)
    }

    pub(super) fn translate(&mut self, to: Point) -> Result<()> {
        let from = self.origin()?;
        let shift = |p: &mut [f32]| {
            for a in 0..2 {
                p[a] += to[a] - from[a];
            }
        };
        match self.annotation {
            Some(Annotation::Comment(i)) => shift(&mut self.graph_mut().comments[i].pos),
            Some(Annotation::Frame(i)) => {
                let g = self.graph_mut();
                let frame = g.frames[i].clone();
                for node in &mut g.nodes {
                    if frame.contains_position(node.pos) {
                        shift(&mut node.pos);
                    }
                }
                for c in &mut g.comments {
                    if frame.contains_position(c.pos) {
                        shift(&mut c.pos);
                    }
                }
                for f in &mut g.frames {
                    if frame.contains_rect(f.rect) {
                        shift(&mut f.rect);
                    }
                }
            }
            None => {
                for id in self.selection() {
                    shift(&mut self.graph_mut().node_mut(id)?.pos);
                }
            }
        }
        Ok(())
    }

    pub(super) fn annotation_field(&mut self, id: &str, text: &str) -> Result<()> {
        let item = self.annotation.context("주석이나 프레임을 선택하세요.")?;
        ensure!(text.chars().count() <= 1024, "1,024자까지 입력하세요.");
        if matches!(id, "item-x" | "item-y") {
            let mut pos = self.origin()?;
            pos[usize::from(id == "item-y")] = number(text, -1e6, 1e6)?;
            return self.translate(pos);
        }
        let a = usize::from(id == "item-height");
        let g = self.graph_mut();
        match (item, id) {
            (Annotation::Comment(i), "item-text") => g.comments[i].text = text.to_owned(),
            (Annotation::Frame(i), "item-text") => g.frames[i].title = text.to_owned(),
            (Annotation::Frame(i), "item-description") => g.frames[i].description = text.to_owned(),
            (Annotation::Frame(i), "item-color") => {
                let frame = &mut g.frames[i];
                frame.color = controls::rgba(text, frame.color[3])?;
            }
            (Annotation::Frame(i), "item-opacity") => g.frames[i].color[3] = number(text, 0., 1.)?,
            (Annotation::Frame(i), "item-width" | "item-height") => {
                g.frames[i].rect[a + 2] = number(text, 32., 1e6)?
            }
            (Annotation::Comment(i), "item-width" | "item-height") => {
                g.comments[i].size[a] = number(text, 32., 1e6)?
            }
            _ => bail!("주석 또는 프레임 속성을 확인하세요."),
        }
        Ok(())
    }
}
