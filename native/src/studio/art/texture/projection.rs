//! Editable projected resources remain native TextureCraft fills. Original
//! bytes are archived alongside the mesh, independent of the source path.
use super::*;
use texturecraft_core::{Decal, Projection};
use texturecraft_geom::glam::Vec3;

impl Model {
    fn fill_mut(&mut self) -> Result<&mut Fill> {
        let LayerKind::Fill(fill) = &mut self.layer_mut()?.kind else {
            bail!("채우기 레이어를 선택하세요.")
        };
        Ok(fill)
    }
}

impl Texture {
    pub(super) fn import_projection(&mut self, path: &Path) -> Result<()> {
        let bytes = archive::read(path)?;
        let mut next = self.journal.state.clone();
        let used = next
            .images
            .values()
            .map(|i| i.width as u64 * i.height as u64)
            .sum::<u64>();
        let image = texturecraft_formats::image_res::decode_image_within(
            &bytes,
            (16 * MIB as u64).saturating_sub(used),
        )?;
        let cost = bytes.len() + image.rgba.len() * 16;
        let channel = self.channel;
        let mut n = next.images.len() + 1;
        let name = loop {
            let name = format!("Projection_{n}.{}", archive::extension(path));
            if !next.images.contains_key(&name) && !next.source.file.resources.contains_key(&name) {
                break name;
            }
            n += 1;
        };
        next.images.insert(
            name.clone(),
            Arc::new(compose::ImageRes::new(
                image.width,
                image.height,
                image.rgba,
                image.srgb,
            )),
        );
        next.imports.insert(name.clone(), Arc::new(bytes));
        if !next.current().has_channel(channel) {
            next.project.texture_sets[next.set].add_channel(channel);
        }
        let mut fill = Fill::default();
        fill.sources.insert(channel, Source::image(name));
        next.add(&archive::name(path), LayerKind::Fill(fill), &[channel])?;
        self.commit(next, cost)?;
        self.tool = Tool::Projection;
        Ok(())
    }

    pub(super) fn place_decal(&mut self, index: usize, [u, v]: Point) -> Result<()> {
        let mut next = self.journal.state.clone();
        ensure!(next.set == index, "선택한 레이어의 재질 세트에 배치하세요.");
        self.ensure(index)?;
        let buf = &self.sets[&index].buffer;
        let x = ((u * buf.width as f32) as u32).min(buf.width - 1);
        let y = ((v * buf.height as f32) as u32).min(buf.height - 1);
        let mesh = &next.source.mesh;
        let s = buf
            .surface(mesh, (y * buf.width + x) as usize)
            .context("UV 표면 안을 선택하세요.")?;
        let (min, max) = mesh.bounds();
        let width = ((max - min).max_element() * 0.35).max(0.001);
        let aspect = match &next.layer()?.kind {
            LayerKind::Fill(fill) => fill
                .sources
                .values()
                .find_map(|src| match src {
                    Source::Image { name, .. } => next
                        .images
                        .get(name)
                        .map(|img| img.height as f32 / img.width as f32),
                    _ => None,
                })
                .unwrap_or(1.),
            _ => bail!("데칼 이미지를 추가하거나 채우기 레이어를 선택하세요."),
        };
        let fill = next.fill_mut()?;
        let mut decal = fill.projection.placed().copied().unwrap_or(Decal {
            center: [0.; 3],
            normal: [0.; 3],
            up: [0.; 3],
            size: [width, width * aspect],
            rotation: 0.,
            offset: [0.; 2],
            depth: width * 0.6,
            symmetry: None,
            flip: [false; 2],
        });
        decal.center = s.pos.to_array();
        decal.normal = s.nrm.to_array();
        let up = if s.nrm.y.abs() > 0.98 {
            -Vec3::Z
        } else {
            Vec3::Y
        };
        decal.up = (up - s.nrm * s.nrm.dot(up)).normalize_or_zero().to_array();
        fill.projection = Projection::decal(decal);
        self.commit(next, 0)
    }

    pub(super) fn projection(&mut self, mode: &str) -> Result<()> {
        let mut next = self.journal.state.clone();
        let fill = next.fill_mut()?;
        fill.projection = match mode {
            "uv" => Projection::default(),
            "triplanar" => Projection::triplanar(),
            "planar" => Projection::Planar {
                scale: 1.,
                axis: 2,
                offset: [0.; 3],
                uv: Default::default(),
                projector: Default::default(),
                placed: None,
            },
            "sphere" => Projection::Spherical {
                scale: 1.,
                offset: [0.; 3],
                uv: Default::default(),
                projector: Default::default(),
            },
            "cylinder" => Projection::Cylindrical {
                scale: 1.,
                axis: 1,
                offset: [0.; 3],
                uv: Default::default(),
                projector: Default::default(),
                angle: 360.,
            },
            _ => bail!("투영 방식을 확인하세요."),
        };
        self.commit(next, 0)
    }

    pub(super) fn fill_field(&mut self, key: &str, text: &str) -> Result<()> {
        let mut next = self.journal.state.clone();
        let fill = next.fill_mut()?;
        if matches!(key, "roughness" | "metallic") {
            let c = if key == "roughness" {
                Channel::Roughness
            } else {
                Channel::Metallic
            };
            let Some(Source::Uniform(v)) = fill.sources.get_mut(&c) else {
                bail!("재질 채우기 레이어를 선택하세요.")
            };
            *v = [number(text, 0., 1.)?; 3];
        } else if key == "projection-scale" {
            let v = number(text, 0.001, 1000.)?;
            match &mut fill.projection {
                Projection::Uv { scale, .. } => *scale = [v; 2],
                Projection::Triplanar { scale, .. }
                | Projection::Spherical { scale, .. }
                | Projection::Cylindrical { scale, .. }
                | Projection::Planar {
                    scale,
                    placed: None,
                    ..
                } => *scale = v,
                _ => bail!("투영 방식을 확인하세요."),
            }
        } else {
            let Projection::Planar {
                placed: Some(d), ..
            } = &mut fill.projection
            else {
                bail!("데칼을 먼저 배치하세요.")
            };
            match key {
                "decal-width" => d.size[0] = number(text, 0.00001, 1e6)?,
                "decal-height" => d.size[1] = number(text, 0.00001, 1e6)?,
                "decal-depth" => d.depth = number(text, 0.00001, 1e6)?,
                "decal-rotation" => d.rotation = number(text, -360., 360.)?,
                _ => bail!("데칼 속성을 확인하세요."),
            }
        }
        self.commit(next, 0)
    }

    pub(super) fn projection_controls(&self, list: &mut Vec<Control>) {
        if self.tool == Tool::Projection {
            list.push(Control::files(
                "projection-image",
                "데칼 이미지 추가",
                false,
            ));
            list.push(Control::note(
                "이미지·패턴 채우기 레이어 선택 후 표면을 클릭해 배치",
            ));
        }
        let Ok(layer) = self.journal.state.layer() else {
            return;
        };
        let LayerKind::Fill(fill) = &layer.kind else {
            return;
        };
        for (c, id, label) in [
            (Channel::Metallic, "metallic", "금속성"),
            (Channel::Roughness, "roughness", "거칠기"),
        ] {
            if let Some(Source::Uniform(v)) = fill.sources.get(&c) {
                list.push(Control::field(id, label, v[0]));
            }
        }
        if fill
            .sources
            .values()
            .all(|v| matches!(v, Source::Uniform(_)))
            && fill.projection.placed().is_none()
        {
            return;
        }
        list.push(Control::section("재질 투영"));
        for (key, label) in [
            ("uv", "UV"),
            ("triplanar", "트라이플래너"),
            ("planar", "평면"),
            ("sphere", "구면"),
            ("cylinder", "원통"),
        ] {
            list.push(Control::button(format!("project.{key}"), label));
        }
        let scale = match &fill.projection {
            Projection::Uv { scale, .. } => scale[0],
            Projection::Triplanar { scale, .. }
            | Projection::Spherical { scale, .. }
            | Projection::Cylindrical { scale, .. }
            | Projection::Planar {
                scale,
                placed: None,
                ..
            } => *scale,
            Projection::Planar {
                placed: Some(d), ..
            } => {
                list.extend([
                    Control::field("decal-width", "데칼 너비", d.size[0]),
                    Control::field("decal-height", "데칼 높이", d.size[1]),
                    Control::field("decal-rotation", "데칼 회전 °", d.rotation),
                    Control::field("decal-depth", "투영 깊이", d.depth),
                ]);
                return;
            }
            _ => return,
        };
        list.push(Control::field("projection-scale", "투영 배율", scale));
    }
}
