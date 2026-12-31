//! Painting tools share the brush's channel conversions and history checkpoint.
//! Sample the composite once per stroke so clone never feeds its own output back.
use super::*;
use texturecraft_geom::{NO_TRI, TrianglePartition, UvGBuffer};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Tool {
    Brush,
    Erase,
    Orbit,
    Pick,
    Clone,
    Smudge,
    Polygon,
    Island,
    Path,
    Projection,
}

pub(super) const ADVANCED: [(Tool, &str, &str); 6] = [
    (Tool::Clone, "clone", "복제 도장"),
    (Tool::Smudge, "smudge", "문지르기"),
    (Tool::Path, "path", "경로 그리기"),
    (Tool::Polygon, "polygon-fill", "다각형 채우기"),
    (Tool::Island, "island-fill", "UV 섬 채우기"),
    (Tool::Projection, "projection", "표면에 데칼 배치"),
];

pub(super) struct Sample {
    pixels: TileImage,
    offset: Point,
    previous: Point,
}

impl Sample {
    pub(super) fn advance(&mut self, at: Point, smudge: bool) -> Point {
        if smudge {
            self.offset = [self.previous[0] - at[0], self.previous[1] - at[1]];
            self.previous = at;
        }
        self.offset
    }

    pub(super) fn get(&self, x: u32, y: u32, mirror: bool) -> Option<[f32; 3]> {
        let [dx, dy] = self.offset;
        let u = (x as f32 + if mirror { -dx } else { dx }).round();
        let v = (y as f32 + dy).round();
        if u < 0. || v < 0. || u >= self.pixels.width() as f32 || v >= self.pixels.height() as f32 {
            return None;
        }
        let [r, g, b, _] = self.pixels.get(u as u32, v as u32);
        Some([r, g, b].map(from_u16))
    }
}

impl Texture {
    pub(super) fn sample(&self, index: usize, start: Point) -> Result<Sample> {
        ensure!(!self.mask, "마스크 편집을 끄고 사용하세요.");
        let (w, h) = self.journal.state.project.texture_sets[index].size();
        let offset = if self.tool == Tool::Clone {
            let (set, [u, v]) = self
                .clone_from
                .context("Ctrl 클릭으로 복제할 위치를 지정하세요.")?;
            ensure!(set == index, "같은 재질 세트에서 복제할 위치를 선택하세요.");
            [u * w as f32 - start[0], v * h as f32 - start[1]]
        } else {
            [0.; 2]
        };
        let full;
        let surface = if let Some(cache) = self.sets.get(&index).filter(|s| s.size() == (w, h)) {
            cache
        } else {
            full = compose::CompositeSet::new(&self.journal.state, index, false)?;
            &full
        };
        let pixels = surface
            .composite
            .channels
            .get(&self.channel)
            .context("복제할 채널이 없습니다.")?
            .clone();
        Ok(Sample {
            pixels,
            offset,
            previous: start,
        })
    }

    pub(super) fn path_rect(&self, motion: Motion) -> Rect {
        if motion == Motion::PaintUv {
            self.uv_rect
        } else {
            self.viewer.rect
        }
    }
    fn path_point(&self, (motion, [u, v]): (Motion, Point)) -> Point {
        let [x, y, w, h] = self.path_rect(motion);
        [x + u * w, y + v * h]
    }
    pub(super) fn apply_path(&mut self) -> Result<()> {
        ensure!(self.path.len() >= 2, "경로에 점을 두 개 이상 추가하세요.");
        let path = std::mem::take(&mut self.path);
        let mut drag = Drag {
            motion: path[0].0,
            last: self.path_point(path[0]),
            started: false,
            sample: None,
        };
        for vertex in path {
            let point = self.path_point(vertex);
            self.stroke(&mut drag, point)?;
            drag.last = point;
        }
        if drag.started && self.channel == Channel::Height {
            self.invalidate();
        }
        Ok(())
    }

    pub(super) fn paint_region(&mut self, index: usize, uv: Point) -> Result<()> {
        let model = &self.journal.state;
        let set = &model.project.texture_sets[index];
        let mesh = &model.source.mesh;
        let (w, h) = set.size();
        let full;
        let buf = if let Some(cache) = self.sets.get(&index).filter(|c| c.size() == (w, h)) {
            &cache.buffer
        } else {
            full = UvGBuffer::try_new(mesh, set.material, w, h)?;
            &full
        };
        let x = ((uv[0] * w as f32) as u32).min(w - 1);
        let y = ((uv[1] * h as f32) as u32).min(h - 1);
        let tri = buf.tri[(y * w + x) as usize];
        ensure!(tri != NO_TRI, "UV 표면 안을 선택하세요.");
        let groups = if self.tool == Tool::Island {
            TrianglePartition::uv_islands(mesh, set.material)
        } else {
            // A polygon survives import as triangles with their shared diagonals marked.
            TrianglePartition::new(mesh, set.material, |mesh, t| {
                let mask = mesh.diagonals.get(t).copied().unwrap_or_default();
                let Some(v) = mesh.tri(t) else {
                    return Vec::new();
                };
                (0..3)
                    .filter(|i| mask & (1 << i) != 0)
                    .map(|i| {
                        let a = v[i];
                        let b = v[(i + 1) % 3];
                        (a.min(b), a.max(b))
                    })
                    .collect()
            })
        };
        let group = groups.group(tri).context("메시 영역을 확인하세요.")?;
        let mut chosen = vec![false; mesh.triangle_count()];
        for &t in group {
            chosen[t as usize] = true;
        }
        let mut next = model.clone();
        if next.set != index {
            ensure!(!self.mask, "편집 중인 마스크의 재질을 선택하세요.");
            next.select_set(index)?;
        }
        next.ensure_layer()?;
        let mut pen = self.pen();
        let image = pen.target(&mut next, self.mask, self.channel)?;
        let old = image.bytes();
        for (i, &t) in buf.tri.iter().enumerate() {
            if t != NO_TRI && chosen[t as usize] {
                pen.blend(
                    image,
                    i as u32 % w,
                    i as u32 / w,
                    pen.value,
                    self.brush.opacity,
                );
            }
        }
        let cost = old.max(image.bytes());
        self.commit(next, cost)
    }

    pub(super) fn tool_controls(&self, side: &mut Vec<Control>, scene: &mut Scene) {
        if let Some((_, _, name)) = ADVANCED.iter().find(|(tool, _, _)| self.tool == *tool) {
            side.push(Control::section(*name));
            if matches!(self.tool, Tool::Smudge | Tool::Clone) && self.mask {
                side.push(Control::choice("mask-edit", "마스크 편집 끄기", self.mask));
            }
        }
        if self.tool == Tool::Clone {
            side.push(Control::note("Ctrl 클릭으로 원본 지정 · 드래그로 복제"));
            if let Some((index, [u, v])) = self.clone_from
                && index == self.journal.state.set
                && self.layout != Layout::Model
            {
                let [x, y, w, h] = self.uv_rect;
                let [x, y] = [x + u * w, y + v * h];
                scene.line([x - 7., y], [x + 7., y], 2., ACCENT);
                scene.line([x, y - 7.], [x, y + 7.], 2., ACCENT);
            }
        }
        if self.tool == Tool::Path {
            side.extend([
                Control::note("클릭으로 점 추가 · Enter 적용 · Esc 취소"),
                Control::button("path-apply", "경로에 붓칠"),
                Control::button("path-clear", "경로 지우기"),
            ]);
            if self.path.len() > 1 {
                scene.path(
                    self.path.iter().map(|&p| self.path_point(p)).collect(),
                    1.5,
                    ACCENT,
                );
            }
            for &point in &self.path {
                scene.circle(self.path_point(point), 3.5, INK);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::super::check::*;
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn clone_smudge_and_path_use_composited_pixels_and_keep_one_undo() -> Result<()> {
        let mut t = Texture::open(None)?;
        t.event(field("resolution", "128"))?;
        t.event(action("uv"))?;
        t.event(field("brush.color", "#ed2200"))?;
        t.event(field("brush.radius", "6"))?;
        t.view(SIZE)?;
        let [x, y, w, h] = t.uv_rect;
        let at = |u: f32, v: f32| [x + u * w / 128., y + v * h / 128.];
        let from = at(30., 64.);
        t.event(pointer(Phase::Down, from))?;
        t.event(pointer(Phase::Up, from))?;
        let red = t.current_maps()?[&Channel::BaseColor][(30, 64)];
        let before = t.current_maps()?[&Channel::BaseColor][(82, 64)];
        assert_ne!(red, before);
        t.event(action("clone"))?;
        let mut pick = pointer(Phase::Down, from);
        if let Event::Pointer(p) = &mut pick {
            p.ctrl = true;
        }
        t.event(pick)?;
        t.event(field("brush.color", "#003cee"))?;
        let target = at(82., 64.);
        t.event(pointer(Phase::Down, target))?;
        t.event(pointer(Phase::Up, target))?;
        assert_eq!(t.current_maps()?[&Channel::BaseColor][(82, 64)], red);
        t.event(Event::Undo)?;
        assert_eq!(t.current_maps()?[&Channel::BaseColor][(82, 64)], before);
        t.event(action("smudge"))?;
        let original = t.current_maps()?[&Channel::BaseColor].clone();
        t.event(pointer(Phase::Down, from))?;
        t.event(pointer(Phase::Up, at(39., 64.)))?;
        assert_ne!(t.current_maps()?[&Channel::BaseColor], original);
        t.event(Event::Undo)?;
        assert_eq!(t.current_maps()?[&Channel::BaseColor], original);
        let revision = t.revision();
        t.event(action("path"))?;
        for point in [from, target, at(82., 88.)] {
            t.event(pointer(Phase::Down, point))?;
        }
        assert_eq!(t.revision(), revision);
        t.event(action("path-apply"))?;
        assert!(t.current_maps()?[&Channel::BaseColor][(65, 64)][2] > 225);
        t.event(Event::Undo)?;
        assert_eq!(t.revision(), revision);
        Ok(())
    }

    #[test]
    fn polygon_and_island_paint_are_bounded_by_mesh_topology() -> Result<()> {
        let dir = tempdir()?;
        let file = dir.path().join("tiles.obj");
        fs::write(
            &file,
            "v 0 0 0\nv 1 0 0\nv 0 1 0\nv 1 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nvt 1 1\nf 1/1 2/2 3/3\nf 3/3 2/2 4/4\n",
        )?;
        let mut t = Texture::open(Some(&file))?;
        t.event(field("resolution", "128"))?;
        t.event(field("brush.color", "#ee1700"))?;
        t.event(action("polygon-fill"))?;
        t.paint_region(0, [0.25, 0.5])?;
        let c = Channel::BaseColor;
        let maps = t.current_maps()?;
        assert_ne!(maps[&c][(32, 64)], maps[&c][(96, 64)]);
        t.event(action("island-fill"))?;
        t.paint_region(0, [0.25, 0.5])?;
        let maps = t.current_maps()?;
        assert_eq!(maps[&c][(32, 64)], maps[&c][(96, 64)]);
        t.event(Event::Undo)?;
        let maps = t.current_maps()?;
        assert_ne!(maps[&c][(32, 64)], maps[&c][(96, 64)]);
        Ok(())
    }

    #[test]
    fn decal_material_and_perspective_camera_roundtrip_without_external_image() -> Result<()> {
        let dir = tempdir()?;
        let image = dir.path().join("label.png");
        png(&image, 24, 12)?;
        let mut t = Texture::open(None)?;
        t.event(field("resolution", "128"))?;
        t.event(action("pbr-fill"))?;
        t.event(field("metallic", "0.75"))?;
        t.event(field("roughness", "0.25"))?;
        assert!(t.current_maps()?[&Channel::Metallic][(64, 64)][0].abs_diff(191) <= 1);
        t.event(action("camera-right"))?;
        t.event(action("camera-perspective"))?;
        t.event(action("camera-save"))?;
        t.event(field("camera-name.0", "오른쪽 시점"))?;
        t.event(Event::Files("projection-image".into(), vec![image.clone()]))?;
        t.event(action("project.triplanar"))?;
        t.event(field("projection-scale", "2"))?;
        t.view(SIZE)?;
        let [x, y, w, h] = t.viewer.rect;
        let center = [x + 0.5 * w, y + 0.5 * h];
        t.event(pointer(Phase::Down, center))?;
        t.event(field("decal-rotation", "23"))?;
        let file = dir.path().join("surface.tcraft");
        let painted = t.current_maps()?[&Channel::BaseColor].clone();
        assert!(painted.pixels().any(|p| p != &painted[(0, 0)]));
        t.write(&file, "")?;
        fs::remove_file(image)?;
        let mut opened = Texture::open(Some(&file))?;
        opened.event(action("camera.0"))?;
        assert!(opened.viewer.perspective);
        assert_eq!(opened.journal.state.project.cameras[0].name, "오른쪽 시점");
        assert_eq!(opened.current_maps()?[&Channel::BaseColor], painted);
        let LayerKind::Fill(fill) = &opened.journal.state.layer()?.kind else {
            bail!("missing decal")
        };
        assert_eq!(fill.projection.placed().unwrap().rotation, 23.);
        Ok(())
    }
}
