//! Extract editable PBR channels from embedded glTF images. The mesh
//! importer handles geometry and UVs, this pass also keeps the surface
//! appearance when a textured GLB is opened and painted again.
use super::*;
use craft_mesh::{AlphaMode, Material, TextureRef, Wrap};
use rayon::prelude::*;
use texturecraft_texel::linear_to_srgb;

struct Slot {
    image: Image,
    reference: TextureRef,
}

fn wrap(x: f32, mode: Wrap) -> f32 {
    match mode {
        Wrap::Repeat => x.rem_euclid(1.),
        Wrap::Clamp => x.clamp(0., 1.),
        Wrap::Mirror => 1. - (x.rem_euclid(2.) - 1.).abs(),
    }
}

impl Slot {
    fn render(&self, edge: u32, convert: impl Fn([f32; 4]) -> [f32; 3] + Sync) -> Image {
        let mut output = RgbaImage::new(edge, edge);
        let src = &*self.image;
        let t = self.reference;
        let aligned = t.transform.is_none() && src.dimensions() == (edge, edge);
        output
            .as_mut()
            .par_chunks_mut(4 * edge as usize)
            .enumerate()
            .for_each(|(y, row)| {
                for (x, dest) in row.as_chunks_mut::<4>().0.iter_mut().enumerate() {
                    let sample = if aligned {
                        src[(x as u32, y as u32)]
                    } else {
                        let uv = [
                            (x as f32 + 0.5) / edge as f32,
                            (y as f32 + 0.5) / edge as f32,
                        ];
                        let [u, v] = t.transform.map_or(uv, |m| m.apply(uv));
                        image::imageops::sample_bilinear(
                            src,
                            wrap(u, t.wrap[0]),
                            wrap(v, t.wrap[1]),
                        )
                        .unwrap_or(image::Rgba([0, 0, 0, 255]))
                    };
                    let pixel = convert(sample.0.map(|v| v as f32 / 255.));
                    dest[..3].copy_from_slice(&pixel.map(|v| (255. * v).round() as u8));
                    dest[3] = 255;
                }
            });
        Arc::new(output)
    }
}

struct Reader {
    files: Vec<craft_mesh::Image>,
    decoded: BTreeMap<usize, Option<Image>>,
    remaining: u64,
    partial: bool,
}

impl Reader {
    fn decode(&mut self, id: usize) -> Option<Image> {
        // Never read Image::uri. The bytes must be from the selected
        // file's embedded buffer or an inline data URI.
        let bytes = self.files.get(id)?.data.as_deref()?;
        let (w, h) = texturecraft_formats::image_dimensions(bytes).ok()?;
        self.remaining = self.remaining.checked_sub(u64::from(w) * u64::from(h))?;
        let image = raster::decode(bytes, "png").ok()?;
        if u64::from(image.width()) * u64::from(image.height()) != u64::from(w) * u64::from(h) {
            return None;
        }
        Some(Arc::new(image.into_rgba8()))
    }

    fn slot(&mut self, reference: Option<TextureRef>) -> Option<Slot> {
        let reference = reference?;
        if reference.uv_set != 0 {
            self.partial = true;
            return None;
        }
        if !self.decoded.contains_key(&reference.image) {
            let image = self.decode(reference.image);
            self.decoded.insert(reference.image, image);
        }
        let image = self.decoded.get(&reference.image)?.clone();
        if image.is_none() {
            self.partial = true;
        }
        Some(Slot {
            image: image?,
            reference,
        })
    }

    fn material(&mut self, model: &mut Model, material: &Material) -> Result<()> {
        let color = self.slot(material.base_color_texture);
        let mr = self.slot(material.metallic_roughness_texture);
        let ao = self.slot(material.occlusion_texture);
        let normal = self.slot(material.normal_texture);
        let emissive = self.slot(material.emissive_texture);
        let max_axis = [&color, &mr, &ao, &normal, &emissive]
            .into_iter()
            .filter_map(|slot| slot.as_ref())
            .map(|slot| slot.image.width().max(slot.image.height()))
            .max()
            .unwrap_or(512);
        // Each complete surface can use 40 bytes per atlas pixel across
        // eight 16-bit planes, including their individual coverage.
        let sets = model.project.texture_sets.len().max(1) as u64;
        let edge = [2048u32, 1024, 512, 256, 128]
            .into_iter()
            .find(|&n| {
                n <= max_axis.next_power_of_two()
                    && u64::from(n) * u64::from(n) * sets * 40 <= 320 * MIB as u64
            })
            .unwrap_or(128);
        let index = model.set;
        model.project.texture_sets[index].set_size(edge, edge);
        let mut maps = Maps::new();
        let mut uniform = Fill::default();
        let base = material.base_color;
        let color_scale = |pixel: [f32; 4], scale: [f32; 3]| {
            std::array::from_fn(|c| linear_to_srgb(srgb_to_linear(pixel[c]) * scale[c]))
        };
        if let Some(slot) = &color {
            maps.insert(
                Channel::BaseColor,
                slot.render(edge, |p| color_scale(p, [base[0], base[1], base[2]])),
            );
        } else {
            uniform.sources.insert(
                Channel::BaseColor,
                Source::Uniform([base[0], base[1], base[2]]),
            );
        }
        if material.alpha_mode != AlphaMode::Opaque {
            let alpha = |a: f32| {
                [match material.alpha_mode {
                    AlphaMode::Mask(cutoff) => f32::from(a >= cutoff),
                    _ => a,
                }; 3]
            };
            if let Some(slot) = &color {
                maps.insert(
                    Channel::Opacity,
                    slot.render(edge, |p| alpha(base[3] * p[3])),
                );
            } else {
                uniform
                    .sources
                    .insert(Channel::Opacity, Source::Uniform(alpha(base[3])));
            }
        }
        for (channel, c, factor) in [
            (Channel::Roughness, 1, material.roughness),
            (Channel::Metallic, 2, material.metallic),
        ] {
            if let Some(slot) = &mr {
                maps.insert(channel, slot.render(edge, |p| [p[c] * factor; 3]));
            } else {
                uniform
                    .sources
                    .insert(channel, Source::Uniform([factor; 3]));
            }
        }
        if let Some(slot) = ao {
            maps.insert(
                Channel::AmbientOcclusion,
                slot.render(edge, |p| {
                    [1. - material.occlusion_strength * (1. - p[0]); 3]
                }),
            );
        }
        if let Some(slot) = normal {
            maps.insert(
                Channel::Normal,
                slot.render(edge, |p| {
                    use texturecraft_geom::glam::Vec3;
                    let scale = material.normal_scale;
                    let normal = Vec3::new(
                        (p[0] * 2. - 1.) * scale,
                        (p[1] * 2. - 1.) * scale,
                        p[2] * 2. - 1.,
                    )
                    .normalize_or_zero();
                    normal.to_array().map(|v| v * 0.5 + 0.5)
                }),
            );
        }
        if let Some(slot) = emissive {
            maps.insert(
                Channel::Emissive,
                slot.render(edge, |p| color_scale(p, material.emissive)),
            );
        } else if material.emissive != [0.; 3] {
            uniform
                .sources
                .insert(Channel::Emissive, Source::Uniform(material.emissive));
        }
        // Keep a fresh paint layer above the imported base material.
        let top = model.id()?;
        if !uniform.sources.is_empty() {
            let channels = uniform.sources.keys().copied().collect::<Vec<_>>();
            for c in &channels {
                if !model.current().has_channel(*c) {
                    model.project.texture_sets[index].add_channel(*c);
                }
            }
            model.add("glTF · 재질", LayerKind::Fill(uniform), &channels)?;
        }
        if !maps.is_empty() {
            model.insert_maps("glTF · 텍스처", &maps)?;
        }
        let stack = &mut model.project.texture_sets[index].stack;
        if stack.first() == Some(&top) {
            stack.rotate_left(1);
        }
        model.selected = Some(top);
        Ok(())
    }
}

pub(super) fn apply(model: &mut Model) -> Result<()> {
    let (_, bytes) = model
        .source
        .file
        .mesh
        .as_ref()
        .context("glTF 데이터가 없습니다.")?;
    let limits = craft_mesh::Limits {
        max_vertices: 3_000_000,
        max_triangles: 1_000_000,
        max_materials: 512,
        max_data_bytes: 256 * MIB,
        ..Default::default()
    };
    // Drop the second reader's geometry before decoding any images.
    let craft_mesh::Scene {
        images, materials, ..
    } = craft_mesh::gltf::read(bytes, &limits, &mut craft_mesh::no_external)?;
    let mut reader = Reader {
        files: images,
        decoded: BTreeMap::new(),
        remaining: 24 * MIB as u64,
        partial: false,
    };
    let mut seen = BTreeSet::new();
    for (i, material) in materials.into_iter().enumerate() {
        let label = if material.name.is_empty() {
            format!("Material_{i}")
        } else {
            material.name.clone()
        };
        let Some(index) = model
            .project
            .texture_sets
            .iter()
            .position(|set| set.name == label)
        else {
            continue;
        };
        if !seen.insert(index) {
            reader.partial = true;
            continue;
        }
        model.select_set(index)?;
        reader.material(model, &material)?;
    }
    if reader.partial
        && let Some(source) = Arc::get_mut(&mut model.source)
    {
        source.import_note=Some("외부 파일, 보조 UV 또는 지원되지 않는 이미지가 있습니다. 모델에 포함된 기본 UV 맵만 가져왔습니다.".into());
    }
    model.select_set(0)?;
    model.project.validate()?;
    Ok(())
}
