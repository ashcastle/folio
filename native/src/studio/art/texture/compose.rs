//! Recompose only touched 64×64 tiles while the brush is down. Full
//! recomposition also handles procedural fills and imported layer effects.
use super::*;
use texturecraft_compose::{self as engine, BakedMaps, Composite, Inputs};
pub(super) use texturecraft_compose::{ImageRes, ImageStore};
use texturecraft_geom::UvGBuffer;
use texturecraft_texel::{TILE, srgb_lut};

pub(super) struct CompositeSet {
    pub material: usize,
    pub maps: Maps,
    raised: bool,
    pub(super) buffer: UvGBuffer,
    pub(super) composite: Composite,
    bounds: (texturecraft_geom::glam::Vec3, texturecraft_geom::glam::Vec3),
}

impl CompositeSet {
    pub fn new(model: &Model, index: usize, preview: bool) -> Result<Self> {
        let set = &model.project.texture_sets[index];
        let (mut w, mut h) = set.size();
        // TextureCraft can sample original 16-bit tiles at a smaller
        // viewport resolution without altering the project or exports.
        if preview {
            let complex = model.project.layers.len() > 8 || !model.source.file.baked.is_empty();
            let edge = if complex {
                if cfg!(debug_assertions) { 192 } else { 384 }
            } else {
                768
            };
            (w, h) = raster::scaled(w, h, edge, false);
        }
        let mesh = &model.source.mesh;
        let channels: Vec<_> = set
            .channel_list()
            .into_iter()
            .filter(|c| !preview || pbr::CHANNELS.iter().any(|(v, _)| v == c))
            .collect();
        let components: usize = channels.iter().map(|c| c.components()).sum();
        ensure!(
            components as u64 * 2 * u64::from(w) * u64::from(h) <= 512 * MIB as u64,
            "세트의 채널과 해상도를 줄여 주세요. 전체 합성은 512MB까지 지원합니다."
        );
        let mut result = Self {
            material: set.material,
            maps: Maps::new(),
            raised: false,
            buffer: UvGBuffer::try_new(mesh, set.material, w, h)?,
            composite: Composite::with_size(&channels, w, h),
            bounds: mesh.bounds(),
        };
        let tiles = engine::all_tiles(w, h);
        result.composite_tiles(model, index, &tiles);
        if preview {
            result.update(model, index, &tiles);
        }
        Ok(result)
    }

    pub fn size(&self) -> (u32, u32) {
        (self.buffer.width, self.buffer.height)
    }
    pub fn repaint(&mut self, model: &Model, index: usize, dirty: BTreeSet<(u32, u32)>) {
        let (sw, sh) = model.project.texture_sets[index].size();
        let (w, h) = self.size();
        let tiles = if (sw, sh) == (w, h) {
            dirty
        } else {
            let mut target = BTreeSet::new();
            for (x, y) in dirty {
                let range = |t: u32, len: u32, src: u32| {
                    let first = (t * TILE * len / src).saturating_sub(1) / TILE;
                    let last = (((t + 1) * TILE * len / src) + 1).min(len - 1) / TILE;
                    first..=last
                };
                for j in range(y, h, sh) {
                    for i in range(x, w, sw) {
                        target.insert((i, j));
                    }
                }
            }
            target
        };
        let tiles = tiles.into_iter().collect::<Vec<_>>();
        self.composite_tiles(model, index, &tiles);
        self.update(model, index, &tiles);
    }
    fn composite_tiles(&mut self, model: &Model, index: usize, tiles: &[(u32, u32)]) {
        let set = &model.project.texture_sets[index];
        let blank = BakedMaps::default();
        let inputs = Inputs {
            project: &model.project,
            ts: index,
            mesh: &model.source.mesh,
            gbuf: &self.buffer,
            pixels: &model.pixels,
            baked: model.source.file.baked.get(&index).unwrap_or(&blank),
            block_scales: set.block_scales(),
            preview: None,
            images: &model.source.images,
            bounds: self.bounds,
        };
        engine::composite_tiles(&inputs, &mut self.composite, tiles);
    }
    fn update(&mut self, model: &Model, index: usize, tiles: &[(u32, u32)]) {
        let set = &model.project.texture_sets[index];
        let (w, h) = self.size();
        let lut = srgb_lut();
        for (&channel, source) in &self.composite.channels {
            let dest = Arc::make_mut(
                self.maps
                    .entry(channel)
                    .or_insert_with(|| Arc::new(RgbaImage::new(w, h))),
            );
            let count = channel.components();
            for &(tx, ty) in tiles {
                let Some(tile) = source.tile(tx, ty) else {
                    continue;
                };
                for y in ty * TILE..((ty + 1) * TILE).min(h) {
                    let start = ((y % TILE) * TILE) as usize * count;
                    let x0 = tx * TILE;
                    let width = TILE.min(w - x0) as usize;
                    let dest_offset = (y * w + x0) as usize * 4;
                    let row = &mut dest.as_mut()[dest_offset..dest_offset + width * 4];
                    for (p, s) in row
                        .as_chunks_mut::<4>()
                        .0
                        .iter_mut()
                        .zip(tile[start..].chunks_exact(count))
                    {
                        let get = |v: u16| {
                            if channel.kind() == ChannelKind::Color {
                                lut[v as usize >> 4]
                            } else {
                                ((v as u32 + 128) / 257) as u8
                            }
                        };
                        if count == 1 {
                            let v = get(s[0]);
                            self.raised |= channel == Channel::Height && v.abs_diff(128) > 1;
                            p.copy_from_slice(&[v, v, v, 255]);
                        } else {
                            p.copy_from_slice(&[get(s[0]), get(s[1]), get(s[2]), 255]);
                        }
                    }
                }
            }
        }
        // The compositor rewrites every channel in a dirty tile. Rebuild
        // the same tile's height-derived normal even when painting color.
        // Otherwise touching a wall with the color brush erases its relief.
        if !self.raised || !set.height_in_normal() || set.height_strength == 0. {
            return;
        }
        let Some(height) = self.maps.get(&Channel::Height).cloned() else {
            return;
        };
        let has_normal = self.composite.channels.contains_key(&Channel::Normal);
        let normals = Arc::make_mut(self.maps.entry(Channel::Normal).or_insert_with(|| {
            Arc::new(RgbaImage::from_pixel(
                w,
                h,
                image::Rgba([128, 128, 255, 255]),
            ))
        }));
        for &(tx, ty) in tiles {
            for y in ty * TILE..((ty + 1) * TILE).min(h) {
                for x in tx * TILE..((tx + 1) * TILE).min(w) {
                    let p = &mut normals[(x, y)].0;
                    let detail = if has_normal {
                        [p[0], p[1], p[2]]
                    } else {
                        [128, 128, 255]
                    };
                    let base = pbr::slope(&height, x, y, set.height_strength * 5.);
                    if base == texturecraft_geom::glam::Vec3::Z {
                        p[..3].copy_from_slice(&detail);
                        continue;
                    }
                    let detail = texturecraft_geom::glam::Vec3::from_array(
                        detail.map(|v| (v as f32 - 128.) / 127.),
                    )
                    .normalize_or_zero();
                    let v = texturecraft_formats::export::rnm(base, detail);
                    p[..3]
                        .copy_from_slice(&v.to_array().map(|n| (127.5 + n * 127.5).round() as u8));
                }
            }
        }
    }
}
