use super::*;
use craft_geom::kurbo::ParamCurve;
use vectorcraft_doc::NodeId;

#[derive(Clone, Copy, PartialEq)]
pub(super) struct Grip {
    id: NodeId,
    subpath: usize,
    anchor: usize,
    which: Option<&'static str>,
}

fn xy_of(p: Point) -> XY {
    [p.x, p.y]
}

impl Vector {
    fn path_id(&self) -> Option<NodeId> {
        let [id] = self.state().selection.objects.as_slice() else {
            return None;
        };
        Some(*id)
    }

    // Use the same canvas coordinates for picking, drawing and engine edits.
    fn visit_grips(&self, mut visit: impl FnMut(Grip, Point, Point)) {
        let Some(id) = self.path_id() else { return };
        let Some(node) = hit::drawn_object(&self.state().doc, id) else {
            return;
        };
        let Some(path) = node.anchor_path() else {
            return;
        };
        for (subpath, sp) in path.subpaths.iter().enumerate() {
            for (anchor, a) in sp.anchors.iter().enumerate() {
                let grip = Grip {
                    id,
                    subpath,
                    anchor,
                    which: None,
                };
                for (which, h) in [("in", a.h_in), ("out", a.h_out)] {
                    if h != a.p && sp.has_segment(anchor, which == "out") {
                        visit(
                            Grip {
                                which: Some(which),
                                ..grip
                            },
                            a.p,
                            h,
                        );
                    }
                }
                visit(grip, a.p, a.p);
            }
        }
    }
    fn nearest_grip(&self, p: Point, tol: f64) -> Option<Grip> {
        let mut best = tol;
        let mut found = None;
        self.visit_grips(|g, _, q| {
            let d = q.distance(p);
            if d <= best {
                best = d;
                found = Some(g);
            }
        });
        found
    }
    pub(super) fn pick_grip(&mut self, at: XY, tol: f64) -> Result<bool> {
        let p = Point::new(at[0], at[1]);
        self.grip = self.nearest_grip(p, tol);
        if self.grip.is_none() {
            let hit = hit::hit_test(
                &self.state().doc,
                p,
                HitOptions {
                    tol,
                    outline: self.outline,
                    ..Default::default()
                },
            );
            let ids: Vec<_> = hit.into_iter().map(|h| h.leaf.0).collect();
            self.command("select.set", json!({"ids":ids}))?;
            self.grip = self.nearest_grip(p, tol);
        }
        Ok(self.grip.is_some())
    }
    pub(super) fn draw_grips(&self, scene: &mut Scene, cam: Camera, delta: Option<XY>) {
        let [dx, dy] = delta.unwrap_or_default();
        // Preview only the affected segments. The engine commits the exact
        // smooth-handle constraints and live corners once, on release.
        if let (Some(g), Some(_)) = (self.grip, delta)
            && let Some(node) = hit::drawn_object(&self.state().doc, g.id)
            && let Some(path) = node.anchor_path()
            && let Some(sp) = path.subpaths.get(g.subpath)
            && g.anchor < sp.anchors.len()
        {
            let offset = craft_geom::kurbo::Vec2::new(dx, dy);
            for out in [false, true] {
                if !sp.has_segment(g.anchor, out) || g.which.is_some_and(|w| (w == "out") != out) {
                    continue;
                }
                let i = if out {
                    g.anchor
                } else {
                    (g.anchor + sp.anchors.len() - 1) % sp.anchors.len()
                };
                let mut c = sp.segment(i);
                if out {
                    c.p1 += offset;
                    if g.which.is_none() {
                        c.p0 += offset;
                    }
                } else {
                    c.p2 += offset;
                    if g.which.is_none() {
                        c.p3 += offset;
                    }
                }
                scene.path(
                    (0..=32)
                        .map(|i| cam.screen(xy_of(c.eval(i as f64 / 32.))))
                        .collect(),
                    1.5,
                    SELECT,
                );
            }
        }
        self.visit_grips(|g, base, pos| {
            let shift = |p: Point, active: bool| {
                cam.screen(if active {
                    [p.x + dx, p.y + dy]
                } else {
                    xy_of(p)
                })
            };
            let active = self.grip == Some(g);
            let moving = self.grip == Some(Grip { which: None, ..g });
            let [x, y] = shift(pos, active || moving);
            let r = if g.which.is_some() {
                scene.line(shift(base, moving), [x, y], 1., SELECT);
                3.
            } else {
                4.
            };
            scene.rect(
                [x - r, y - r, r * 2., r * 2.],
                if active { 0xff8024 } else { 0xffffff },
            );
            scene.outline([x - r, y - r, r * 2., r * 2.], 1.5, SELECT);
        });
    }

    fn insert_grip(&mut self, a: &Params) -> Result<()> {
        let id = self.path_id().context("경로를 선택하세요.")?;
        let p = Point::new(a.start[0], a.start[1]);
        let (subpath, segment, t, _, _) = {
            let node = hit::drawn_object(&self.state().doc, id).context("경로를 선택하세요.")?;
            let path = node.anchor_path().context("편집할 경로를 선택하세요.")?;
            path.nearest(p)
                .filter(|&(_, _, t, _, d)| d <= a.tolerance && t > 0. && t < 1.)
                .context("선분 위를 두 번 클릭하세요.")?
        };
        let result = self.command(
            "path.insertAnchor",
            json!({"id":id.0,"subpath":subpath,"segment":segment,"t":t}),
        )?;
        let anchor = result["anchor"]
            .as_u64()
            .context("추가한 기준점을 찾을 수 없습니다.")? as usize;
        self.grip = Some(Grip {
            id,
            subpath,
            anchor,
            which: None,
        });
        Ok(())
    }
    pub(super) fn edit_grip(&mut self, cmd: &str, a: &Params) -> Result<()> {
        if cmd == "node.insert" {
            return self.insert_grip(a);
        }
        let g = self
            .grip
            .filter(|g| Some(g.id) == self.path_id())
            .context("기준점을 선택하세요.")?;
        let mut args = json!({"id":g.id.0,"subpath":g.subpath,"anchor":g.anchor});
        let op = match cmd {
            "node.move" => {
                let mut pos = None;
                self.visit_grips(|grip, _, p| {
                    if g == grip {
                        pos = Some(p)
                    }
                });
                let p = pos.context("기준점을 다시 선택하세요.")?;
                let [dx, dy] = a.delta();
                args["x"] = json!(p.x + dx);
                args["y"] = json!(p.y + dy);
                args["drawn"] = json!(true);
                if let Some(which) = g.which {
                    args["which"] = json!(which);
                    "path.setHandle"
                } else {
                    "path.moveAnchor"
                }
            }
            "node.delete" => "path.removeAnchor",
            "node.smooth" | "node.corner" => {
                args["to"] = json!(if cmd == "node.smooth" {
                    "smooth"
                } else {
                    "corner"
                });
                "path.convertAnchor"
            }
            _ => bail!("기준점 편집 도구를 확인하세요."),
        };
        self.command(op, args)?;
        if cmd != "node.move" {
            self.grip = (cmd != "node.delete").then_some(Grip { which: None, ..g });
        }
        Ok(())
    }
}
